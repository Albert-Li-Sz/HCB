package desk

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sync"
)

type renderState struct {
	Active    bool   `json:"active"`
	Contest   string `json:"contest"`
	Status    string `json:"status"`
	Stage     string `json:"stage,omitempty"`
	Encoder   string `json:"encoder"`
	Run       string `json:"run"`
	Queue     int    `json:"queue"`
	QueueMore *bool  `json:"queueMore,omitempty"`
	Backoff   int    `json:"backoff"`
	Failed    int    `json:"failed"`
}
type renderer struct {
	mu    sync.Mutex
	state renderState
	input io.WriteCloser
}

func (r *renderer) snapshot() renderState { r.mu.Lock(); defer r.mu.Unlock(); return r.state }
func (r *renderer) stop() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.input != nil {
		_ = r.input.Close()
	}
	r.state = renderState{Status: "stopped"}
	r.input = nil
}

func (c *client) rendering(ctx context.Context, action, tid string) response {
	if action == "renderState" {
		return data(c.renderer.snapshot())
	}
	if action == "renderStop" {
		c.renderer.stop()
		return data(c.renderer.snapshot())
	}
	if c.secret == "" || !regexp.MustCompile("^[0-9a-f]{24}$").MatchString(tid) {
		return fail("请先登录并选择比赛", 400)
	}
	if c.renderer.snapshot().Active {
		return fail("本机正在渲染，请先暂停", 409)
	}
	check := c.run(ctx, "api", input{Path: "/contest/" + tid + "/reactions/manage/data?page=1"})
	if check.Error != "" {
		return check
	}
	exe, err := os.Executable()
	if err != nil {
		return fail("无法定位工作站程序", 500)
	}
	name := "hcb-renderer"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	path := filepath.Join(filepath.Dir(exe), name)
	cache, err := os.UserCacheDir()
	if err != nil {
		return fail("无法访问渲染缓存", 500)
	}
	out := filepath.Join(cache, "HCB", "Render")
	if os.MkdirAll(out, 0700) != nil {
		return fail("无法创建渲染缓存", 500)
	}
	// Input is a private pipe. Neither the grant nor the contest URL appears on the command line.
	cmd := exec.Command(path)
	in, err := cmd.StdinPipe()
	if err != nil {
		return fail("无法建立渲染通道", 500)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fail("无法读取渲染进度", 500)
	}
	if cmd.Start() != nil {
		return fail("未找到本机渲染组件，请重新安装完整的 HCB Desktop", 500)
	}
	if json.NewEncoder(in).Encode(map[string]string{"proof": c.secret, "base": c.base + "/contest/" + tid + "/reactions/desktop", "out": out}) != nil {
		_ = in.Close()
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return fail("无法启动渲染", 500)
	}
	r := &c.renderer
	r.mu.Lock()
	r.input = in
	r.state = renderState{Active: true, Contest: tid, Status: "probe"}
	r.mu.Unlock()
	go func() {
		scan := bufio.NewScanner(stdout)
		for scan.Scan() {
			var status renderState
			if json.Unmarshal(scan.Bytes(), &status) != nil || status.Status == "" {
				continue
			}
			status.Contest = tid
			status.Active = true
			r.mu.Lock()
			if r.input == in {
				r.state = status
			}
			r.mu.Unlock()
		}
		_ = cmd.Wait()
		_ = in.Close()
		r.mu.Lock()
		if r.input == in {
			r.state = renderState{Status: "failed"}
			r.input = nil
		}
		r.mu.Unlock()
	}()
	return data(r.snapshot())
}
