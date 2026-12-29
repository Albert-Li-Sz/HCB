package server

import (
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"reflect"
	"strings"

	"hcb/deploy/internal/clone"
	"hcb/deploy/internal/model"
	"hcb/deploy/internal/pxe"
)

func validateInventory(inv *model.Inventory) error {
	mac, err := pxe.MAC(inv.MAC)
	if err != nil {
		return errors.New("网卡 MAC 无效")
	}
	inv.MAC = mac
	if len(inv.Disks) > 16 || inv.RAM <= 0 || inv.RAM > 1<<55 ||
		!clean(inv.Serial, 256) || !clean(inv.CPU, 256) || !clean(inv.UUID, 128) || !clean(inv.NIC, 64) ||
		inv.Firmware != "UEFI" && inv.Firmware != "BIOS" {
		return errors.New("请核对启动方式和机器硬件清单")
	}
	if inv.Disks == nil {
		inv.Disks = []model.Disk{}
	}
	names, serials := map[string]bool{}, map[string]bool{}
	for _, d := range inv.Disks {
		if clone.ValidateDisk(d) != nil || !clean(d.Model, 256) || strings.ContainsAny(d.Serial, "*?[]") || names[d.Name] || serials[d.Serial] {
			return errors.New("目标盘名称或序列号无效、重复")
		}
		names[d.Name], serials[d.Serial] = true, true
	}
	return nil
}
func (s *Server) register(r *http.Request, inv model.Inventory) (any, error) {
	if err := validateInventory(&inv); err != nil {
		return nil, err
	}
	id := machineID(inv.MAC)
	secret := bearer(r)
	m, exists := s.db.stations[id]
	if exists && m.BootHash != "" {
		if !authorized(m.BootHash, secret) || !reflect.DeepEqual(m.Inventory, inv) {
			return nil, errors.New("机器已登记或硬件有变动，须由管理员核对并重置")
		}
		s.touch(&m)
		return s.buildPlan(m), nil
	}
	if exists && m.State != "reset" {
		return nil, errors.New("已停用此设备的网络启动")
	}
	if !exists && len(s.db.stations) >= maxMachines {
		return nil, errors.New("设备清单已满")
	}
	uuid := strings.ToLower(inv.UUID)
	uuidOK := strings.Trim(uuid, "-0") != "" && strings.Trim(uuid, "-f") != ""
	if exists && uuidOK && m.UUID != "" && !strings.EqualFold(m.UUID, uuid) {
		return nil, errors.New("机器 UUID 已变化，须核对并释放原设备")
	}
	ip := source(r)
	hash := fingerprint(secret)
	if hash == s.adminHash {
		return nil, errScope
	}
	for _, k := range s.db.keys {
		if hash == k.Hash {
			return nil, errScope
		}
	}
	for _, other := range s.db.stations {
		if other.MachineID == id {
			continue
		}
		if hash == other.BootHash || hash == other.ReportHash {
			return nil, errScope
		}
		if uuidOK && strings.EqualFold(other.UUID, uuid) {
			return nil, errors.New("此机器已通过其他网卡登记，请核对网卡和设备编号")
		}
		if ip != "" && (ip == plainIP(other.Network.Address) || ip == plainIP(other.RequestedIP) || other.Previous != nil && ip == plainIP(other.Previous.Network.Address)) {
			return nil, errors.New("临时租约与已保留地址冲突，请检查 DHCP 范围")
		}
	}
	if !exists {
		// Preserve a generation across release and re-registration of the same
		// MAC. An operator with an old tab must not be able to select a new boot.
		m.Order = s.db.order + 1
		m.Revision = s.db.order << 20
	}
	m.MachineID = id
	m.Inventory = inv
	m.State = "pending"
	m.Revision++
	m.BootHash = hash
	m.SeenAt = s.now()
	m.Source = ip
	if err := s.commit(change{Stations: []station{m}, Log: []model.Activity{s.event("register", id, "")}}); err != nil {
		return nil, err
	}
	return s.buildPlan(m), nil
}
func (s *Server) approved(m station, b model.Batch) bool {
	return !s.closed && (s.storage == nil || !s.storage.broken) && m.State == "approved" && m.Challenge != "" && m.ClaimedAt == 0 && b.State == "active" && s.now() < b.ExpiresAt
}

func (s *Server) buildPlan(m station) model.Plan {
	p := model.Plan{MachineID: m.MachineID, MAC: m.MAC, State: m.State, BatchID: m.BatchID, DeployURL: s.cfg.BaseURL}
	if p.State == "staged" || p.State == "pending" {
		p.State = "pending"
		p.BatchID = ""
		return p
	}
	b := s.db.batches[m.BatchID]
	if m.State != "approved" {
		return p
	}
	if s.now() >= b.ExpiresAt || b.State == "cancelled" {
		p.State = "cancelled"
		return p
	}
	if !s.approved(m, b) {
		p.State = "paused"
		return p
	}
	img, err := s.checkResource(b)
	if err != nil {
		p.State = "paused"
		return p
	}
	p.Image = img.Image
	p.Image.URL = s.cfg.BaseURL + "/v1/boot/" + m.MachineID + "/image"
	p.Image.BytesPerSecond = b.BytesPerSecond
	if b.Stream == "waiting" || b.Stream == "sending" {
		p.Image.Group = b.Group
		p.Image.StreamID = b.ID
		p.Image.JoinSeconds = b.JoinSeconds
	}
	p.Server, p.SiteID, p.Tid, p.Area = b.Server, b.SiteID, b.Tid, b.Area
	p.Disk, p.Hostname, p.Network, p.Seat = m.Disk, m.Hostname, m.Network, m.Seat
	p.SeatNetwork = b.Pool.Mode == "seat-dynamic"
	p.TrustedLAN = s.cfg.TrustedLAN
	p.Claim = m.Challenge
	return p
}

// Polls are heartbeats, not durable changes. Publish them in 15-second
// intervals so unchanged desks do not invalidate every dashboard request.
func (s *Server) touch(m *station) {
	if now := s.now(); now-m.SeenAt >= 15000 {
		m.SeenAt = now
		s.db.stations[m.MachineID] = *m
		s.db.revision++
	}
}

func (s *Server) plan(w http.ResponseWriter, r *http.Request) {
	secret := bearer(r)
	s.mu.Lock()
	m, ok := s.db.stations[r.PathValue("id")]
	if !ok || !authorized(m.BootHash, secret) {
		s.mu.Unlock()
		fail(w, errAuth)
		return
	}
	if m.ClaimedAt == 0 {
		s.touch(&m)
	}
	plan := s.buildPlan(m)
	s.mu.Unlock()
	respond(w, 200, plan)
}

func (s *Server) claim(r *http.Request, v model.Claim) (any, error) {
	m, ok := s.db.stations[r.PathValue("id")]
	if !ok || !authorized(m.BootHash, bearer(r)) {
		return nil, errAuth
	}
	b := s.db.batches[m.BatchID]
	if !s.approved(m, b) || v.BatchID != m.BatchID || v.Claim != m.Challenge || v.Disk != m.Disk {
		return nil, errors.New("写盘授权已失效、已领取或磁盘已改变")
	}
	p := s.buildPlan(m)
	if p.State != "approved" || p.Image.SHA256 != v.SHA256 {
		return nil, errors.New("请检查镜像和批次状态")
	}
	if err := s.checkInvite(m, b); err != nil {
		return nil, err
	}
	p.State = "installing"
	p.Claim = ""
	p.Credential = key(32)
	if m.Invitation != "" {
		p.Token, p.ExpiresAt = m.Invitation, m.EnrollmentExpires
		m.Invitation = ""
		m.Enrollment = "delivered"
	}
	m.ReportHash = fingerprint(p.Credential)
	m.Challenge = ""
	m.State = "installing"
	m.ClaimedAt = s.now()
	m.SeenAt = m.ClaimedAt
	m.Report = model.Report{BatchID: m.BatchID, Phase: "installing"}
	m.Revision++
	// Commit + fsync before returning ANY secret. A lost response may require
	// manual recovery, but no second caller can obtain a write authorization.
	if err := s.commit(change{Stations: []station{m}, Log: []model.Activity{s.event("claim", m.MachineID+" · "+m.Disk.Serial, b.ID)}}); err != nil {
		return nil, err
	}
	return p, nil
}

func validReport(v model.Report) bool {
	if v.Bytes < 0 || v.Bytes > v.Total || v.Total > 4<<40 || len(v.Checks) > 32 || !clean(v.Message, 1024) {
		return false
	}
	if v.IP != "" {
		ip, err := netip.ParseAddr(v.IP)
		if err != nil || !ip.Is4() || !ip.IsGlobalUnicast() {
			return false
		}
	}
	for _, c := range v.Checks {
		if c.Name == "" || !clean(c.Name, 120) || !clean(c.Detail, 512) {
			return false
		}
	}
	return true
}
func (s *Server) report(r *http.Request, v model.Report) (any, error) {
	m, ok := s.db.stations[r.PathValue("id")]
	secret := bearer(r)
	postInstall := authorized(m.ReportHash, secret)
	if !ok || (!postInstall && !authorized(m.BootHash, secret)) {
		return nil, errAuth
	}
	if m.BatchID == "" || v.BatchID != m.BatchID || !validReport(v) || v.Retryable && (v.Phase != "failed" || m.ClaimedAt != 0) {
		return nil, errors.New("上报批次或自检结果无效")
	}
	if postInstall && v.Phase != "ready" && v.Phase != "failed" || !postInstall && v.Phase == "ready" {
		return nil, errScope
	}
	if m.State == "done" || m.State == "failed" {
		if reflect.DeepEqual(m.Report, v) {
			return nil, nil
		}
		return nil, errors.New("设备已经结束，不能更改最终报告")
	}
	b := s.db.batches[m.BatchID]
	now := s.now()
	switch v.Phase {
	case "joined", "multicast", "unicast", "repair", "verify":
		if m.State != "approved" || b.ExpiresAt <= now {
			return nil, errors.New("当前不能上报接收进度")
		}
		// Clients before unicast support reported every HTTP range as a repair.
		if v.Phase == "repair" && b.Group == "" {
			v.Phase = "unicast"
		}
		if v.Phase == "joined" {
			if b.Group == "" {
				return nil, errors.New("未配置多播组")
			}
			if b.Stream == "waiting" && s.firstJoin[b.ID] == 0 {
				s.firstJoin[b.ID] = now
			}
		}
	case "installing", "rebooting", "ready":
		if m.State != "installing" || m.ClaimedAt == 0 {
			return nil, errors.New("此设备尚未取得写盘授权")
		}
		if v.Phase == "ready" {
			if m.Network.Mode == "static" && v.IP != plainIP(m.Network.Address) {
				return nil, errors.New("实测地址与计划不符")
			}
			m.State = "done"
		}
	case "failed":
		if m.State != "approved" && m.State != "installing" {
			return nil, errors.New("此设备未获部署授权")
		}
		m.State = "failed"
		if v.Retryable {
			m.RetryUntil = min(b.ExpiresAt, now+15*60*1000)
		}
		m.Challenge = ""
	default:
		return nil, errors.New("未知的装机进度")
	}
	persist := v.Phase == "ready" || v.Phase == "failed" || v.Phase == "rebooting" && m.Report.Phase != "rebooting"
	m.Report = v
	m.SeenAt = now
	if persist {
		m.Revision++
		return nil, s.commit(change{Stations: []station{m}, Log: []model.Activity{s.event(v.Phase, fmt.Sprintf("%s · %s", m.MachineID, m.Hostname), m.BatchID)}})
	}
	s.db.stations[m.MachineID] = m
	s.db.revision++
	return nil, nil
}
