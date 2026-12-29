package allocator

import (
	"cmp"
	"fmt"
	"net/netip"
	"slices"
	"strconv"
	"strings"

	"hcb/deploy/internal/model"
)

const maxHostNumber = 99999

func hostname(prefix string, number int) string {
	var buf [63]byte
	name := append(buf[:0], prefix...)
	name = append(name, '-')
	if number < 100 {
		name = append(name, '0')
	}
	if number < 10 {
		name = append(name, '0')
	}
	return string(strconv.AppendInt(name, int64(number), 10))
}

// Only names that this prefix could generate can collide. Index their
// numeric suffixes so a later wave skips thousands of assigned hosts
// without constructing and normalizing each candidate again.
func hostNumber(prefix, name string) int {
	n := len(prefix)
	if len(name) < n+4 || len(name) > n+6 || name[n] != '-' || !strings.EqualFold(name[:n], prefix) {
		return 0
	}
	suffix := name[n+1:]
	if len(suffix) > 3 && suffix[0] == '0' {
		return 0
	}
	number := 0
	for i := range len(suffix) {
		if suffix[i] < '0' || suffix[i] > '9' {
			return 0
		}
		number = 10*number + int(suffix[i]-'0')
	}
	return number
}

// Inventory records store static addresses with a prefix and transient
// addresses as plain IPs. A boot source may include a TCP port.
func inventoryIP(value string) uint32 {
	if value == "" {
		return 0
	}
	host, _, _ := strings.Cut(value, "/")
	a, err := netip.ParseAddr(host)
	if err != nil {
		if ap, err := netip.ParseAddrPort(host); err == nil {
			a = ap.Addr()
		}
	}
	if a = a.Unmap(); !a.Is4() {
		return 0
	}
	return ipv4(a)
}

func bootLease(m *model.Machine) uint32 {
	// An active PXE lease can still be in use while another workstation
	// finishes installing, including when both are selected together.
	switch m.State {
	case "done", "failed", "cancelled":
		return 0
	default:
		return inventoryIP(m.Source)
	}
}

// Infrastructure remains in use even when the current batch specifies a
// different gateway or server. Exclusions, in contrast, are pool-specific.
func inventoryAddresses(m *model.Machine, visit func(uint32)) {
	visit(bootLease(m))
	visit(inventoryIP(m.Network.Address))
	visit(inventoryIP(m.RequestedIP))
	visit(inventoryIP(m.Report.IP))
	visit(inventoryIP(m.Network.Gateway))
	visit(inventoryIP(m.Network.HostIP))
	for _, server := range m.Network.DNS {
		visit(inventoryIP(server))
	}
}

// CheckAvailable checks a late seat assignment against the same live
// reservations as Plan. Only skip the device that is changing its own IP.
// The caller holds the inventory lock through this check and the reservation.
func CheckAvailable(machines []model.Machine, exceptID, address string) error {
	if strings.Contains(address, "/") {
		prefix, err := netip.ParsePrefix(address)
		if err != nil || !prefix.Addr().Is4() {
			return fmt.Errorf("目标地址 %q 不是有效的 IPv4/前缀长度", address)
		}
		address = prefix.Addr().String()
	}
	target, err := privateHost("目标地址", address)
	if err != nil {
		return err
	}
	for i := range machines {
		m := &machines[i]
		if exceptID != "" && m.MachineID == exceptID {
			continue
		}
		occupied := false
		inventoryAddresses(m, func(ip uint32) {
			if ip == target {
				occupied = true
			}
		})
		if occupied {
			return fmt.Errorf("地址 %s 已被 %s 使用或保留", address, m.MachineID)
		}
	}
	return nil
}

type target struct {
	machine   *model.Machine
	choice    *model.Selection
	reuseIP   uint32
	reuseName bool
}

// A full registration wave normally has consecutive order numbers. Place
// those rows directly in a single pass. Sparse selections and order ties
// fall back to comparison sorting without allocating a sparse index.
func orderWave(rows []target, first, last int64) bool {
	if last-first != int64(len(rows)-1) {
		return false
	}
	for i := range rows {
		for {
			j := int(rows[i].machine.Order - first)
			if j == i {
				break
			}
			if rows[j].machine.Order == rows[i].machine.Order {
				return false // duplicate order, use machine ID as tie-breaker
			}
			rows[i], rows[j] = rows[j], rows[i]
		}
	}
	return true
}

// indexFleet matches the reviewed selection in boot order. Each inventory
// ID is consumed once. A nil entry means it was seen already.
func (p *pool) indexFleet(machines []model.Machine, selected []model.Selection, names map[int]bool) ([]target, error) {
	choices := make(map[string]*model.Selection, len(machines))
	for i := range selected {
		id := selected[i].MachineID
		if id == "" || choices[id] != nil {
			return nil, fmt.Errorf("所选设备编号 %q 为空或重复", id)
		}
		choices[id] = &selected[i]
	}
	ordered := make([]target, 0, len(selected))
	var first, last int64
	for i := range machines {
		m := &machines[i]
		id := m.MachineID
		choice, exists := choices[id]
		if id == "" || (exists && choice == nil) {
			return nil, fmt.Errorf("设备清单中的编号 %q 为空或重复", id)
		}
		choices[id] = nil
		if choice == nil {
			if p.start != 0 {
				inventoryAddresses(m, func(ip uint32) { p.reserve(ip, id) })
			}
			if n := hostNumber(p.HostPrefix, m.Hostname); n > 0 {
				names[n] = true
			}
			continue
		}
		if p.start != 0 {
			p.reserve(bootLease(m), id)
		}
		if choice.Revision != m.Revision {
			return nil, fmt.Errorf("设备 %s 的清单已更新，请刷新后重新选择", id)
		}
		if len(ordered) == 0 {
			first, last = m.Order, m.Order
		}
		first, last = min(first, m.Order), max(last, m.Order)
		ordered = append(ordered, target{machine: m, choice: choice})
	}
	if len(ordered) != len(selected) {
		for i := range selected {
			if choices[selected[i].MachineID] != nil {
				return nil, fmt.Errorf("设备 %q 不在清单中", selected[i].MachineID)
			}
		}
	}
	if orderWave(ordered, first, last) {
		return ordered, nil
	}
	slices.SortFunc(ordered, func(a, b target) int {
		if d := cmp.Compare(a.machine.Order, b.machine.Order); d != 0 {
			return d
		}
		return cmp.Compare(a.machine.MachineID, b.machine.MachineID)
	})
	return ordered, nil
}

// Plan resolves the reviewed subset in first-registration order, independent
// of request order and transfer completion. The service owns state, disk and
// site-scoped seat checks. Pass the complete fleet to protect existing leases.
// No input data is changed, including on partial failure.
func Plan(spec model.BatchSpec, machines []model.Machine, selected []model.Selection) ([]model.Machine, error) {
	p, err := prepare(spec)
	if err != nil {
		return nil, err
	}
	if len(selected) == 0 {
		return nil, fmt.Errorf("请至少选择一台设备")
	}
	names := make(map[int]bool)
	ordered, err := p.indexFleet(machines, selected, names)
	if err != nil {
		return nil, err
	}

	// Pre-reserve compatible reinstalls before allocating anything new.
	// Imported and seat mappings are resolved from the current choices, so
	// swapping two selected machines does not collide with stale assignments.
	diskCount := 0
	for i := range ordered {
		m := ordered[i].machine
		diskCount += len(m.Disks)
		if n := hostNumber(p.HostPrefix, m.Hostname); n > 0 && !names[n] {
			ordered[i].reuseName = true
			names[n] = true
		}
		if p.Mode == "sequential" {
			ip := inventoryIP(m.Network.Address)
			if p.contains(ip) && p.reserved[ip] == "" {
				ordered[i].reuseIP = ip
				p.reserve(ip, m.MachineID)
			}
		}
	}

	nextHost, nextIP := 1, p.start
	seats := make(map[string]string)
	out := make([]model.Machine, len(ordered))
	// Each output gets disjoint, capacity-limited disk and DNS slices so a caller
	// can edit or append entries without touching a neighbouring machine.
	disks := make([]model.Disk, diskCount)
	var dns []string
	if p.Mode != "seat-dynamic" && len(p.DNS) > 0 {
		dns = slices.Repeat(p.DNS, len(ordered))
	}
	for i, item := range ordered {
		m, dst, choice := item.machine, &out[i], item.choice
		id := m.MachineID
		*dst = *m
		if m.Disks != nil {
			n := copy(disks, m.Disks)
			dst.Disks, disks = disks[:n:n], disks[n:]
		}
		dst.Report.Checks = slices.Clone(m.Report.Checks)
		dst.Seat = ""
		if !item.reuseName {
			for names[nextHost] {
				nextHost++
			}
			if nextHost > maxHostNumber {
				return nil, fmt.Errorf("设备 %s 无可用主机名，请修改前缀 %s", id, p.HostPrefix)
			}
			dst.Hostname = hostname(p.HostPrefix, nextHost)
			nextHost++
		}
		if p.Mode != "imported" && choice.IP != "" {
			return nil, fmt.Errorf("设备 %s 仅在导入模式下可以指定地址 %q", id, choice.IP)
		}
		label := choice.Seat
		if p.Mode == "seat-dynamic" && label != "" {
			return nil, fmt.Errorf("设备 %s 须在安装后绑定座位，不能预设 %q", id, label)
		}
		if p.Mode == "seat" && label == "" {
			label = m.Seat
		}
		var number uint64
		if label != "" || p.Mode == "seat" {
			dst.Seat, number, err = parseSeat(spec.Area, label)
			if err != nil {
				return nil, fmt.Errorf("设备 %s 的%w", id, err)
			}
			if other := seats[dst.Seat]; other != "" {
				return nil, fmt.Errorf("设备 %s 与 %s 重复选择座位 %s", id, other, dst.Seat)
			}
			seats[dst.Seat] = id
		}

		ip := item.reuseIP
		switch p.Mode {
		case "keep", "dhcp", "seat-dynamic":
			mode := p.Mode
			if mode == "seat-dynamic" {
				mode = "dhcp"
			}
			dst.Network = model.Network{Mode: mode, HostIP: p.HostIP}
			continue
		case "sequential":
			if ip != 0 {
				break
			}
			for nextIP <= p.end && p.reserved[nextIP] != "" {
				nextIP++
			}
			if nextIP > p.end {
				return nil, fmt.Errorf("地址池 %s 至 %s 已用尽，无法为设备 %s 分配地址", p.Start, p.End, id)
			}
			ip = nextIP
			nextIP++
		case "seat":
			ip, err = p.seatAddress(dst.Seat, number)
			if err != nil {
				return nil, fmt.Errorf("设备 %s 的%w", id, err)
			}
		case "imported":
			ip, err = parseHost("导入地址", choice.IP)
			if err != nil {
				return nil, fmt.Errorf("设备 %s 的%w", id, err)
			}
			if !p.contains(ip) {
				return nil, fmt.Errorf("设备 %s 的导入地址 %s 不在地址池 %s 至 %s 内", id, choice.IP, p.Start, p.End)
			}
			if why := p.reserved[ip]; why != "" {
				return nil, fmt.Errorf("设备 %s 的导入地址 %s 已被保留（%s）", id, choice.IP, why)
			}
			// Only imported addresses can repeat. Sequential addresses
			// advance monotonically and seat keys were already checked.
			p.reserve(ip, id)
		}
		n := len(p.DNS)
		dst.Network = p.static(ip, dns[:n:n])
		dns = dns[n:]
	}
	return out, nil
}
