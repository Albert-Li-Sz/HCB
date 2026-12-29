package allocator

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"hcb/deploy/internal/model"
)

// Match lib/lab-seating.ts: only alphabetic areas may omit the separator.
// Thus A11 is desk 11 in A, never desk 1 in A1.
var (
	longSeat  = regexp.MustCompile(`^([A-Za-z0-9]{1,64})-(0[1-9]|[1-9][0-9]{1,15})$`)
	shortSeat = regexp.MustCompile(`^([A-Za-z]{1,64})([1-9][0-9]{0,15})$`)
)

func parseSeat(area, label string) (string, uint64, error) {
	value := strings.TrimSpace(label)
	parts := longSeat.FindStringSubmatch(value)
	if parts == nil {
		parts = shortSeat.FindStringSubmatch(value)
	}
	if parts == nil {
		return "", 0, fmt.Errorf("座位号 %q 无效，请填写完整座位号，例如 %s-01", label, area)
	}
	if strings.ToUpper(parts[1]) != area {
		return "", 0, fmt.Errorf("座位 %q 不在区域 %s", label, area)
	}
	n, err := strconv.ParseUint(parts[2], 10, 64)
	if err != nil || n > 1<<53-1 { // Number.MAX_SAFE_INTEGER in Hydro
		return "", 0, fmt.Errorf("座位号 %q 超出可用范围", label)
	}
	number := parts[2]
	if len(number) == 1 {
		number = "0" + number
	}
	return area + "-" + number, n, nil
}

// A gap stays a gap. An excluded address must never silently shift every
// subsequent desk to a different IP.
func (p *pool) seatAddress(canonical string, n uint64) (uint32, error) {
	if n > uint64(p.end-p.start+1) {
		return 0, fmt.Errorf("座位 %s 超出地址池 %s 至 %s 的范围", canonical, p.Start, p.End)
	}
	ip := p.start + uint32(n-1)
	if why := p.reserved[ip]; why != "" {
		return 0, fmt.Errorf("座位 %s 对应的地址 %s 已被保留（%s）", canonical, address(ip), why)
	}
	return ip, nil
}

// ForSeat resolves the network after a seat is bound. The caller must check
// live reservations and persist the result atomically with the seat binding.
func ForSeat(spec model.BatchSpec, seat string) (model.Network, string, error) {
	if spec.Pool.Mode != "seat-dynamic" && spec.Pool.Mode != "seat" {
		return model.Network{}, "", fmt.Errorf("模式 %q 不支持按座位分配地址", spec.Pool.Mode)
	}
	p, err := prepare(spec)
	if err != nil {
		return model.Network{}, "", err
	}
	canonical, n, err := parseSeat(spec.Area, seat)
	if err != nil {
		return model.Network{}, "", err
	}
	ip, err := p.seatAddress(canonical, n)
	if err != nil {
		return model.Network{}, "", err
	}
	return p.static(ip, slices.Clone(p.DNS)), canonical, nil
}
