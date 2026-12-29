package main

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestFirefoxRoomBrowser(t *testing.T) {
	profile := t.TempDir()
	for _, waiting := range []bool{true, false} {
		mode := "--new-window"
		if waiting {
			mode = "--kiosk"
		}
		spec := roomBrowserSpec{Executable: "/usr/bin/firefox-esr", App: waiting, URL: "http://127.0.0.1:31234/", ProfileDir: profile}
		got, err := roomBrowserArgs(spec)
		if err != nil || !reflect.DeepEqual(got, []string{"--no-remote", "--profile", profile, mode, spec.URL}) {
			t.Fatalf("Firefox launch %v %v", got, err)
		}
	}
}

func TestRoomTranslationOfferIsProfileLocal(t *testing.T) {
	for _, name := range []string{"firefox", "firefox-esr", "Firefox.exe", "chromium"} {
		t.Run(name, func(t *testing.T) {
			if runtime.GOOS == "windows" && !strings.HasSuffix(name, ".exe") {
				name += ".exe"
			}
			helper := filepath.Join(t.TempDir(), name)
			if err := os.WriteFile(helper, []byte("test"), 0700); err != nil {
				t.Fatal(err)
			}
			dir, err := makeRoomBrowserProfile(helper)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.RemoveAll(dir) })
			data, err := os.ReadFile(filepath.Join(dir, "user.js"))
			if strings.HasPrefix(name, "chromium") {
				if !os.IsNotExist(err) {
					t.Fatal("Chromium received a Firefox preference file")
				}
				return
			}
			if err != nil || string(data) != "user_pref(\"browser.translations.automaticallyPopup\", false);\n" {
				t.Fatalf("unexpected Firefox preferences %q, err %v", data, err)
			}
		})
	}
}

func TestBrowserSnapProfileScope(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Snap paths are Linux-specific")
	}
	for path, expected := range map[string]string{
		"/snap/bin/chromium": "chromium", "/var/lib/snapd/snap/bin/chromium": "chromium",
		"/snap/bin/firefox": "firefox", "/var/lib/snapd/snap/bin/firefox": "firefox",
		"/usr/bin/firefox-esr": "", "/opt/contest/firefox": "", "/snap/bin/other": "",
	} {
		if got := roomBrowserSnap(path); got != expected {
			t.Errorf("browser %s selected snap profile %q", path, got)
		}
	}
}

func TestRoomBrowserArgs(t *testing.T) {
	profile := filepath.Join(t.TempDir(), "independent profile")
	waitingURL := "http://127.0.0.1:31234/"
	contestURL := "https://oj.example.edu/d/lab/contest#test-entry"
	common := []string{
		"--user-data-dir=" + profile,
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-background-mode",
	}
	for _, tc := range []struct {
		name string
		spec roomBrowserSpec
		want []string
	}{
		{"waiting", roomBrowserSpec{ProfileDir: profile, URL: waitingURL, App: true}, append(common, "--start-fullscreen", "--app="+waitingURL)},
		{"contest", roomBrowserSpec{ProfileDir: profile, URL: contestURL}, append(common, "--new-window", contestURL)},
		{"ubuntu", roomBrowserSpec{ProfileDir: profile, URL: contestURL, Wayland: true}, append(common, "--ozone-platform=wayland", "--new-window", contestURL)},
		{"remote waiting", roomBrowserSpec{ProfileDir: profile, URL: contestURL, App: true}, nil},
		{"non-http", roomBrowserSpec{ProfileDir: profile, URL: "file:///unrelated"}, nil},
		{"relative profile", roomBrowserSpec{ProfileDir: "local", URL: contestURL}, nil},
		{"credentials in URL", roomBrowserSpec{ProfileDir: profile, URL: "https://user:secret@oj.example.edu"}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := roomBrowserArgs(tc.spec)
			if tc.want == nil {
				if err == nil {
					t.Fatal("expected invalid launch parameters to be rejected")
				}
				return
			}
			if err != nil || !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("want %q, got %q, error %v", tc.want, got, err)
			}
		})
	}
}

func TestRoomBrowserRejectsRelativeExecutable(t *testing.T) {
	if _, err := roomBrowserExecutable("chromium"); err == nil {
		t.Fatal("expected the explicit browser executable to require an absolute path")
	}
}

func TestRoomBrowserProcessLifecycle(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("process simulator uses a POSIX shell script")
	}
	helper := filepath.Join(t.TempDir(), "browser simulator")
	const script = `#!/bin/sh
profile=${1#--user-data-dir=}
printf '%s\n' "$@" > "$profile/arguments"
exec /bin/sleep 30
`
	if err := os.WriteFile(helper, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	launch := func(ctx context.Context) *roomBrowserProcess {
		t.Helper()
		profile, err := makeRoomBrowserProfile(helper)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.RemoveAll(profile) })
		browser, err := startRoomBrowser(ctx, roomBrowserSpec{
			Executable: helper,
			ProfileDir: profile,
			URL:        "http://127.0.0.1:31234/",
			App:        true,
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = browser.Close() })
		deadline := time.NewTimer(3 * time.Second)
		defer deadline.Stop()
		ticker := time.NewTicker(10 * time.Millisecond)
		defer ticker.Stop()
		for {
			arguments, _ := os.ReadFile(filepath.Join(profile, "arguments"))
			if strings.HasSuffix(string(arguments), "--app=http://127.0.0.1:31234/\n") {
				if !strings.HasPrefix(string(arguments), "--user-data-dir="+profile+"\n") {
					t.Fatal("browser profile was not passed as a single argument")
				}
				break
			}
			select {
			case <-browser.Done():
				t.Fatal("browser simulator exited before launch was observed")
			case <-deadline.C:
				t.Fatal("browser simulator did not receive its arguments")
			case <-ticker.C:
			}
		}
		return browser
	}
	waitContext, stopWait := context.WithCancel(context.Background())
	t.Cleanup(stopWait)
	waiting := launch(waitContext)
	contestContext, stopContest := context.WithCancel(context.Background())
	t.Cleanup(stopContest)
	other := launch(contestContext)
	if err := waiting.Close(); err != nil {
		t.Fatal(err)
	}
	if err := waiting.Close(); err != nil {
		t.Fatalf("duplicate close failed: %v", err)
	}
	select {
	case <-other.Done():
		t.Fatal("closing the waiting browser stopped a different process")
	default:
	}
	stopContest()
	select {
	case <-other.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("cancellation did not reap the owned browser")
	}
}
