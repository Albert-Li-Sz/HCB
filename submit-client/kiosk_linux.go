package main

import (
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

// GDM starts this process *instead of* gnome-session. Nested cage would
// leave the parent desktop reachable, so never use it as a fallback.
const cagePath = "/usr/bin/cage"
const ubuntuSession = "/usr/bin/gnome-session"

func checkPlatformKiosk(browser string, active bool) error {
	switch filepath.Base(browser) {
	case "chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome":
	default:
		return errors.New("Ubuntu 强制候赛需要原生 Wayland 的 Chromium 或 Chrome")
	}
	for _, bin := range []string{cagePath, ubuntuSession, "/usr/bin/gnome-shell", "/usr/bin/systemctl", "/usr/bin/loginctl"} {
		if _, err := exec.LookPath(bin); err != nil {
			return errors.New("请检查 Ubuntu 桌面组件或安装 cage，缺少 " + bin)
		}
	}
	if !active {
		return nil
	}
	if os.Geteuid() == 0 || os.Getenv("XDG_SESSION_TYPE") != "wayland" || os.Getenv("WAYLAND_DISPLAY") != "" ||
		os.Getenv("WAYLAND_SOCKET") != "" || os.Getenv("DISPLAY") != "" || os.Getenv("WLR_BACKENDS") != "" ||
		!filepath.IsAbs(os.Getenv("XDG_RUNTIME_DIR")) || os.Getenv("HCB_GDM_SESSION") != "1" {
		return errors.New("请在登录界面选择 HCB 机房候赛，不能在现有桌面内启动强制候赛")
	}
	check, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(check, "/usr/bin/loginctl", "show-session", "self", "-p", "Remote", "-p", "Active", "-p", "Seat").Output()
	if err != nil || !localSeat(string(out)) {
		return errors.New("需要本机当前活动的图形会话，请技术组核对 GDM 和 logind")
	}
	return nil
}

func localSeat(data string) bool {
	var local, active, seat bool
	for _, line := range strings.Split(data, "\n") {
		switch {
		case line == "Remote=no":
			local = true
		case line == "Active=yes":
			active = true
		case strings.HasPrefix(line, "Seat=") && len(line) > len("Seat="):
			seat = true
		}
	}
	return local && active && seat
}

type ubuntuRoomKiosk struct {
	doneCh      chan struct{}
	session     *exec.Cmd
	cage, shell string
	ready       func(context.Context) bool
}

func (*ubuntuRoomKiosk) mode() string            { return "ubuntu" }
func (k *ubuntuRoomKiosk) done() <-chan struct{} { return k.doneCh }

func platformKiosk() (roomKiosk, error) {
	return &ubuntuRoomKiosk{doneCh: make(chan struct{}), cage: cagePath, shell: ubuntuSession, ready: ubuntuDesktopReady}, nil
}

// Only the graphical display identifiers of the new GNOME session may be
// copied. Never evaluate shell expressions or print the environment.
var waylandSocket = regexp.MustCompile("^wayland-[0-9]+$")
var xDisplay = regexp.MustCompile("^:[0-9]+([.][0-9]+)?$")

func sessionDisplays(raw string) (display, wayland string) {
	for _, line := range strings.Split(raw, "\n") {
		key, value, _ := strings.Cut(line, "=")
		if key == "WAYLAND_DISPLAY" && waylandSocket.MatchString(value) {
			wayland = value
		}
		if key == "DISPLAY" && xDisplay.MatchString(value) {
			display = value
		}
	}
	return
}

func ubuntuDesktopReady(ctx context.Context) bool {
	// GNOME Shell publishes its socket to the systemd user manager once
	// Mutter has taken the seat. A leftover socket pathname is not enough.
	probe, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	data, err := exec.CommandContext(probe, "/usr/bin/systemctl", "--user", "show-environment").Output()
	if err != nil {
		return false
	}
	return useUbuntuDisplays(probe, string(data))
}

func useUbuntuDisplays(probe context.Context, data string) bool {
	display, wayland := sessionDisplays(data)
	if wayland == "" {
		return false
	}
	socket := filepath.Join(os.Getenv("XDG_RUNTIME_DIR"), wayland)
	dialer := net.Dialer{}
	conn, err := dialer.DialContext(probe, "unix", socket)
	if err != nil {
		return false
	}
	_ = conn.Close()
	if display != "" {
		_ = os.Setenv("DISPLAY", display)
	}
	_ = os.Setenv("WAYLAND_DISPLAY", wayland)
	return true
}

type cageWindow struct {
	*roomBrowserProcess
}

func (window *cageWindow) Close() error {
	if !windowRunning(window) {
		return nil
	}
	// Signal only the dedicated compositor. Its Wayland client disconnects
	// with it. Give the compositor time to release the DRM seat and sockets.
	if err := window.process.Signal(syscall.SIGTERM); err != nil && !errors.Is(err, os.ErrProcessDone) {
		return err
	}
	select {
	case <-window.done:
		return nil
	case <-time.After(3 * time.Second):
		return window.roomBrowserProcess.Close()
	}
}

func (k *ubuntuRoomKiosk) start(ctx context.Context, spec roomBrowserSpec) (roomWindow, error) {
	if k.session != nil {
		return nil, errors.New("比赛会话已经启动，请在退出比赛账户后重新配机")
	}
	args, err := kioskArgs(spec, false)
	if err != nil {
		return nil, err
	}
	// Keep every connected output in the waiting session. Cage 0.1.5
	// can abort on client exit in last-output mode with two monitors.
	cmd := exec.CommandContext(ctx, k.cage, append([]string{"-d", "-m", "extend", "--", spec.Executable}, args...)...)
	if err := cmd.Start(); err != nil {
		return nil, errors.New("未能启动 Cage 候赛会话")
	}
	window := &cageWindow{&roomBrowserProcess{process: cmd.Process, done: make(chan struct{})}}
	go func() { _ = cmd.Wait(); close(window.done) }()
	return window, nil
}

func (k *ubuntuRoomKiosk) unlock(ctx context.Context, window roomWindow) error {
	if k.session == nil {
		if !windowRunning(window) || ctx.Err() != nil {
			return errors.New("候赛会话已变化，请重新确认放行")
		}
		if err := window.Close(); err != nil {
			return errors.New("无法结束候赛会话")
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		cmd := exec.Command(k.shell, "--session=ubuntu")
		cmd.Env = append(os.Environ(), "GNOME_SHELL_SESSION_MODE=ubuntu", "XDG_CURRENT_DESKTOP=ubuntu:GNOME", "XDG_SESSION_DESKTOP=ubuntu")
		if err := cmd.Start(); err != nil {
			return errors.New("GNOME 桌面启动失败，请检查 Ubuntu 会话")
		}
		k.session = cmd
		go func() { _ = cmd.Wait(); close(k.doneCh) }()
	}
	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return errors.New("正在等待 Ubuntu 比赛桌面，请核对会话启动状态")
		case <-k.doneCh:
			return errors.New("Ubuntu 会话已经退出")
		case <-tick.C:
			if k.ready(ctx) {
				return nil
			}
		}
	}
}

func (k *ubuntuRoomKiosk) close() {
	// The GDM login session owns the normal GNOME desktop. Do not kill a
	// participant's editor, terminal, or other session when the Agent exits.
}
