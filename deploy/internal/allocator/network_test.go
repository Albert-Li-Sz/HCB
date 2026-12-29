package allocator_test

import (
	"strings"
	"testing"

	"hcb/deploy/internal/allocator"
	"hcb/deploy/internal/model"
)

func batch(mode string) model.BatchSpec {
	p := model.Pool{Mode: mode, HostIP: "10.20.1.3"}
	if mode != "dhcp" && mode != "keep" {
		p.Start, p.End, p.Prefix = "10.20.1.101", "10.20.1.200", 24
		p.Gateway, p.DNS = "10.20.1.1", []string{"10.20.1.1", "1.1.1.1"}
	}
	return model.BatchSpec{Area: "A", Pool: p}
}

func TestInvalidPool(t *testing.T) {
	cases := map[string]func(*model.Pool){
		"unknown mode":         func(p *model.Pool) { p.Mode = "static" },
		"start missing":        func(p *model.Pool) { p.Start = "" },
		"end missing":          func(p *model.Pool) { p.End = "" },
		"public range":         func(p *model.Pool) { p.Start, p.End = "8.8.8.1", "8.8.8.8" },
		"loopback":             func(p *model.Pool) { p.Start = "127.0.0.1" },
		"link local":           func(p *model.Pool) { p.Start = "169.254.1.1" },
		"mapped":               func(p *model.Pool) { p.Start = "::ffff:10.20.1.101" },
		"CIDR":                 func(p *model.Pool) { p.Start = "10.20.1.101/24" },
		"reversed":             func(p *model.Pool) { p.Start = "10.20.1.201" },
		"wrong subnet":         func(p *model.Pool) { p.End = "10.20.2.1" },
		"network":              func(p *model.Pool) { p.Start = "10.20.1.0" },
		"broadcast":            func(p *model.Pool) { p.End = "10.20.1.255" },
		"oversized":            func(p *model.Pool) { p.Prefix, p.End = 15, "10.21.1.101" },
		"no prefix":            func(p *model.Pool) { p.Prefix = 0 },
		"point to point":       func(p *model.Pool) { p.Prefix = 31 },
		"host route":           func(p *model.Pool) { p.Prefix = 32 },
		"gateway broadcast":    func(p *model.Pool) { p.Gateway = "10.20.1.255" },
		"gateway off subnet":   func(p *model.Pool) { p.Gateway = "10.20.2.1" },
		"gateway malformed":    func(p *model.Pool) { p.Gateway = "10.20.1.01" },
		"gateway consumes all": func(p *model.Pool) { p.End, p.Gateway = p.Start, p.Start },
		"DNS count":            func(p *model.Pool) { p.DNS = append(p.DNS, "8.8.8.8", "8.8.4.4") },
		"DNS duplicate":        func(p *model.Pool) { p.DNS[1] = p.DNS[0] },
		"DNS multicast":        func(p *model.Pool) { p.DNS[0] = "239.1.1.1" },
		"DNS network":          func(p *model.Pool) { p.DNS[0] = "10.20.1.0" },
		"HostIP broadcast":     func(p *model.Pool) { p.HostIP = "10.20.1.255" },
		"HostIP reserved":      func(p *model.Pool) { p.HostIP = "240.0.0.1" },
		"HostIP unspecified":   func(p *model.Pool) { p.HostIP = "0.0.0.1" },
		"HostIP v6":            func(p *model.Pool) { p.HostIP = "::1" },
		"exclude outside":      func(p *model.Pool) { p.Exclude = []string{"10.20.1.99"} },
		"exclude oversized":    func(p *model.Pool) { p.Exclude = make([]string, 65537) },
		"exclude duplicate":    func(p *model.Pool) { p.Exclude = []string{p.End, p.End} },
		"exclude range":        func(p *model.Pool) { p.Exclude = []string{"10.20.1.110-120"} },
		"exclude all":          func(p *model.Pool) { p.End, p.Exclude = p.Start, []string{p.Start} },
		"DHCP with static":     func(p *model.Pool) { p.Mode = "dhcp" },
		"keep with gateway":    func(p *model.Pool) { *p = model.Pool{Mode: "keep", Gateway: p.Gateway} },
		"invalid host prefix":  func(p *model.Pool) { p.HostPrefix = "lab.local" },
		"long host prefix":     func(p *model.Pool) { p.HostPrefix = strings.Repeat("A", 58) },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			s := batch("sequential")
			mutate(&s.Pool)
			if err := allocator.Validate(s); err == nil {
				t.Fatalf("accepted invalid pool: %+v", s.Pool)
			}
		})
	}
	for _, area := range []string{"", "a", "-AB", "南", strings.Repeat("A", 65)} {
		s := batch("dhcp")
		s.Area = area
		if allocator.Validate(s) == nil {
			t.Fatalf("accepted area %q", area)
		}
	}
}

func TestRangeBoundaries(t *testing.T) {
	for _, pool := range []model.Pool{
		{Mode: "sequential", Start: "10.20.1.101", End: "10.21.1.100", Prefix: 15},
		{Mode: "seat", Start: "10.20.1.101", End: "10.20.1.101", Prefix: 1},
		{Mode: "imported", Start: "192.168.2.1", End: "192.168.2.2", Prefix: 30},
		{Mode: "seat-dynamic", Start: "172.31.2.255", End: "172.31.3.0", Prefix: 23},
		{Mode: "dhcp", HostPrefix: strings.Repeat("A", 57)},
		{Mode: "keep", HostIP: "10.10.1.1"},
	} {
		if err := allocator.Validate(model.BatchSpec{Area: strings.Repeat("1", 64), Pool: pool}); err != nil {
			t.Errorf("rejected %+v: %v", pool, err)
		}
	}
}

func TestProvisionValidation(t *testing.T) {
	for _, bad := range []string{"", "-lab", "lab-", "lab.arpa", "lab 2", "a\nb", "a/b", strings.Repeat("A", 64)} {
		if allocator.ValidateHostname(bad) == nil {
			t.Errorf("accepted hostname %q", bad)
		}
	}
	for _, good := range []string{"A", "LAB-a-001", strings.Repeat("H", 63)} {
		if err := allocator.ValidateHostname(good); err != nil {
			t.Error(err)
		}
	}
	for _, n := range []model.Network{
		{Mode: "seat"}, {Mode: "keep", Address: "10.1.1.1/24"}, {Mode: "dhcp", DNS: []string{"1.1.1.1"}},
		{Mode: "static", Address: "10.1.1.1"}, {Mode: "static", Address: "::1/24"},
		{Mode: "static", Address: "10.1.1.1/24", HostIP: "10.1.1.1"},
		{Mode: "static", Address: "10.1.1.1/24", Gateway: "10.1.1.1"},
		{Mode: "static", Address: "10.1.1.1/24", DNS: []string{"10.1.1.1"}},
		{Mode: "static", Address: "172.32.2.2/24"},
	} {
		if allocator.ValidateNetwork(n) == nil {
			t.Errorf("accepted invalid settings %+v", n)
		}
	}
	for _, n := range []model.Network{
		{Mode: "dhcp"}, {Mode: "keep", HostIP: "10.2.2.2"},
		{Mode: "static", Address: "10.1.1.1/24", Gateway: "10.1.1.2", DNS: []string{"10.1.1.2"}},
	} {
		if err := allocator.ValidateNetwork(n); err != nil {
			t.Errorf("rejected %+v: %v", n, err)
		}
	}
}
