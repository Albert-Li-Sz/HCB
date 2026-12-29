package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

type grantState struct {
	Code, Tid, Title, Ticket, Seat string
	Active, Capture, Submit        bool
	Account, Team                  int
}

func agentFile(base string) (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	hash := sha256.Sum256([]byte(base))
	return filepath.Join(dir, "HCB Agent", hex.EncodeToString(hash[:])+".key"), nil
}

func deviceKey(base string) string {
	file, err := agentFile(base)
	if err != nil {
		return ""
	}
	raw, err := os.ReadFile(file)
	if err != nil || len(raw) != 64 {
		return ""
	}
	if _, err = hex.DecodeString(string(raw)); err != nil {
		return ""
	}
	if marker, err := os.ReadFile(file + ".room-owner"); err == nil {
		if !roomProofInScope(base, string(raw), string(marker), installedConfig()) {
			return ""
		}
	} else if !os.IsNotExist(err) {
		return ""
	}
	return string(raw)
}

// Personal logins share the CLI proof path, but do not have a matching room
// ownership marker. A reconfigured station must not submit as the prior site.
func roomProofInScope(base, proof, marker string, cfg config) bool {
	owner, fingerprint, ok := strings.Cut(marker, ":")
	if !ok || fingerprint != roomDigest(proof) || cfg.Tid == "" {
		return true
	}
	server, err := serverURL(cfg.Server)
	if err != nil || base != server {
		return false
	}
	site, err := roomSiteID("", cfg.Tid, cfg)
	if err != nil {
		return false
	}
	return owner == roomOwner(cfg.Tid, site)
}

func startWindow(url string) error {
	switch runtime.GOOS {
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	default:
		return exec.Command("xdg-open", url).Start()
	}
}

func (c *apiClient) handshake(proof, action, tid string) (grantState, error) {
	return c.handshakeContext(context.Background(), proof, action, tid)
}

func (c *apiClient) handshakeContext(ctx context.Context, proof, action, tid string) (grantState, error) {
	var state grantState
	host, _ := os.Hostname()
	input, _ := json.Marshal(map[string]string{"action": action, "tid": tid, "host": host})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+"/hcb-agent", bytes.NewReader(input))
	if err != nil {
		return state, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Referer", c.base+"/")
	req.Header.Set("X-HCB-Agent", proof)
	res, err := c.http.Do(req)
	if err != nil {
		return state, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return state, fmt.Errorf("授权已失效或机位已变更（%d），请重新执行 submit login", res.StatusCode)
	}
	err = json.NewDecoder(io.LimitReader(res.Body, 16384)).Decode(&state)
	return state, err
}

func installedConfig() config {
	exe, err := os.Executable()
	if err != nil {
		return config{}
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	b, err := os.ReadFile(filepath.Join(filepath.Dir(exe), configName))
	if err != nil {
		return config{}
	}
	var cfg config
	if json.Unmarshal(b, &cfg) != nil {
		return config{}
	}
	return cfg
}

func installedContest() string {
	return installedConfig().Tid
}

func runAgent(c *apiClient, o options, out io.Writer) error {
	file, err := agentFile(c.base)
	if err != nil {
		return err
	}
	proof := deviceKey(c.base)
	if o.action == "logout" {
		if proof == "" {
			return nil
		}
		_, err = c.handshake(proof, "logout", "")
		if remove := os.Remove(file); remove != nil {
			return remove
		}
		fmt.Fprintln(out, "已清除本机 HCB Agent 授权")
		return err
	}
	tid := o.tid
	if tid == "" {
		tid = installedContest()
	}
	if !regexp.MustCompile("^[0-9a-f]{24}$").MatchString(tid) {
		return errors.New("请使用 --tid 指定 24 位比赛编号")
	}
	var state grantState
	if proof != "" && o.action == "start" {
		state, err = c.handshake(proof, "poll", tid)
	}
	if !state.Active || state.Tid != tid || err != nil {
		prior := proof
		key := make([]byte, 32)
		if _, err = rand.Read(key); err != nil {
			return err
		}
		proof = hex.EncodeToString(key)
		state, err = c.handshake(proof, "start", tid)
		if err != nil {
			return err
		}
		if !regexp.MustCompile("^[0-9]{8}$").MatchString(state.Code) {
			return errors.New("未收到八位授权码，请检查站点和插件版本")
		}
		link := c.base + "/contest/" + tid + "/agent"
		fmt.Fprintf(out, "请在本机浏览器确认比赛账号，输入授权码 %s\n%s\n", state.Code, link)
		_ = startWindow(link)
		until := time.Now().Add(3 * time.Minute)
		for time.Now().Before(until) {
			time.Sleep(2 * time.Second)
			state, err = c.handshake(proof, "poll", tid)
			if err != nil {
				return err
			}
			if state.Active {
				break
			}
		}
		if !state.Active || state.Tid != tid {
			return errors.New("授权超时或比赛不匹配")
		}
		if err = os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			return err
		}
		if err = atomicCopy(file, strings.NewReader(proof), 0600); err != nil {
			return err
		}
		if prior != "" {
			_, _ = c.handshake(prior, "logout", "")
		}
	}
	printSeat := func(current grantState) {
		seat := current.Seat
		if seat == "" {
			seat = "未分配座位"
		}
		scope := "浏览器参赛"
		if current.Submit {
			scope += " · 可使用 submit"
		}
		if current.Capture {
			scope += " · 请在采集窗口核对共享要求"
		}
		fmt.Fprintf(out, "HCB Agent · %s · 账号 %d · 队伍 %d · %s\n%s\n", current.Title, current.Account, current.Team, seat, scope)
	}
	printSeat(state)
	if o.action == "login" {
		fmt.Fprintln(out, "已关联 Submit。不会开启屏幕或摄像头。")
		return nil
	}
	var closeWindow func()
	defer func() {
		if closeWindow != nil {
			closeWindow()
		}
	}()
	captureOn := false
	syncWindow := func(enabled bool) {
		if enabled == captureOn {
			return
		}
		if !enabled {
			if closeWindow != nil {
				closeWindow()
				closeWindow = nil
			}
			captureOn = false
			return
		}
		stop, e := c.captureWindow(proof, tid, out)
		if e != nil {
			fmt.Fprintln(out, "未能启动采集窗口，可从比赛页点击开启画面采集。")
			return
		}
		closeWindow = stop
		captureOn = true
	}
	syncWindow(state.Capture)
	fmt.Fprintln(out, "正在报告机位状态。Ctrl+C 停止报告，submit logout 解除授权。")
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt)
	defer signal.Stop(stop)
	failures := 0
	for {
		current, err := c.handshake(proof, "heartbeat", tid)
		if err != nil || !current.Active {
			failures++
			if failures >= 3 {
				return errors.New("连续三次未能确认本机授权，请检查连接和机位")
			}
			fmt.Fprintln(out, "联系比赛服务器失败，正在重试…")
		} else {
			failures = 0
			if current.Seat != state.Seat || current.Submit != state.Submit || current.Capture != state.Capture {
				printSeat(current)
				state = current
			}
			syncWindow(current.Capture)
		}
		select {
		case <-stop:
			return nil
		case <-time.After(15 * time.Second):
		}
	}
}

// Use an isolated Chromium app profile when available. Only a single-use capture
// ticket is handed to the window. The Submit credential stays in the Agent.
func captureRuntime() string {
	var candidates []string
	switch runtime.GOOS {
	case "windows":
		for _, key := range []string{"ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"} {
			if root := os.Getenv(key); root != "" {
				candidates = append(candidates, filepath.Join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
					filepath.Join(root, "Google", "Chrome", "Application", "chrome.exe"))
			}
		}
	default:
		candidates = []string{"google-chrome", "chromium", "chromium-browser", "microsoft-edge", "firefox-esr", "firefox"}
	}
	for _, candidate := range candidates {
		if path, err := exec.LookPath(candidate); err == nil && filepath.IsAbs(path) {
			return path
		}
	}
	return ""
}

func (c *apiClient) captureWindow(proof, tid string, out io.Writer) (func(), error) {
	return c.captureWindowContext(context.Background(), proof, tid, out, captureRuntime(), true)
}

func (c *apiClient) captureWindowContext(ctx context.Context, proof, tid string, out io.Writer, exe string, fallback bool) (func(), error) {
	if exe != "" {
		state, err := c.handshakeContext(ctx, proof, "window", tid)
		if err != nil {
			return nil, err
		}
		if state.Active && state.Ticket == "" {
			fmt.Fprintln(out, "已检测到正在使用的采集窗口，保留现有画面。")
			return nil, nil
		}
		if !regexp.MustCompile("^[0-9a-f]{64}$").MatchString(state.Ticket) {
			return nil, errors.New("无效的采集窗口授权")
		}
		dir, err := makeRoomBrowserProfile(exe)
		if err == nil {
			target := c.base + "/hcb-agent/capture#" + state.Ticket
			args := []string{"--user-data-dir=" + dir, "--no-first-run", "--no-default-browser-check", "--window-size=660,820", "--app=" + target}
			if roomFirefox(exe) {
				args = firefoxArgs(dir, target, false)
			}
			cmd := exec.Command(exe, args...)
			if err = cmd.Start(); err == nil {
				fmt.Fprintln(out, "请在 HCB Agent 采集窗口确认共享，关闭窗口即可停止。")
				done := make(chan struct{})
				go func() { _ = cmd.Wait(); _ = os.RemoveAll(dir); close(done) }()
				return func() {
					select {
					case <-done:
					default:
						_ = cmd.Process.Kill()
						<-done
					}
					closeCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
					defer cancel()
					_, _ = c.handshakeContext(closeCtx, proof, "close", tid)
				}, nil
			}
			_ = os.RemoveAll(dir)
		}
	}
	if !fallback {
		return nil, errors.New("未能打开独立的采集浏览器")
	}
	url := c.base + "/contest/" + tid + "/live-capture/me"
	fmt.Fprintln(out, "请在本机浏览器确认共享，关闭共享即可停止采集。", url)
	_ = startWindow(url)
	return nil, nil
}
