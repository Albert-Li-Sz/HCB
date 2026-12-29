package server

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"hcb/deploy/internal/model"
)

type batchAction struct {
	selection
	Action  string `json:"action"`
	Confirm string `json:"confirm"`
}

func (s *Server) reserved(b model.Batch) error {
	if b.Group == "" {
		return nil
	}
	for _, other := range s.db.batches {
		if other.ID != b.ID && other.Group == b.Group && (other.State == "active" || other.State == "paused") && (other.Stream == "waiting" || other.Stream == "sending") {
			return fmt.Errorf("批次 %s 正在使用同一多播地址和端口", other.Name)
		}
	}
	return nil
}

func (s *Server) checkInvite(m station, b model.Batch) error {
	if m.Enrollment == "pending" && (m.EnrollmentExpires <= s.now() || !tokenFormat.MatchString(m.Invitation)) {
		return fmt.Errorf("%s 的邀请已到期，请在 Desktop 中重新下发或撤回", m.MachineID)
	}
	if b.Pool.Mode == "seat-dynamic" && m.Enrollment != "pending" {
		return fmt.Errorf("%s 需先通过 Desktop 下发 Agent 邀请", m.MachineID)
	}
	return nil
}

func (s *Server) start(b *model.Batch, v batchAction) ([]station, error) {
	if b.State != "draft" || len(v.Targets) == 0 || len(v.Targets) > maxTargets || v.Confirm != fmt.Sprintf("ERASE %d", len(v.Targets)) {
		return nil, errors.New("须逐台核对目标盘，并输入与整个草稿设备数量相符的擦除确认词")
	}
	img, err := s.checkResource(*b)
	if err != nil {
		return nil, err
	}
	if err = s.reserved(*b); err != nil {
		return nil, err
	}
	n := 0
	live := map[string]string{}
	for _, m := range s.db.stations {
		if m.BatchID == b.ID {
			n++
		}
		if m.State != "done" && m.State != "failed" && m.State != "cancelled" {
			live[m.Source] = m.MachineID
		}
	}
	if n != len(v.Targets) {
		return nil, errors.New("批次设备数量已变化，请重新核对全部目标盘")
	}
	changed := make([]station, 0, n)
	seen := make(map[string]bool, n)
	now := s.now()
	for _, t := range v.Targets {
		m, err := s.selected(t)
		if err != nil {
			return nil, err
		}
		if m.State != "staged" || m.BatchID != b.ID || seen[m.MachineID] || m.BootHash == "" {
			return nil, errors.New("请核对批次中的全部设备及其最新版本，不能重复或遗漏")
		}
		if now-m.SeenAt > 120000 {
			return nil, fmt.Errorf("%s 已超过两分钟未上报，请先检查连接", m.MachineID)
		}
		if m.Network.Address != "" && live[plainIP(m.Network.Address)] != "" {
			return nil, fmt.Errorf("%s 的地址被临时租约占用，请重新分配", m.MachineID)
		}
		if err = checkTarget(m, m.Disk, img); err != nil {
			return nil, err
		}
		if err = s.checkInvite(m, *b); err != nil {
			return nil, err
		}
		seen[m.MachineID] = true
		m.Previous = nil
		m.Challenge = key(32)
		m.State = "approved"
		m.Revision++
		changed = append(changed, m)
	}
	if err = s.capacity(changed, *b); err != nil {
		return nil, err
	}
	b.State = "active"
	b.ExpiresAt = now + int64(b.Minutes)*60000
	if b.Group != "" {
		b.Stream = "waiting"
	}
	return changed, nil
}

func (s *Server) cancelled(b *model.Batch) []station {
	var changed []station
	for _, m := range s.db.stations {
		if m.BatchID != b.ID || m.ClaimedAt != 0 {
			continue
		}
		if m.State == "staged" {
			m.undo()
		} else {
			m.State = "cancelled"
			m.Challenge = ""
			m.clearEnrollment()
			m.Revision++
		}
		changed = append(changed, m)
	}
	b.State = "cancelled"
	if b.Stream == "sending" || b.Stream == "waiting" {
		b.Stream = ""
	}
	return changed
}

func (s *Server) action(_ *http.Request, v batchAction) (any, error) {
	b, ok := s.db.batches[v.BatchID]
	if !ok {
		return nil, errors.New("找不到装机批次")
	}
	if b.State == "completed" || b.State == "cancelled" {
		return nil, errors.New("批次已结束")
	}
	if v.Action != "cancel" && b.ExpiresAt != 0 && b.ExpiresAt <= s.now() {
		return nil, errors.New("批次授权已过期")
	}
	var changed []station
	var err error
	switch v.Action {
	case "start":
		changed, err = s.start(&b, v)
		if err != nil {
			return nil, err
		}
	case "pause":
		if b.State != "active" {
			return nil, errors.New("仅能暂停正在运行的批次")
		}
		b.State = "paused"
	case "resume":
		if b.State != "paused" {
			return nil, errors.New("批次未暂停")
		}
		if _, err = s.checkResource(b); err != nil {
			return nil, err
		}
		if err = s.reserved(b); err != nil {
			return nil, err
		}
		for _, m := range s.db.stations {
			if m.BatchID == b.ID && m.State == "approved" {
				if err = s.checkInvite(m, b); err != nil {
					return nil, err
				}
			}
		}
		b.State = "active"
	case "send":
		if b.State != "active" || b.Stream != "waiting" {
			return nil, errors.New("该批次不在等待多播")
		}
		if s.firstJoin[b.ID] == 0 {
			return nil, errors.New("请等待至少一台设备加入多播组")
		}
		return nil, s.launch(b)
	case "cancel":
		changed = s.cancelled(&b)
	default:
		return nil, errors.New("未知的批次操作")
	}
	err = s.commit(change{Batches: []model.Batch{b}, Stations: changed, Log: []model.Activity{s.event(v.Action, b.Name, b.ID)}})
	if err == nil && v.Action == "cancel" {
		delete(s.firstJoin, b.ID)
	}
	return nil, err
}

type deviceAction struct {
	MachineID string `json:"machineId"`
	Revision  int64  `json:"revision"`
	Confirm   string `json:"confirm,omitempty"`
}

func (s *Server) machineAction(r *http.Request, v deviceAction) (any, error) {
	m, err := s.selected(model.Selection{MachineID: v.MachineID, Revision: v.Revision})
	if err != nil {
		return nil, err
	}
	action := strings.TrimPrefix(r.URL.Path, "/v1/admin/")
	if action != "retry" && v.Confirm != strings.ToUpper(action)+" "+m.MachineID {
		return nil, errors.New("确认词或设备编号不匹配")
	}
	b := s.db.batches[m.BatchID]
	c := change{Log: []model.Activity{s.event(action, m.MachineID, m.BatchID)}}
	terminal := m.State == "failed" || m.State == "done" || m.State == "cancelled"
	switch action {
	case "release":
		if !terminal && m.State != "reset" {
			return nil, errors.New("释放前须结束部署，确认旧机器已断网")
		}
		c.RemoveStation = m.MachineID
		return nil, s.commit(c)
	case "reset":
		if !terminal && m.State != "pending" {
			return nil, errors.New("请先结束原批次或等待安装完成")
		}
		// Never let a reset free a possibly applied dynamic lease. Keeping the
		// assigned address here also lets a sequential reinstall reuse it.
		if m.RequestedIP != "" {
			if m.Network.Address != "" {
				return nil, errors.New("有两份地址待确认，断开设备后才能释放")
			}
			m.Network = model.Network{Mode: "static", Address: m.RequestedIP}
			m.Seat = m.RequestedSeat
		}
		m = station{Machine: model.Machine{MachineID: m.MachineID, Order: m.Order, Revision: m.Revision, Inventory: m.Inventory, Network: m.Network, Seat: m.Seat, Hostname: m.Hostname, State: "reset", Source: m.Source, SeenAt: s.now()}, LeaseScope: m.LeaseScope}
	case "retry":
		if m.State != "failed" || !m.Report.Retryable || m.RetryUntil <= s.now() || s.now()-m.SeenAt > 120000 || m.ClaimedAt != 0 || b.State != "active" || b.ExpiresAt <= s.now() || m.BootHash == "" {
			return nil, errors.New("仅允许在原授权期内重试写盘前失败的下载")
		}
		if err = s.checkInvite(m, b); err != nil {
			return nil, err
		}
		img, err := s.checkResource(b)
		if err != nil {
			return nil, err
		}
		if err = checkTarget(m, m.Disk, img); err != nil {
			return nil, err
		}
		m.State = "approved"
		m.Report = model.Report{}
		m.RetryUntil = 0
		m.Challenge = key(32)
	case "abandon":
		if m.State != "installing" || s.now()-m.SeenAt < int64(10*time.Minute/time.Millisecond) {
			return nil, errors.New("仅能处理安装中且超过 10 分钟无上报的离线机器，须先确认已物理断开")
		}
		m.State = "failed"
		m.Report = model.Report{BatchID: m.BatchID, Phase: "failed", Message: "工作人员确认已断开，结束跟踪"}
		m.BootHash, m.ReportHash = "", ""
	default:
		return nil, errors.New("未知的设备操作")
	}
	m.Revision++
	c.Stations = []station{m}
	return nil, s.commit(c)
}
