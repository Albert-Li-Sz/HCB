package server

import (
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"hcb/deploy/internal/allocator"
	"hcb/deploy/internal/clone"
	"hcb/deploy/internal/model"
	"hcb/deploy/internal/transfer"
)

func clean(v string, n int) bool {
	return utf8.RuneCountInString(v) <= n && strings.IndexFunc(v, unicode.IsControl) < 0
}
func (s *Server) create(_ *http.Request, v model.BatchSpec) (any, error) {
	if len(s.db.batches) >= 8192 {
		return nil, errors.New("批次数量已达上限，请归档历史部署数据")
	}
	v.Name = strings.TrimSpace(v.Name)
	if v.Name == "" || !clean(v.Name, 60) {
		return nil, errors.New("批次名称需为 1 至 60 个可见字符")
	}
	if err := s.validateScope(v.Scope); err != nil {
		return nil, err
	}
	if v.Minutes == 0 {
		v.Minutes = 120
	}
	if v.JoinSeconds == 0 {
		v.JoinSeconds = 60
	}
	if v.BytesPerSecond == 0 {
		v.BytesPerSecond = 50 << 20
	}
	if v.Minutes < 5 || v.Minutes > 1440 || v.JoinSeconds < 5 || v.JoinSeconds > 600 || v.BytesPerSecond < 1<<16 || v.BytesPerSecond > 10<<30 {
		return nil, errors.New("授权需为 5 到 1440 分钟，等待需为 5 到 600 秒，限速需为 64 KiB/s 到 10 GiB/s")
	}
	if len(v.Pool.Exclude) > 65536 {
		return nil, errors.New("排除地址过多")
	}
	if v.HTTPBytesPerSecond != 0 && !validHTTPRate(v.HTTPBytesPerSecond) {
		return nil, errHTTPRate
	}
	if err := allocator.Validate(v); err != nil {
		return nil, err
	}
	b := model.Batch{BatchSpec: v, ID: key(12), CreatedAt: s.now(), State: "draft"}
	r, err := s.checkResource(b)
	if err != nil {
		return nil, err
	}
	if b.Group != "" {
		ap, err := netip.ParseAddrPort(b.Group)
		if err != nil || ap.Port() < 1024 || transfer.Validate(streamFor(b, r)) != nil {
			return nil, errors.New("多播地址需为 239.x.x.x，端口为 1024 至 65535")
		}
	}
	return b, s.commit(change{Batches: []model.Batch{b}, Log: []model.Activity{s.event("create", b.Name, b.ID)}})
}

type selection struct {
	BatchID string            `json:"batchId"`
	Targets []model.Selection `json:"targets"`
}

func (s *Server) draft(v selection) (model.Batch, error) {
	b, ok := s.db.batches[v.BatchID]
	if !ok || b.State != "draft" {
		return b, errors.New("请选择一个仍在准备中的批次")
	}
	if len(v.Targets) == 0 || len(v.Targets) > maxTargets {
		return b, errors.New("一次请选择 1 到 1000 台设备")
	}
	return b, nil
}

func checkTarget(m station, d model.Disk, r resource) error {
	if !slices.Contains(m.Disks, d) || clone.ValidateDisk(d) != nil || d.Sector != 512 && d.Sector != 4096 {
		return fmt.Errorf("%s 的硬盘与登记时不符或序列号、扇区不完整", m.MachineID)
	}
	if r.Kind == "clone" {
		if d.Size != r.DiskBytes || d.Sector != r.Sector || !strings.EqualFold(m.Firmware, "uefi") {
			return fmt.Errorf("%s 需以 UEFI 启动，整盘容量和扇区大小必须与母盘一致", m.MachineID)
		}
	} else if d.Size < 32<<30 {
		return fmt.Errorf("%s 的目标盘小于 32 GiB", m.MachineID)
	}
	if need, gap := m.MemoryRequirements(r.Image); gap > 0 {
		return fmt.Errorf("%s 内存不足，需至少 %d MiB 可用且镜像不超过总内存的 90%%，还差 %d MiB", m.MachineID, (need+(1<<20)-1)>>20, (gap+(1<<20)-1)>>20)
	}
	return nil
}

// seatKey scopes physical seats to a published contest at one site.
type seatKey struct {
	scope model.Scope
	seat  string
}

func plainIP(v string) string { host, _, _ := strings.Cut(v, "/"); return host }

// Protect a draft's previous reservation until it is actually started.
// The operator can always undo staging without introducing duplicate leases.
func (s *Server) fleet(except map[string]bool) ([]model.Machine, map[seatKey]string) {
	rows := make([]model.Machine, 0, len(s.db.stations)+1)
	seats := make(map[seatKey]string)
	used := make(map[string]bool)
	for _, m := range s.db.stations {
		rows = append(rows, m.Machine)
		if m.BatchID != "" {
			used[m.BatchID] = true
		}
		if !except[m.MachineID] {
			if m.Seat != "" {
				seats[seatKey{m.LeaseScope, m.Seat}] = m.MachineID
			}
			if m.RequestedSeat != "" {
				seats[seatKey{m.LeaseScope, m.RequestedSeat}] = m.MachineID
			}
		}
		if old := m.Previous; old != nil {
			if old.Seat != "" {
				seats[seatKey{old.Scope, old.Seat}] = m.MachineID
			}
			rows = append(rows, model.Machine{MachineID: "previous-" + m.MachineID, Hostname: old.Hostname, Network: old.Network})
		}
	}
	for id := range used {
		b := s.db.batches[id]
		u, _ := url.Parse(b.Server)
		if u != nil {
			rows = append(rows, model.Machine{MachineID: "infra-" + b.ID, Source: u.Hostname(), Network: model.Network{Gateway: b.Pool.Gateway, DNS: b.Pool.DNS, HostIP: b.Pool.HostIP}})
		}
	}
	u, _ := url.Parse(s.cfg.BaseURL)
	rows = append(rows, model.Machine{MachineID: "controller", Source: u.Hostname()})
	return rows, seats
}
func (s *Server) stage(r *http.Request, v selection) (any, error) {
	b, err := s.draft(v)
	if err != nil {
		return nil, err
	}
	img, err := s.checkResource(b)
	if err != nil {
		return nil, err
	}
	n := len(v.Targets)
	for _, m := range s.db.stations {
		if m.BatchID == b.ID {
			n++
		}
	}
	if n > maxTargets {
		return nil, errors.New("每个批次最多允许 1000 台设备")
	}
	chosen := make(map[string]bool, len(v.Targets))
	disks := make(map[string]model.Disk, len(v.Targets))
	for _, t := range v.Targets {
		m, err := s.selected(t)
		if err != nil {
			return nil, err
		}
		if m.State != "pending" || m.BootHash == "" {
			return nil, fmt.Errorf("%s 还未登记或已加入其他批次", m.MachineID)
		}
		if err := checkTarget(m, t.Disk, img); err != nil {
			return nil, err
		}
		chosen[m.MachineID] = true
		disks[m.MachineID] = t.Disk
	}
	fleet, seats := s.fleet(chosen)
	prepared, err := allocator.Plan(b.BatchSpec, fleet, v.Targets)
	if err != nil {
		return nil, err
	}
	var c change
	for i := range prepared {
		row := &prepared[i]
		if owner := seats[seatKey{b.Scope, row.Seat}]; owner != "" {
			return nil, fmt.Errorf("座位 %s 已分配给 %s", row.Seat, owner)
		}
		m := s.db.stations[row.MachineID]
		m.Previous = &assignment{Scope: m.LeaseScope, Hostname: m.Hostname, Network: m.Network, Seat: m.Seat}
		row.State = "staged"
		row.BatchID = b.ID
		row.Disk = disks[row.MachineID]
		row.Revision++
		m.Machine = *row
		m.LeaseScope = b.Scope
		c.Stations = append(c.Stations, m)
	}
	if err = s.capacity(c.Stations, b); err != nil {
		return nil, err
	}
	if r.URL.Path == "/v1/admin/stage" {
		c.Log = []model.Activity{s.event("stage", fmt.Sprintf("加入 %d 台设备", len(prepared)), b.ID)}
		if err = s.commit(c); err != nil {
			return nil, err
		}
	}
	return map[string]any{"machines": prepared}, nil
}

func (s *Server) capacity(changes []station, b model.Batch) error {
	lookup := make(map[string]station, len(changes))
	for _, m := range changes {
		lookup[m.MachineID] = m
	}
	fleet, _ := s.fleet(nil)
	for i, m := range fleet {
		if updated, ok := lookup[m.MachineID]; ok {
			fleet[i] = updated.Machine
		}
		if fleet[i].State == "failed" && (!fleet[i].Report.Retryable || fleet[i].RetryUntil <= s.now()) {
			fleet[i].State = "cancelled"
		}
	}
	batches := make([]model.Batch, 0, len(s.db.batches))
	for _, batch := range s.db.batches {
		if batch.ExpiresAt != 0 && batch.ExpiresAt <= s.now() {
			batch.State = "expired"
		}
		batches = append(batches, batch)
	}
	return allocator.CheckSeatCapacity(b.BatchSpec, fleet, batches, 0)
}

func (m *station) undo() {
	if old := m.Previous; old != nil {
		m.LeaseScope = old.Scope
		m.Network, m.Hostname, m.Seat = old.Network, old.Hostname, old.Seat
	}
	m.Previous = nil
	m.BatchID = ""
	m.State = "pending"
	m.Disk = model.Disk{}
	m.Revision++
	m.clearEnrollment()
}
func (s *Server) unstage(_ *http.Request, v selection) (any, error) {
	b, err := s.draft(v)
	if err != nil {
		return nil, err
	}
	var c change
	seen := map[string]bool{}
	for _, t := range v.Targets {
		m, err := s.selected(t)
		if err != nil {
			return nil, err
		}
		if m.BatchID != b.ID || m.State != "staged" || seen[m.MachineID] {
			return nil, errors.New("移出列表中有重复或非本批次设备")
		}
		seen[m.MachineID] = true
		m.undo()
		c.Stations = append(c.Stations, m)
	}
	// If this draft swapped two assignments, undoing only one would
	// restore its old address/seat on top of a still staged computer.
	for _, other := range s.db.stations {
		if other.BatchID != b.ID || seen[other.MachineID] {
			continue
		}
		for _, old := range c.Stations {
			if old.Seat != "" && old.Seat == other.Seat && old.LeaseScope == other.LeaseScope ||
				old.Network.Address != "" && plainIP(old.Network.Address) == plainIP(other.Network.Address) ||
				old.Hostname != "" && strings.EqualFold(old.Hostname, other.Hostname) {
				return nil, fmt.Errorf("%s 和 %s 的原有配置相互占用，请一起移出", other.MachineID, old.MachineID)
			}
		}
	}
	c.Log = []model.Activity{s.event("unstage", fmt.Sprintf("移出 %d 台设备", len(c.Stations)), b.ID)}
	return nil, s.commit(c)
}
