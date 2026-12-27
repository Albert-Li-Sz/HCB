package desk

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/Albert-Li-Sz/HCB/desktop/internal/labremote"
)

type labTask struct {
	id, state, action, permission string
	actor                         int
	targets                       []string
	assets                        []labremote.Asset
	ctx                           context.Context
	cancel                        context.CancelFunc
	cancelRequested, revoked      bool
	result                        []labremote.Result
	err                           string
	input                         chan labTerminalInput
	output                        []byte
	truncated                     bool
	authorizedUntil               time.Time
	finishedAt                    time.Time
}

type labTerminalInput struct {
	bytes []byte
	size  labremote.Size
}

func (t *labTask) active() bool {
	return t.state == "starting" || t.state == "running"
}

func (t *labTask) revoke() {
	t.revoked, t.cancelRequested = true, true
	t.output = nil
	t.result = nil
	t.err = "本场授权或设备名单已变化，远程操作已停止"
	if !t.active() {
		t.state = "canceled"
	}
	t.cancel()
}

func (s *labScope) rememberTask(t *labTask) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.taskOrder) >= labRememberTasks {
		for i, id := range s.taskOrder {
			if !s.tasks[id].active() {
				delete(s.tasks, id)
				s.taskOrder = append(s.taskOrder[:i], s.taskOrder[i+1:]...)
				break
			}
		}
	}
	s.tasks[t.id] = t
	s.taskOrder = append(s.taskOrder, t.id)
}

func makeLabTask(s *labScope, action, permission string, actor int, targets []string, assets []labremote.Asset, slots chan struct{}) (*labTask, bool) {
	select {
	case slots <- struct{}{}:
	default:
		return nil, false
	}
	ctx, cancel := context.WithCancel(s.ctx)
	return &labTask{id: rand.Text(), action: action, permission: permission, actor: actor,
		targets: targets, assets: assets, ctx: ctx, cancel: cancel, authorizedUntil: time.Now().Add(labReadLease)}, true
}

type labBatchRequest struct {
	labremote.Batch
	ExpectedTargets []labremote.Asset
	OS              string
	Command         string
	Direction       string
	LocalToken      string
	RemotePath      string
	Overwrite       bool
}

func (c *client) startLabBatch(ctx context.Context, s *labScope, action string, body json.RawMessage) response {
	var request labBatchRequest
	if !decodeLab(body, &request) || len(request.Targets) == 0 || len(request.Targets) > labMaxTargets ||
		request.Concurrency < 0 || request.Concurrency > labMaxConcurrency ||
		request.TimeoutSeconds < 0 || request.TimeoutSeconds > 1800 {
		return fail("机房任务范围、并发或超时参数无效", 400)
	}
	permission, local := "terminal", ""
	switch action {
	case "labRemoteCommand":
		permission = "command"
		if request.OS != "windows" && request.OS != "linux" ||
			len(request.Command) > 8192 || strings.TrimSpace(request.Command) == "" || strings.ContainsRune(request.Command, 0) {
			return fail("请选择一个目标系统并输入有效命令", 400)
		}
	case "labRemoteTransfer":
		switch request.Direction {
		case "upload":
			permission = "distribute"
		case "download":
			permission = "collect"
		default:
			return fail("请选择传输方向", 400)
		}
		local = s.transferPath(request.LocalToken, request.Direction)
		if local == "" || request.RemotePath == "" || len(request.RemotePath) > 4096 {
			return fail("请重新选择本机文件或目录，并填写有效远端路径", 400)
		}
	}
	approval, assets, failure := s.require(ctx, permission, request.Targets)
	if failure.Error != "" {
		return failure
	}
	if approval.Operator <= 0 {
		return fail("无法核对本场远程操作员，请重新授权", 403)
	}
	if !sameLabAssets(assets, request.ExpectedTargets) {
		return fail("已批准设备的连接信息已变化，请刷新并重新确认", 409)
	}
	if action == "labRemoteCommand" {
		for _, asset := range assets {
			if asset.OS != request.OS {
				return fail("所选设备与命令的目标系统不一致", 400)
			}
		}
	}
	if ctx.Err() != nil || s.ctx.Err() != nil {
		return fail("机房操作已取消", 409)
	}
	slots := c.lab.jobSlots
	task, ok := makeLabTask(s, action, permission, approval.Operator, request.Targets, assets, slots)
	if !ok {
		return fail("已有机房任务在运行，请稍后重试", 429)
	}
	task.state = "running"
	s.rememberTask(task)
	c.lab.workers.Go(func() {
		defer func() { <-slots }()
		s.executeLabTask(task, func(remote *labremote.Client) ([]labremote.Result, error) {
			switch action {
			case "labRemoteConnect":
				return remote.Connect(task.ctx, request.Batch)
			case "labRemoteCommand":
				return remote.Run(task.ctx, labremote.CommandRequest{Batch: request.Batch, OS: request.OS, Command: request.Command})
			default:
				return remote.Transfer(task.ctx, labremote.TransferRequest{
					Batch: request.Batch, Direction: request.Direction, LocalPath: local,
					RemotePath: request.RemotePath, Overwrite: request.Overwrite, Contest: s.contest,
				})
			}
		})
	})
	return data(map[string]string{"id": task.id, "state": "running"})
}

func (s *labScope) executeLabTask(t *labTask, operation func(*labremote.Client) ([]labremote.Result, error)) {
	defer t.cancel()
	var results []labremote.Result
	var failure string
	startErr := s.audit(t, "started", nil)
	if startErr != nil {
		failure = "无法写入本机远程操作记录，请检查桌面配置目录"
	} else if t.ctx.Err() == nil {
		remote, err := labremote.New(labremote.Config{Assets: t.assets})
		if err != nil {
			failure = "无法初始化 SSH，请检查已批准设备、系统 SSH 身份代理和 known_hosts 配置"
		} else {
			results, err = operation(remote)
			_ = remote.Close()
			if err != nil && !errors.Is(err, context.Canceled) {
				failure = err.Error()
				if len(failure) > 300 {
					failure = "远程操作失败，请核对连接与作业参数"
				}
			}
		}
	}
	state := "done"
	if t.ctx.Err() != nil {
		state = "canceled"
	}
	if len(results) == 0 && (failure != "" || state == "canceled") {
		status, code, message := "not_started", "setup_failed", failure
		if t.input != nil && failure != "" {
			status, code = "failed", "terminal_open_failed"
		}
		if state == "canceled" {
			code, message = "canceled", "作业已取消"
		}
		for _, target := range t.targets {
			results = append(results, labremote.Result{AssetID: target, Status: status, Code: code, Message: message})
		}
	}
	auditState := state
	if failure != "" && state == "done" {
		auditState = "failed"
	}
	if startErr == nil && s.audit(t, auditState, results) != nil && failure == "" {
		failure = "作业已结束，但未能保存本机结果记录"
	}
	limitLabOutputs(results)
	s.mu.Lock()
	defer s.mu.Unlock()
	t.finishedAt = time.Now()
	if t.revoked {
		t.state = "canceled"
		return
	}
	t.state = state
	t.err = failure
	t.result = results
}

func limitLabOutputs(results []labremote.Result) {
	limit := min(32<<10, (1<<19)/max(1, len(results)))
	for i := range results {
		r := &results[i]
		if len(r.Stdout) > limit {
			r.Stdout = strings.ToValidUTF8(r.Stdout[:limit], "�")
			r.Truncated = true
		}
		if len(r.Stderr) > limit {
			r.Stderr = strings.ToValidUTF8(r.Stderr[:limit], "�")
			r.Truncated = true
		}
	}
}
