package desk

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/Albert-Li-Sz/HCB/desktop/internal/labremote"
)

func (c *client) startLabTerminal(ctx context.Context, s *labScope, body json.RawMessage) response {
	var request struct {
		AssetID         string
		ExpectedTargets []labremote.Asset
		labremote.Size
	}
	if !decodeLab(body, &request) || request.AssetID == "" || !validLabSize(request.Size) {
		return fail("请选择一台已批准设备并核对终端尺寸", 400)
	}
	targets := []string{request.AssetID}
	approval, assets, failure := s.require(ctx, "terminal", targets)
	if failure.Error != "" {
		return failure
	}
	if approval.Operator <= 0 {
		return fail("无法核对本场远程操作员，请重新授权", 403)
	}
	if !sameLabAssets(assets, request.ExpectedTargets) {
		return fail("已批准设备的连接信息已变化，请刷新并重新确认", 409)
	}
	if ctx.Err() != nil || s.ctx.Err() != nil {
		return fail("机房操作已取消", 409)
	}
	slots := c.lab.termSlots
	task, ok := makeLabTask(s, "labRemoteTerminalOpen", "terminal", approval.Operator, targets, assets, slots)
	if !ok {
		return fail("已达到同时打开的远程终端数量", 429)
	}
	task.state = "starting"
	task.input = make(chan labTerminalInput, 32)
	s.rememberTask(task)
	c.lab.workers.Go(func() {
		defer func() { <-slots }()
		s.executeLabTask(task, func(remote *labremote.Client) ([]labremote.Result, error) {
			terminal, err := remote.OpenTerminal(task.ctx, request.AssetID, request.Size, labTerminalOutput{s, task})
			if err != nil {
				return nil, err
			}
			s.mu.Lock()
			task.state = "running"
			s.mu.Unlock()
			ctx, stop := context.WithCancel(task.ctx)
			defer stop()
			pump := make(chan struct{})
			go func() {
				defer close(pump)
				for {
					select {
					case <-ctx.Done():
						return
					case message := <-task.input:
						if ctx.Err() != nil {
							return
						}
						var issue error
						if len(message.bytes) != 0 {
							_, issue = terminal.Write(message.bytes)
						} else {
							issue = terminal.Resize(message.size)
						}
						if issue != nil {
							_ = terminal.Close()
							return
						}
					}
				}
			}()
			result := terminal.Wait()
			stop()
			<-pump
			return []labremote.Result{result}, nil
		})
	})
	return data(map[string]string{"id": task.id, "state": "starting"})
}

type labTerminalOutput struct {
	scope *labScope
	task  *labTask
}

func (o labTerminalOutput) Write(p []byte) (int, error) {
	o.scope.mu.Lock()
	defer o.scope.mu.Unlock()
	if !o.task.revoked && o.task.ctx.Err() == nil {
		const limit = 256 << 10
		// Preserve stream order until the reader catches up. Report data loss.
		n := min(limit-len(o.task.output), len(p))
		o.task.output = append(o.task.output, p[:n]...)
		o.task.truncated = o.task.truncated || n != len(p)
	}
	return len(p), nil
}

func validLabSize(size labremote.Size) bool {
	return size.Cols >= 1 && size.Cols <= 500 && size.Rows >= 1 && size.Rows <= 200
}

func (s *labScope) labTaskAction(action string, body json.RawMessage) response {
	var request struct {
		ID   string
		Data []byte
		labremote.Size
	}
	if !decodeLab(body, &request) || len(request.ID) > 64 || request.ID == "" || len(request.Data) > 4096 {
		return fail("无效的远程作业请求", 400)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.tasks[request.ID]
	terminal := strings.HasPrefix(action, "labRemoteTerminal")
	if t == nil || (t.input != nil) != terminal {
		return fail("远程作业已失效，请刷新后重试", 404)
	}
	if !t.revoked && time.Now().After(t.authorizedUntil) {
		t.revoke()
	}
	switch action {
	case "labRemoteTerminalClose":
		t.cancelRequested = true
		t.cancel()
		return data(map[string]bool{"ok": true})
	case "labRemoteTerminalRead":
		output, truncated := t.output, t.truncated
		t.output, t.truncated = nil, false
		state := t.state
		if state == "canceled" {
			state = "done"
		}
		reply := map[string]any{"id": t.id, "state": state, "output": "", "truncated": truncated}
		if len(output) != 0 {
			reply["output"] = output
		}
		if len(t.result) != 0 {
			reply["result"] = t.result[0]
		} else if state == "done" && t.err != "" {
			status := "failed"
			if t.state == "canceled" {
				status = "canceled"
			}
			reply["result"] = labremote.Result{AssetID: t.targets[0], Status: status, Message: t.err}
		}
		return labData(reply)
	case "labRemoteTerminalWrite", "labRemoteTerminalResize":
		if t.state != "running" || t.ctx.Err() != nil {
			return fail("远程终端当前不可输入", 409)
		}
		if action == "labRemoteTerminalWrite" && len(request.Data) == 0 ||
			action == "labRemoteTerminalResize" && (!validLabSize(request.Size) || len(request.Data) != 0) {
			return fail("无效的终端输入或窗口尺寸", 400)
		}
		select {
		case t.input <- labTerminalInput{bytes: request.Data, size: request.Size}:
			return data(map[string]bool{"ok": true})
		default:
			return fail("远程终端正在处理输入，请稍后重试", 429)
		}
	case "labRemoteCancel":
		if t.active() {
			t.cancelRequested = true
			t.cancel()
		}
	}
	results := t.result
	if results == nil {
		results = []labremote.Result{}
	}
	return labData(map[string]any{"id": t.id, "state": t.state, "results": results, "error": t.err, "cancelRequested": t.cancelRequested})
}
