package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestUbuntuSelection(t *testing.T) {
	if !localSeat("Active=yes\nSeat=seat0\nRemote=no") {
		t.Fatal("console not recognized")
	}
	for _, raw := range []string{"Active=no\nRemote=no\nSeat=seat0", "Active=yes\nRemote=yes\nSeat=seat0", "Remote=no\nActive=yes\nSeat="} {
		if localSeat(raw) {
			t.Fatal("unexpected seat", raw)
		}
	}
	d, w := sessionDisplays("DISPLAY=:3.1\nWAYLAND_DISPLAY=wayland-12\nOTHER=test")
	if d != ":3.1" || w != "wayland-12" {
		t.Fatal("bad display selection")
	}
	d, w = sessionDisplays("DISPLAY=remote:0\nWAYLAND_DISPLAY=../../elsewhere")
	if d != "" || w != "" {
		t.Fatal("external display accepted")
	}
}

func TestUbuntuSessionLifecycle(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "fixture")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\nexec sleep 30\n"), 0700); err != nil {
		t.Fatal(err)
	}
	gate := &ubuntuRoomKiosk{doneCh: make(chan struct{}), cage: bin, shell: bin, ready: func(ctx context.Context) bool { return true }}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	spec := roomBrowserSpec{App: true, ProfileDir: dir, URL: "http://127.0.0.1:5432/#new", Executable: "/usr/bin/chromium"}
	window, err := gate.start(ctx, spec)
	if err != nil {
		t.Fatal(err)
	}
	defer window.Close()
	if gate.session != nil || !windowRunning(window) {
		t.Fatal("GNOME opened before release")
	}
	if err = gate.unlock(ctx, window); err != nil {
		t.Fatal(err)
	}
	if windowRunning(window) || gate.session == nil {
		t.Fatal("did not change sessions")
	}
	first := gate.session.Process
	defer first.Kill()
	if gate.unlock(ctx, window) != nil || gate.session.Process != first {
		t.Fatal("duplicate GNOME session")
	}
	if _, err = gate.start(ctx, spec); err == nil {
		t.Fatal("relocked competitor")
	}
	_ = first.Kill()
	select {
	case <-gate.done():
	case <-ctx.Done():
		t.Fatal("missed desktop logout")
	}
}

// Optional isolation test with the actual Cage compositor, wlroots' headless
// backend, and a Wayland round trip. Never run on an active graphical seat.
func TestUbuntuCageHeadless(t *testing.T) {
	if os.Getenv("HCB_TEST_CAGE") != "1" {
		t.Skip("set HCB_TEST_CAGE=1 in a disposable Linux test container")
	}
	if os.Geteuid() == 0 || os.Getenv("DISPLAY") != "" || os.Getenv("WAYLAND_DISPLAY") != "" {
		t.Fatal("use a non-root test account without a display")
	}
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WLR_BACKENDS", "headless")
	t.Setenv("WLR_HEADLESS_OUTPUTS", "2")
	t.Setenv("WLR_RENDERER", "pixman")
	t.Setenv("XDG_RUNTIME_DIR", dir)
	bin := filepath.Join(dir, "chromium")
	const client = "#!/bin/sh\nset -eu\nprintf '%s\\n' \"$@\" > \"$XDG_RUNTIME_DIR/args\"\nwayland-info > \"$XDG_RUNTIME_DIR/outputs\"\nexec /usr/bin/weston-simple-shm\n"
	if err := os.WriteFile(bin, []byte(client), 0700); err != nil {
		t.Fatal(err)
	}
	gate := &ubuntuRoomKiosk{doneCh: make(chan struct{}), cage: cagePath}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	for i := 0; i < 2; i++ {
		window, err := gate.start(ctx, roomBrowserSpec{App: true, ProfileDir: dir, Executable: bin, URL: "http://127.0.0.1:4321/#new"})
		if err != nil {
			t.Fatal(err)
		}
		defer window.Close()
		ok := false
		for windowRunning(window) && ctx.Err() == nil {
			output, _ := os.ReadFile(filepath.Join(dir, "outputs"))
			if strings.Count(string(output), "interface: 'wl_output'") == 2 {
				args, _ := os.ReadFile(filepath.Join(dir, "args"))
				ok = strings.Contains(string(args), "--ozone-platform=wayland\n--kiosk\nhttp://127.0.0.1:4321/#new")
				break
			}
			time.Sleep(50 * time.Millisecond)
		}
		if !ok {
			t.Fatal("no active Cage output or wrong browser options")
		}
		if i == 1 && os.Getenv("HCB_TEST_GNOME") == "1" {
			// The disposable test session uses real Mutter and its socket.
			// GDM, logind and systemd user activation require a physical seat.
			gate.shell = filepath.Join(dir, "virtual-gnome")
			const shell = "#!/bin/sh\nset -eu\ntest \"$1\" = --session=ubuntu\nexec /usr/bin/gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x720 --wayland-display=wayland-7\n"
			if err := os.WriteFile(gate.shell, []byte(shell), 0700); err != nil {
				t.Fatal(err)
			}
			t.Setenv("WAYLAND_DISPLAY", "")
			t.Setenv("LIBGL_ALWAYS_SOFTWARE", "1")
			gate.ready = func(ctx context.Context) bool {
				return useUbuntuDisplays(ctx, "WAYLAND_DISPLAY=wayland-7\n")
			}
			defer func() {
				if gate.session != nil {
					_ = gate.session.Process.Kill()
					<-gate.done()
				}
			}()
			if err := gate.unlock(ctx, window); err != nil {
				t.Fatal(err)
			}
			info, err := exec.CommandContext(ctx, "/usr/bin/wayland-info").Output()
			if err != nil || !strings.Contains(string(info), "interface: 'wl_output'") || windowRunning(window) {
				t.Fatal("GNOME did not take over the virtual screen", err)
			}
			t.Log("verified Cage to GNOME Shell handover on virtual outputs")
		}
		if err = window.Close(); err != nil {
			t.Fatal(err)
		}
		_ = os.Remove(filepath.Join(dir, "outputs"))
	}
}
