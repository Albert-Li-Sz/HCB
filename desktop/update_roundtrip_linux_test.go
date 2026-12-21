package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"time"
)

// Route just the three approved URLs to a test-only TLS origin. The production
// updater still checks the real URLs, the embedded public key and package hash.
// No hostname, proxy, CA or updater configuration changes outside this test.
type previewTransport struct {
	origin *url.URL
	routes map[string]string
	client http.RoundTripper
}

func (p previewTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	path, ok := p.routes[req.URL.String()]
	if !ok || req.Method != http.MethodGet {
		return nil, fmt.Errorf("unexpected update URL")
	}
	local := req.Clone(req.Context())
	local.URL = &url.URL{Scheme: p.origin.Scheme, Host: p.origin.Host, Path: path}
	local.Host = p.origin.Host
	return p.client.RoundTrip(local)
}

// Opt-in on an isolated Linux host with its own preview copy. No signing key
// is required. The test hands off to a private file receiver, never to a system installer.
func TestLinuxSignedUpgrade(t *testing.T) {
	dir := os.Getenv("HCB_TEST_SIGNED_PREVIEW")
	if dir == "" {
		t.Skip("requires an offline signed Linux preview")
	}
	if !filepath.IsAbs(dir) {
		t.Fatal("use an absolute path")
	}
	read := func(name string) []byte {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	raw, sig := read("latest.json"), read("latest.json.sig")
	var cfg linuxConfig
	if err := json.Unmarshal(desktopConfig, &cfg); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	format, err := installedFormat(filepath.Dir(exe))
	if err != nil {
		t.Fatal(err)
	}
	info, err := verifyLinuxUpdate(cfg, "preview", runtime.GOARCH, format, raw, sig)
	if err != nil || info == nil {
		t.Fatal("expected a signed preview for this architecture newer than the installed version", err)
	}
	asset := info.Package
	name := filepath.Base(asset.URL)
	source := filepath.Join(dir, name)
	if err = checkFile(source, asset); err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	for _, env := range []string{"HOME", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME"} {
		t.Setenv(env, home)
	}
	for _, env := range []string{"DISPLAY", "WAYLAND_DISPLAY", "XDG_CURRENT_DESKTOP", "DESKTOP_SESSION", "DBUS_SESSION_BUS_ADDRESS"} {
		t.Setenv(env, "")
	}
	// In a session with no display, xdg-open sends the portable package's directory to BROWSER.
	receiver := filepath.Join(home, "receive")
	receipt := filepath.Join(home, "receipt")
	if err = os.WriteFile(receiver, []byte("#!/bin/sh\nprintf %s \"$1\" > \"$HOME/receipt\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("BROWSER", receiver)
	var tamper atomic.Bool
	var hits atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/manifest":
			_, _ = w.Write(raw)
			if tamper.Load() {
				_, _ = w.Write([]byte(" "))
			}
		case "/signature":
			_, _ = w.Write(sig)
		case "/archive":
			hits.Add(1)
			http.ServeFile(w, r, source)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	origin, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	channel := cfg.Updater.Channels["preview"]
	prior := http.DefaultTransport
	http.DefaultTransport = previewTransport{origin, map[string]string{channel: "/manifest", channel + ".sig": "/signature", asset.URL: "/archive"}, server.Client().Transport}
	defer func() { http.DefaultTransport = prior }()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	input, send := io.Pipe()
	responses, output := io.Pipe()
	defer responses.Close()
	defer send.Close()
	go func() {
		defer input.Close()
		_ = output.CloseWithError(updatePipe(ctx, input, output, func(ctx context.Context, stream io.Reader) error {
			return stageSystemInstall(ctx, cfg, format, home, stream, func(path string) error {
				if filepath.Dir(path) == filepath.Dir(source) || checkFile(path, asset) != nil {
					return invalid
				}
				return os.WriteFile(receipt, []byte("verified"), 0600)
			})
		}))
	}()
	enc, dec := json.NewEncoder(send), json.NewDecoder(responses)
	call := func(cmd, arg string, want bool) bool {
		if err := enc.Encode(map[string]string{"action": "deb." + cmd, "argument": arg}); err != nil {
			t.Fatal(err)
		}
		var reply struct {
			OK       bool
			Info     *linuxUpdate
			Progress *struct{ Received, Total int64 }
		}
		if err := dec.Decode(&reply); err != nil {
			t.Fatal(err)
		}
		if reply.OK != want {
			t.Fatalf("%s ok=%v, expected %v", cmd, reply.OK, want)
		}
		if cmd == "check" && want && (reply.Info == nil || reply.Info.Version != info.Version || reply.Info.Format != format) {
			t.Fatal("no matching update")
		}
		if m := reply.Progress; m != nil && (m.Total != asset.Size || m.Received < 0 || m.Received > m.Total) {
			t.Fatal("invalid transfer meter")
		}
		return reply.Progress != nil
	}
	download := func() {
		pending := call("download", info.Version, true)
		for pending {
			pending = call("progress", info.Version, true)
		}
	}
	tamper.Store(true)
	call("check", "preview", false)
	tamper.Store(false)
	call("check", "preview", true)
	download()
	cached := filepath.Join(home, cfg.ID, "updates", name)
	if err := checkFile(cached, asset); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(cached, asset.Size-1); err != nil {
		t.Fatal(err)
	}
	call("install", info.Version, false)
	if _, err := os.Stat(receipt); !os.IsNotExist(err) {
		t.Fatal("damaged file reached installer")
	}
	download()
	call("install", info.Version, true)
	body, err := os.ReadFile(receipt)
	expected := "verified"
	if format == "AppImage" || format == "tar.gz" {
		expected = filepath.Dir(cached)
	}
	if err != nil || string(body) != expected || hits.Load() != 2 || checkFile(cached, asset) != nil {
		t.Fatalf("expected verified retry and handoff to %q, got %q (%v)", expected, body, err)
	}
	t.Logf("signed preview %s -> %s %s %s, %d bytes via loopback TLS, tampered manifest and truncated package rejected, retry and verified handoff OK", cfg.Version, info.Version, runtime.GOARCH, format, asset.Size)
	// Export only on request to a new file for a separate disposable OS install.
	if dest := os.Getenv("HCB_TEST_DEB_OUTPUT"); dest != "" {
		if format != "deb" || !filepath.IsAbs(dest) || filepath.Ext(dest) != ".deb" {
			t.Fatal("use an absolute .deb destination")
		}
		in, err := os.Open(cached)
		if err != nil {
			t.Fatal(err)
		}
		defer in.Close()
		out, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			t.Fatal(err)
		}
		_, err = io.Copy(out, in)
		if out.Close() != nil || err != nil || checkFile(dest, asset) != nil {
			t.Fatal("copy failed", err)
		}
	}
}
