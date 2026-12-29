package main

import (
	"context"
	"errors"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

type roomBrowserSpec struct {
	Executable string
	ProfileDir string // Private profile prepared and cleaned up by the caller.
	URL        string
	App        bool
	Wayland    bool
}

type roomBrowserProcess struct {
	process *os.Process
	done    chan struct{}
}

func roomFirefox(executable string) bool {
	name := strings.TrimSuffix(strings.ToLower(filepath.Base(executable)), ".exe")
	return name == "firefox" || name == "firefox-esr"
}

func firefoxArgs(profile, target string, waiting bool) []string {
	mode := "--new-window"
	if waiting {
		mode = "--kiosk"
	}
	return []string{"--no-remote", "--profile", profile, mode, target}
}

func roomBrowserArgs(spec roomBrowserSpec) ([]string, error) {
	target, err := url.Parse(spec.URL)
	if err != nil || target.Hostname() == "" || target.User != nil ||
		(target.Scheme != "https" && target.Scheme != "http") {
		return nil, errors.New("候赛或比赛浏览器地址无效")
	}
	if spec.App && !strings.EqualFold(target.Hostname(), "localhost") && !net.ParseIP(target.Hostname()).IsLoopback() {
		return nil, errors.New("候赛页必须使用本机回环地址")
	}
	if !filepath.IsAbs(spec.ProfileDir) {
		return nil, errors.New("比赛浏览器需要独立配置目录的绝对路径")
	}
	if roomFirefox(spec.Executable) {
		return firefoxArgs(spec.ProfileDir, spec.URL, spec.App), nil
	}
	args := []string{
		"--user-data-dir=" + spec.ProfileDir,
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-background-mode",
	}
	if spec.App {
		// Fullscreen here is presentation only. A school-managed session supplies any OS restrictions.
		return append(args, "--start-fullscreen", "--app="+spec.URL), nil
	}
	if spec.Wayland {
		args = append(args, "--ozone-platform=wayland")
	}
	return append(args, "--new-window", spec.URL), nil
}

func roomBrowserFor(o options) (string, error) {
	if o.browser != "" || !o.kiosk {
		return roomBrowserExecutable(o.browser)
	}
	var choices []string
	switch runtime.GOOS {
	case "windows":
		for _, key := range []string{"ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"} {
			if root := os.Getenv(key); filepath.IsAbs(root) {
				choices = append(choices, filepath.Join(root, "Microsoft", "Edge", "Application", "msedge.exe"))
			}
		}
	case "linux":
		choices = []string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "/snap/bin/chromium"}
	default:
		return roomBrowserExecutable("")
	}
	for _, candidate := range choices {
		if path, err := exec.LookPath(candidate); err == nil && filepath.IsAbs(path) {
			return path, nil
		}
	}
	return "", errors.New("找不到强制候赛浏览器，请在 Windows 安装 Edge，Ubuntu 安装 Chromium 或 Chrome")
}

func roomBrowserExecutable(executable string) (string, error) {
	if executable != "" && !filepath.IsAbs(executable) {
		return "", errors.New("请为 --browser 提供浏览器可执行文件的绝对路径")
	}
	if executable == "" {
		executable = captureRuntime()
		if executable == "" && runtime.GOOS == "linux" {
			executable = "/snap/bin/chromium"
		}
	}
	path, err := exec.LookPath(executable)
	if err != nil || !filepath.IsAbs(path) {
		return "", errors.New("找不到机房已安装的 Firefox、Edge、Chromium 或 Chrome")
	}
	return path, nil
}

func makeRoomBrowserProfile(executable string) (string, error) {
	executable, err := roomBrowserExecutable(executable)
	if err != nil {
		return "", err
	}
	var parent string
	if snap := roomBrowserSnap(executable); runtime.GOOS == "linux" && snap != "" {
		// A strictly confined snap cannot use the Agent's normal temporary directory.
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		parent = filepath.Join(home, "snap", snap, "common")
		if err := os.MkdirAll(parent, 0700); err != nil {
			return "", err
		}
	}
	dir, err := os.MkdirTemp(parent, "hcb-room-*")
	if err != nil {
		return "", err
	}
	if roomFirefox(executable) {
		// Keep the translation offer from covering the newly opened contest
		// page. Manual translation and the user's regular profile are untouched.
		const prefs = "user_pref(\"browser.translations.automaticallyPopup\", false);\n"
		if err := os.WriteFile(filepath.Join(dir, "user.js"), []byte(prefs), 0600); err != nil {
			_ = os.RemoveAll(dir)
			return "", err
		}
	}
	return dir, nil
}

func roomBrowserSnap(executable string) string {
	switch filepath.Clean(executable) {
	case "/snap/bin/chromium", "/var/lib/snapd/snap/bin/chromium":
		return "chromium"
	case "/snap/bin/firefox", "/var/lib/snapd/snap/bin/firefox":
		return "firefox"
	case "/usr/bin/chromium-browser":
		if _, err := exec.LookPath("/snap/bin/chromium"); err == nil {
			return "chromium"
		}
	case "/usr/bin/firefox":
		if _, err := exec.LookPath("/snap/bin/firefox"); err == nil {
			return "firefox"
		}
	}
	return ""
}

func startRoomBrowser(ctx context.Context, spec roomBrowserSpec) (*roomBrowserProcess, error) {
	args, err := roomBrowserArgs(spec)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	profile, err := os.Stat(spec.ProfileDir)
	if err != nil || !profile.IsDir() {
		return nil, errors.New("比赛浏览器的独立配置目录无法使用")
	}
	executable, err := roomBrowserExecutable(spec.Executable)
	if err != nil {
		return nil, err
	}
	cmd := exec.CommandContext(ctx, executable, args...)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	instance := &roomBrowserProcess{process: cmd.Process, done: make(chan struct{})}
	go func() {
		_ = cmd.Wait()
		close(instance.done)
	}()
	return instance, nil
}

func (browser *roomBrowserProcess) Done() <-chan struct{} {
	return browser.done
}

// Close targets the process created by Start. Chromium's usual user profile and
// any existing browser processes are outside this handle.
func (browser *roomBrowserProcess) Close() error {
	select {
	case <-browser.done:
		return nil
	default:
	}
	if err := browser.process.Kill(); err != nil && !errors.Is(err, os.ErrProcessDone) {
		return err
	}
	<-browser.done
	return nil
}
