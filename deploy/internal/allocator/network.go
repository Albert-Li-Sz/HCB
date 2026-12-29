// Package allocator produces deterministic deployment plans without mutating
// the inventory. Persist the result under the same lock as the inventory read.
package allocator

import (
	"encoding/binary"
	"fmt"
	"net/netip"
	"net/url"
	"regexp"
	"slices"

	"hcb/deploy/internal/model"
)

const (
	maxSpan       = 1 << 16
	maxHostPrefix = 57 // plus "-" and up to five digits
)

var (
	areaCode  = regexp.MustCompile(`^[A-Z0-9]{1,64}$`)
	hostLabel = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)
)

type pool struct {
	model.Pool
	start, end uint32
	reserved   map[uint32]string // address -> owner or reason, only within the interval
}

func ipv4(addr netip.Addr) uint32 {
	v := addr.As4()
	return binary.BigEndian.Uint32(v[:])
}

func address(ip uint32) netip.Addr {
	var v [4]byte
	binary.BigEndian.PutUint32(v[:], ip)
	return netip.AddrFrom4(v)
}

func parseHost(field, value string) (uint32, error) {
	addr, err := netip.ParseAddr(value)
	if err != nil || !addr.Is4() || !addr.IsGlobalUnicast() || addr.As4()[0] == 0 || addr.As4()[0] >= 240 {
		return 0, fmt.Errorf("%s %q 不是有效的 IPv4 单播地址", field, value)
	}
	return ipv4(addr), nil
}

func privateHost(field, value string) (uint32, error) {
	ip, err := parseHost(field, value)
	if err != nil {
		return 0, err
	}
	if !address(ip).IsPrivate() {
		return 0, fmt.Errorf("%s %s 必须是内网 IPv4 地址", field, value)
	}
	return ip, nil
}

// ValidateHostname accepts one DNS label. The provisioning client rechecks
// this independently before writing a hostname to the installed system.
func ValidateHostname(hostname string) error {
	if !hostLabel.MatchString(hostname) {
		return fmt.Errorf("主机名 %q 须为 1 至 63 位英文字母或数字，中间可含连字符", hostname)
	}
	return nil
}

// ValidateNetwork checks resolved network settings received by a workstation
// with exactly the same restrictions as a one-address deployment pool.
func ValidateNetwork(n model.Network) error {
	p := model.Pool{Mode: n.Mode, Gateway: n.Gateway, DNS: n.DNS, HostIP: n.HostIP}
	switch n.Mode {
	case "static":
		prefix, err := netip.ParsePrefix(n.Address)
		if err != nil || !prefix.Addr().Is4() {
			return fmt.Errorf("静态地址 %q 须为 IPv4/前缀长度", n.Address)
		}
		p.Mode, p.Start, p.End, p.Prefix = "sequential", prefix.Addr().String(), prefix.Addr().String(), prefix.Bits()
	case "dhcp", "keep":
		if n.Address != "" {
			return fmt.Errorf("网络模式 %s 不能指定静态地址 %q", n.Mode, n.Address)
		}
	default:
		return fmt.Errorf("不支持的网络模式 %q", n.Mode)
	}
	return Validate(model.BatchSpec{Area: "A", Pool: p})
}

// Validate checks the area and network configuration only. Batch scope,
// enrollment, images and authorization are checked by the deployment service.
func Validate(spec model.BatchSpec) error {
	_, err := prepare(spec)
	return err
}

func prepare(spec model.BatchSpec) (*pool, error) {
	if !areaCode.MatchString(spec.Area) {
		return nil, fmt.Errorf("区域编号 %q 须为 1 至 64 位大写英文字母或数字", spec.Area)
	}
	p := &pool{Pool: spec.Pool}
	if p.HostPrefix == "" {
		p.HostPrefix = "HCB-" + spec.Area[:min(len(spec.Area), maxHostPrefix-4)]
	}
	if len(p.HostPrefix) > maxHostPrefix || ValidateHostname(p.HostPrefix) != nil {
		return nil, fmt.Errorf("主机名前缀 %q 须为 1 至 %d 位英文字母或数字，中间可含连字符", p.HostPrefix, maxHostPrefix)
	}
	var host uint32
	var err error
	if p.HostIP != "" {
		if host, err = parseHost("HCB 地址", p.HostIP); err != nil {
			return nil, err
		}
	}
	switch p.Mode {
	case "dhcp", "keep":
		if p.Start != "" || p.End != "" || p.Prefix != 0 || p.Gateway != "" || len(p.DNS) != 0 || len(p.Exclude) != 0 {
			return nil, fmt.Errorf("网络模式 %s 不能指定静态地址池、网关、DNS 或排除地址", p.Mode)
		}
		return p, nil
	case "sequential", "seat", "seat-dynamic", "imported":
	default:
		return nil, fmt.Errorf("不支持的地址分配模式 %q", p.Mode)
	}
	if p.Prefix < 1 || p.Prefix > 30 {
		return nil, fmt.Errorf("IPv4 前缀长度 %d 须在 1 到 30 之间", p.Prefix)
	}
	if p.start, err = privateHost("起始地址", p.Start); err != nil {
		return nil, err
	}
	if p.end, err = privateHost("结束地址", p.End); err != nil {
		return nil, err
	}
	if p.end < p.start || p.end-p.start >= maxSpan {
		return nil, fmt.Errorf("地址池 %s 至 %s 必须递增且最多包含 %d 个地址", p.Start, p.End, maxSpan)
	}
	// Apply the actual prefix, including octet-crossing subnets such as /23.
	mask := ^uint32(0) << (32 - p.Prefix)
	base := p.start & mask
	broadcast := base | ^mask
	if p.end&mask != base || p.start == base || p.end == broadcast {
		return nil, fmt.Errorf("地址池 %s 至 %s 须位于同一个 /%d 子网内，且不能包含网络或广播地址", p.Start, p.End, p.Prefix)
	}
	p.reserved = make(map[uint32]string)
	if p.Gateway != "" {
		gw, err := privateHost("网关", p.Gateway)
		if err != nil {
			return nil, err
		}
		if gw <= base || gw >= broadcast {
			return nil, fmt.Errorf("网关 %s 不在 %s/%d 的可用主机范围内", p.Gateway, p.Start, p.Prefix)
		}
		p.reserve(gw, "网关")
	}
	if p.HostIP != "" {
		if host == base || host == broadcast {
			return nil, fmt.Errorf("HCB 地址 %s 是子网的网络或广播地址", p.HostIP)
		}
		p.reserve(host, "HCB 地址")
	}
	if len(p.DNS) > 3 {
		return nil, fmt.Errorf("DNS 地址最多填写 3 个")
	}
	for i, value := range p.DNS {
		ip, err := parseHost("DNS", value)
		if err != nil {
			return nil, err
		}
		if ip == base || ip == broadcast || slices.Contains(p.DNS[:i], value) {
			return nil, fmt.Errorf("DNS 地址 %s 重复或是子网的网络或广播地址", value)
		}
		p.reserve(ip, "DNS")
	}
	if server, err := url.Parse(spec.Server); err == nil {
		if addr, err := netip.ParseAddr(server.Hostname()); err == nil && addr.Is4() {
			p.reserve(ipv4(addr), "Hydro 服务器")
		}
	}
	if len(p.Exclude) > maxSpan {
		return nil, fmt.Errorf("排除地址最多填写 %d 个", maxSpan)
	}
	excluded := make(map[uint32]bool, len(p.Exclude))
	for _, value := range p.Exclude {
		ip, err := parseHost("排除地址", value)
		if err != nil {
			return nil, err
		}
		if !p.contains(ip) || excluded[ip] {
			return nil, fmt.Errorf("排除地址 %s 重复或不在地址池 %s 至 %s 内", value, p.Start, p.End)
		}
		excluded[ip] = true
		p.reserve(ip, "排除地址")
	}
	if uint32(len(p.reserved)) == p.end-p.start+1 {
		return nil, fmt.Errorf("地址池 %s 至 %s 没有可分配的地址", p.Start, p.End)
	}
	return p, nil
}

func (p *pool) contains(ip uint32) bool {
	return p.start != 0 && ip >= p.start && ip <= p.end
}

func (p *pool) reserve(ip uint32, reason string) {
	if p.contains(ip) && p.reserved[ip] == "" {
		p.reserved[ip] = reason
	}
}

func (p *pool) static(ip uint32, dns []string) model.Network {
	return model.Network{
		Mode: "static", Address: netip.PrefixFrom(address(ip), p.Prefix).String(),
		Gateway: p.Gateway, DNS: dns, HostIP: p.HostIP,
	}
}
