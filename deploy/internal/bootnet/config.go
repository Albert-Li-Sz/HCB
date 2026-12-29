// Package bootnet prepares an offline dnsmasq/iPXE directory for an isolated
// installation VLAN. It never binds a socket, changes a lease, or runs a daemon.
package bootnet

import (
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"path"
	"regexp"
	"strconv"
	"strings"
)

// Config describes one physical boot link, independent of any static addresses
// assigned by Deploy after installation. Loader paths are local input files.
type Config struct {
	Mode               string // isolated or proxy
	Interface          string // exact Linux interface name
	Server             string // IPv4 address/prefix of this dnsmasq/TFTP server
	Deploy             string // HTTP(S) origin on the trusted deployment network
	Pool               string // isolated only, inclusive start-end
	Router             string // isolated only, optional
	DNS                string // isolated only, optional IPv4
	Reserved           string // comma-separated final address ranges to check for overlaps
	InstallDir         string // absolute path on the Linux server
	BIOS, UEFI         string
	BIOSHash, UEFIHash string // optional independently obtained SHA-256 values
}

type link struct {
	mask, ip, bootURL string
	leases            int
}

var (
	ifname    = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,14}$`)
	origin    = regexp.MustCompile(`^https?://([0-9.]+)(?::([1-9][0-9]{0,4}))?/?$`)
	directory = regexp.MustCompile(`^(/[A-Za-z0-9_.-]+)+$`)
)

func number(addr netip.Addr) uint32 {
	octets := addr.As4()
	return binary.BigEndian.Uint32(octets[:])
}

func private(s string) (netip.Addr, error) {
	ip, err := netip.ParseAddr(s)
	if err != nil || !ip.Is4() || !ip.IsPrivate() {
		return netip.Addr{}, fmt.Errorf("需要私网 IPv4 地址，收到 %q", s)
	}
	return ip, nil
}

type span struct{ first, last uint32 }

func ipRange(s string) (span, error) {
	from, to, _ := strings.Cut(s, "-")
	a, errA := private(from)
	b, errB := private(to)
	if errA != nil || errB != nil || a.Compare(b) > 0 {
		return span{}, fmt.Errorf("无效地址范围 %q，请按起始 IP-结束 IP 填写", s)
	}
	return span{number(a), number(b)}, nil
}

func (r span) contains(ip netip.Addr) bool {
	n := number(ip)
	return r.first <= n && n <= r.last
}

func (c Config) validate() (link, error) {
	var l link
	if c.Mode != "proxy" && c.Mode != "isolated" {
		return l, errors.New("明确选择 --mode proxy 或 --mode isolated")
	}
	if c.Interface == "lo" || !ifname.MatchString(c.Interface) {
		return l, errors.New("--interface 需要指定单个装机网卡名称")
	}
	if !directory.MatchString(c.InstallDir) || path.Clean(c.InstallDir) != c.InstallDir || len(c.InstallDir) > 512 {
		return l, errors.New("--install-dir 需要 Linux 绝对路径，只可使用英文、数字、下划线、点、短横线和斜线")
	}
	if c.BIOS == "" && c.UEFI == "" {
		return l, errors.New("至少提供一个本地 iPXE 启动文件 --bios 或 --uefi")
	}
	if c.BIOS == "" && c.BIOSHash != "" || c.UEFI == "" && c.UEFIHash != "" {
		return l, errors.New("指定 SHA-256 时请同时提供对应的启动文件")
	}
	prefix, err := netip.ParsePrefix(c.Server)
	if err != nil || !prefix.Addr().Is4() || prefix.Bits() > 30 || !prefix.Masked().Addr().IsPrivate() {
		return l, errors.New("--server 需要私网 IPv4 主机地址及子网前缀，例如 10.20.0.2/21")
	}
	mask := net.CIDRMask(prefix.Bits(), 32)
	first := number(prefix.Masked().Addr())
	last := first | ^binary.BigEndian.Uint32(mask)
	var end [4]byte
	binary.BigEndian.PutUint32(end[:], last)
	if !netip.AddrFrom4(end).IsPrivate() || number(prefix.Addr()) == first || number(prefix.Addr()) == last {
		return l, errors.New("--server 需要私网内可分配的主机地址，请核对子网边界")
	}
	l.ip, l.mask = prefix.Addr().String(), net.IP(mask).String()
	parts := origin.FindStringSubmatch(c.Deploy)
	if parts == nil {
		return l, errors.New("--deploy 仅接受私网 HTTP(S) 源地址，例如 http://10.20.0.2:8090")
	}
	if parts[2] != "" {
		if _, err := strconv.ParseUint(parts[2], 10, 16); err != nil {
			return l, errors.New("--deploy 的端口应在 1 到 65535 之间")
		}
	}
	l.bootURL = strings.TrimSuffix(c.Deploy, "/") + "/pxe/boot.ipxe"
	var pool span
	if c.Mode == "proxy" {
		if c.Pool != "" || c.Router != "" || c.DNS != "" || c.Reserved != "" {
			return l, errors.New("ProxyDHCP 不分配 IP、网关或 DNS，请在原 DHCP 服务上检查地址池和保留地址")
		}
	} else {
		pool, err = ipRange(c.Pool)
		if err != nil {
			return l, fmt.Errorf("--pool %w", err)
		}
		if pool.first <= first || pool.last >= last || pool.last-pool.first >= 65535 {
			return l, errors.New("--pool 必须位于本地子网可用主机范围内，最多 65535 个地址")
		}
		l.leases = int(pool.last - pool.first + 1)
		if pool.contains(prefix.Addr()) {
			return l, errors.New("--pool 不能包含 DHCP 服务器地址")
		}
		if c.Reserved != "" {
			for _, entry := range strings.Split(c.Reserved, ",") {
				r, err := ipRange(entry)
				if err != nil {
					return l, fmt.Errorf("--reserved %w", err)
				}
				if r.first <= pool.last && r.last >= pool.first {
					return l, fmt.Errorf("临时地址池与保留范围 %s 重叠", entry)
				}
			}
		}
	}
	for _, item := range []struct{ flag, value string }{
		{"--deploy", parts[1]}, {"--router", c.Router}, {"--dns", c.DNS},
	} {
		if item.value == "" {
			continue
		}
		ip, err := private(item.value)
		if err != nil {
			return l, fmt.Errorf("%s %w", item.flag, err)
		}
		if number(ip) == first || number(ip) == last {
			return l, fmt.Errorf("%s 不能使用网络或广播地址", item.flag)
		}
		if !prefix.Contains(ip) && (item.flag == "--router" || c.Mode == "isolated" && c.Router == "") {
			return l, fmt.Errorf("%s 不在装机子网内，请核对网关", item.flag)
		}
		if c.Mode == "isolated" && pool.contains(ip) {
			return l, fmt.Errorf("--pool 不能包含 %s 地址", item.flag)
		}
	}
	return l, nil
}

// render keeps the TFTP tree separate from the control API and the disk images.
// The second DHCP exchange goes to the HTTP script, never back to an iPXE loader.
func (c Config) render(l link) string {
	var b strings.Builder
	line := func(format string, args ...any) {
		fmt.Fprintf(&b, format+"\n", args...)
	}
	line("# HCB Deploy · %s · %s", c.Mode, c.Server)
	line("port=0")
	line("interface=%s", c.Interface)
	line("except-interface=lo")
	line("bind-interfaces")
	line("dhcp-no-override")
	line("enable-tftp=%s", c.Interface)
	line("tftp-root=%s/tftp", c.InstallDir)
	line("tftp-max=256")
	line("tftp-port-range=61000,62023")
	line("dhcp-userclass=set:ipxe,iPXE")
	line("dhcp-match=set:ipxe,175")
	if c.Mode == "proxy" {
		line("dhcp-range=%s,proxy,%s", l.ip, l.mask)
	} else {
		from, to, _ := strings.Cut(c.Pool, "-")
		line("dhcp-range=%s,%s,%s,2h", from, to, l.mask)
		line("dhcp-lease-max=%d", l.leases)
		line("dhcp-leasefile=/var/lib/misc/hcb-%s.leases", c.Interface)
		line("dhcp-ignore-clid")
		// Suppress dnsmasq's default choice of itself for each omitted option.
		for _, opt := range []struct{ name, address string }{{"router", c.Router}, {"dns-server", c.DNS}} {
			if opt.address == "" {
				line("dhcp-option=option:%s", opt.name)
			} else {
				line("dhcp-option=option:%s,%s", opt.name, opt.address)
			}
		}
	}
	// Both architecture 7 and 9 are used by x86-64 UEFI implementations.
	var unsupported []string
	for _, a := range []struct {
		id        int
		src, name string
	}{
		{0, c.BIOS, "undionly.kpxe"}, {7, c.UEFI, "ipxe.efi"}, {9, c.UEFI, "ipxe.efi"},
	} {
		if a.src == "" {
			continue
		}
		line("dhcp-match=set:arch%d,option:client-arch,%d", a.id, a.id)
		if c.Mode == "proxy" {
			unsupported = append(unsupported, fmt.Sprintf("tag:!arch%d", a.id))
			line("pxe-service=tag:!ipxe,%d,HCB Deploy,%s,%s", a.id, a.name, l.ip)
		}
		line("dhcp-boot=tag:!ipxe,tag:arch%d,%s,,%s", a.id, a.name, l.ip)
		line("dhcp-boot=tag:ipxe,tag:arch%d,%s,,%s", a.id, l.bootURL, l.ip)
	}
	if c.Mode == "proxy" {
		// Leave other firmware alone. Isolated mode must still lease an
		// address to the installer OS after firmware transfers control.
		line("dhcp-ignore=%s", strings.Join(unsupported, ","))
	}
	return b.String()
}
