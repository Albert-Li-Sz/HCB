package allocator_test

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"hcb/deploy/internal/allocator"
	"hcb/deploy/internal/model"
)

func planError(t *testing.T, spec model.BatchSpec, fleet []model.Machine, choices []model.Selection, mentions ...string) {
	t.Helper()
	got, err := allocator.Plan(spec, fleet, choices)
	if err == nil || got != nil {
		t.Fatalf("expected atomic failure, got %d plans, error %v", len(got), err)
	}
	for _, s := range mentions {
		if !strings.Contains(err.Error(), s) {
			t.Errorf("error %q missing %q", err, s)
		}
	}
}

func TestReservationsAndReinstall(t *testing.T) {
	spec := batch("sequential")
	spec.Pool.Gateway = "10.20.1.101"
	spec.Pool.DNS = []string{"10.20.1.102"}
	spec.Pool.HostIP = "10.20.1.103"
	spec.Server = "http://10.20.1.104:8888/d/main"
	spec.Pool.Exclude = []string{"10.20.1.105"}
	fleet := []model.Machine{
		{MachineID: "later", Order: 15, Hostname: "HCB-A-002", Network: model.Network{Mode: "static", Address: "10.20.1.111/16"}},
		{MachineID: "staged", State: "staged", Hostname: "hcb-a-001", Network: model.Network{Address: "10.20.1.106/24"}},
		{MachineID: "binding", RequestedIP: "10.20.1.107"},
		{MachineID: "done", State: "done", Report: model.Report{IP: "10.20.1.108"}, Source: "10.20.1.111"},
		{MachineID: "installing", State: "installing", Source: "10.20.1.109:8888"},
		{MachineID: "first", Order: 1, Source: "10.20.1.110", Inventory: model.Inventory{Disks: []model.Disk{{Serial: "disk"}}}, Report: model.Report{Checks: []model.Check{{OK: true}}}},
		{MachineID: "other", Order: 1, Hostname: "HCB-A-001", Network: model.Network{Address: "10.20.1.105/24"}},
	}
	choices := []model.Selection{{MachineID: "later"}, {MachineID: "other", Seat: "a3"}, {MachineID: "first"}}
	snapshot := func() string {
		b, err := json.Marshal([]any{spec, fleet, choices})
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	before := snapshot()
	got, err := allocator.Plan(spec, fleet, choices)
	if err != nil || len(got) != 3 {
		t.Fatalf("got %d plans, err %v", len(got), err)
	}
	for i, want := range []struct{ id, host, seat, address string }{
		{"first", "HCB-A-003", "", "10.20.1.112/24"},
		{"other", "HCB-A-004", "A-03", "10.20.1.113/24"},
		{"later", "HCB-A-002", "", "10.20.1.111/24"},
	} {
		n := model.Network{Mode: "static", Address: want.address, Gateway: spec.Pool.Gateway, HostIP: spec.Pool.HostIP, DNS: spec.Pool.DNS}
		m := &got[i]
		if m.MachineID != want.id || m.Hostname != want.host || m.Seat != want.seat || !reflect.DeepEqual(m.Network, n) {
			t.Errorf("machine %d: got %s %s %s %+v", i, m.MachineID, m.Hostname, m.Seat, m.Network)
		}
	}
	got[0].Disks[0].Serial = "mutated"
	got[0].Report.Checks[0].OK = false
	got[0].Network.DNS[0] = "mutated"
	if snapshot() != before || got[1].Network.DNS[0] != "10.20.1.102" {
		t.Fatal("plan shares mutable storage with an input or another output")
	}
	tiny := spec
	tiny.Pool.End = "10.20.1.112"
	planError(t, tiny, fleet, choices, "other", "10.20.1.112")
	if snapshot() != before {
		t.Fatal("failed plan mutated inputs")
	}
}

func TestSelectionValidation(t *testing.T) {
	s := batch("sequential")
	m := []model.Machine{{MachineID: "A", Revision: 10}, {MachineID: "B"}}
	a := model.Selection{MachineID: "A", Revision: 10}
	planError(t, s, m, nil)
	planError(t, s, m, []model.Selection{a, a}, "A")
	planError(t, s, m, []model.Selection{{MachineID: "A", Revision: 9}}, "A")
	planError(t, s, m, []model.Selection{{MachineID: "unknown"}}, "unknown")
	planError(t, s, m, []model.Selection{{}})
	planError(t, batch("unknown"), m, []model.Selection{a}, "unknown")
	planError(t, batch("seat"), m, []model.Selection{a}, "A", "A-01")
	planError(t, s, []model.Machine{m[0], m[0]}, []model.Selection{a}, "A")
	planError(t, s, m, []model.Selection{{MachineID: "B", IP: "10.20.1.133"}}, "B", "10.20.1.133")
	a.Seat = "a7"
	planError(t, s, m, []model.Selection{a, {MachineID: "B", Seat: "A-07"}}, "A-07", "B")
}

func TestSharedInfrastructureAndOrdinalTies(t *testing.T) {
	s := batch("sequential")
	fleet := []model.Machine{
		{MachineID: "services", Network: model.Network{Gateway: "10.20.1.101", DNS: []string{"10.20.1.102"}, HostIP: "10.20.1.103"}},
		{MachineID: "third", Order: 103, Hostname: "HCB-A-1x1", Source: "::1"},
		{MachineID: "second", Order: 101, Hostname: "HCB-A-0001"},
		{MachineID: "first", Order: 101},
	}
	choices := []model.Selection{{MachineID: "third"}, {MachineID: "first"}, {MachineID: "second"}}
	got, err := allocator.Plan(s, fleet, choices)
	if err != nil {
		t.Fatal(err)
	}
	if got[0].MachineID != "first" || got[1].MachineID != "second" || got[2].MachineID != "third" ||
		got[0].Network.Address != "10.20.1.104/24" || got[0].Hostname != "HCB-A-001" {
		t.Fatalf("unexpected order or infrastructure collision: %+v", got)
	}
	if err := allocator.CheckSeatCapacity(deskRange(101, 104), fleet, nil, 2); err == nil {
		t.Fatal("shared infrastructure counted as free capacity")
	}
}

func TestCheckAvailable(t *testing.T) {
	fleet := []model.Machine{
		{MachineID: "owner", State: "installing", Source: "10.20.1.1",
			Network:     model.Network{Address: "10.20.1.2/24", Gateway: "10.20.1.3", HostIP: "10.20.1.4", DNS: []string{"10.20.1.5"}},
			RequestedIP: "10.20.1.6/24", Report: model.Report{IP: "10.20.1.7"}},
		{MachineID: "self", Network: model.Network{Address: "10.20.1.8/24"}},
		{MachineID: "finished", State: "done", Source: "10.20.1.9"},
	}
	for _, ip := range []string{"10.20.1.1", "10.20.1.2/16", "10.20.1.3", "10.20.1.4", "10.20.1.5", "10.20.1.6", "10.20.1.7/24"} {
		if err := allocator.CheckAvailable(fleet, "self", ip); err == nil || !strings.Contains(err.Error(), "owner") {
			t.Errorf("missed existing reservation %s: %v", ip, err)
		}
	}
	for _, ip := range []string{"10.20.1.8", "10.20.1.9/24"} {
		if err := allocator.CheckAvailable(fleet, "self", ip); err != nil {
			t.Error(err)
		}
	}
	for _, ip := range []string{"", "10.20.1.8/99", "10.20.1.8/", "10.20.1.8:80", "10.20.1.8/24/16", "8.8.8.8", "::1/24"} {
		if allocator.CheckAvailable(fleet, "self", ip) == nil {
			t.Errorf("accepted invalid address %q", ip)
		}
	}
}

func TestManualReassignment(t *testing.T) {
	s := batch("imported")
	m := []model.Machine{
		{MachineID: "X", Seat: "A-01", Network: model.Network{Address: "10.20.1.101/24"}},
		{MachineID: "Y", RequestedIP: "10.20.1.102", Seat: "A-02", Network: model.Network{Address: "10.20.1.102/24"}},
		{MachineID: "Z", RequestedIP: "10.20.1.103"},
	}
	choices := []model.Selection{{MachineID: "X", IP: "10.20.1.102"}, {MachineID: "Y", IP: "10.20.1.101"}}
	got, err := allocator.Plan(s, m, choices)
	if err != nil || got[0].Network.Address != "10.20.1.102/24" || got[1].Network.Address != "10.20.1.101/24" || got[0].Seat != "" {
		t.Fatalf("import reassignment failed: %v", err)
	}
	for _, ip := range []string{"", "10.20.1.140/24", "10.20.1.100", "10.20.1.103", "10.20.1.102"} {
		choices[1].IP = ip
		planError(t, s, m, choices, "Y", ip)
	}
	s.Pool.Mode = "seat"
	choices[0].IP, choices[1].IP = "", ""
	got, err = allocator.Plan(s, m, choices)
	if err != nil || got[0].Seat != "A-01" || got[1].Seat != "A-02" {
		t.Fatalf("seat retention failed: %v", err)
	}
	choices[0].Seat, choices[1].Seat = "A2", "A1"
	got, err = allocator.Plan(s, m, choices)
	if err != nil || got[0].Network.Address != "10.20.1.102/24" || got[1].Network.Address != "10.20.1.101/24" {
		t.Fatalf("seat change failed: %v", err)
	}
	choices[0].Seat = "A3"
	planError(t, s, m, choices, "X", "Z", "10.20.1.103")
}

func TestNonStaticPlans(t *testing.T) {
	m := []model.Machine{
		{MachineID: "a", Hostname: "lab-001"},
		{MachineID: "b", Seat: "A-12", Network: model.Network{Mode: "static", Address: "10.20.1.111/24"}},
		{MachineID: "c", Hostname: "Lab-002"},
	}
	for _, mode := range []string{"dhcp", "keep", "seat-dynamic"} {
		s := batch(mode)
		s.Pool.HostPrefix = "Lab"
		choices := []model.Selection{{MachineID: "b"}, {MachineID: "c"}}
		wantMode := mode
		if mode == "seat-dynamic" {
			wantMode = "dhcp"
			planError(t, s, m, []model.Selection{{MachineID: "b", Seat: "A1"}}, "b", "A1")
		}
		got, err := allocator.Plan(s, m, choices)
		if err != nil || got[0].Hostname != "Lab-003" || got[1].Hostname != "Lab-002" {
			t.Fatalf("%s: unexpected hostnames, err %v", mode, err)
		}
		for _, p := range got {
			if p.Seat != "" || !reflect.DeepEqual(p.Network, model.Network{Mode: wantMode, HostIP: s.Pool.HostIP}) {
				t.Fatalf("%s: stale seat or network: %s %+v", mode, p.Seat, p.Network)
			}
		}
	}
}

func TestSeatMapping(t *testing.T) {
	s := batch("seat-dynamic")
	s.Pool.Exclude = []string{"10.20.1.102"}
	for _, c := range []struct{ label, canonical, address string }{
		{" a1 ", "A-01", "10.20.1.101/24"},
		{"a-03", "A-03", "10.20.1.103/24"},
		{"A11", "A-11", "10.20.1.111/24"},
		{"A-100", "A-100", "10.20.1.200/24"},
	} {
		n, key, err := allocator.ForSeat(s, c.label)
		if err != nil || key != c.canonical || n.Address != c.address || allocator.ValidateNetwork(n) != nil {
			t.Errorf("seat %q got %q %+v %v", c.label, key, n, err)
		}
	}
	for _, bad := range []string{"", "A0", "A-00", "A01", "A-1", "A-001", "A2", "A101", "B1", "A-4294967297", "A-9007199254740992", "A1-01"} {
		if _, _, err := allocator.ForSeat(s, bad); err == nil {
			t.Errorf("accepted seat %q", bad)
		}
	}
	s.Area = "A1"
	s.Pool.Start, s.Pool.End, s.Pool.Prefix = "10.20.0.255", "10.20.1.0", 23
	s.Pool.Exclude = nil
	if _, _, err := allocator.ForSeat(s, "A11"); err == nil {
		t.Fatal("A11 must be interpreted as A-11, not A1-01")
	}
	n, key, err := allocator.ForSeat(s, "a1-02")
	if err != nil || key != "A1-02" || n.Address != "10.20.1.0/23" {
		t.Fatalf("cross-octet address: %+v %q %v", n, key, err)
	}
	if _, _, err := allocator.ForSeat(batch("sequential"), "A1"); err == nil {
		t.Fatal("non-seat mode accepted seat mapping")
	}
	s.Pool.Prefix = 32
	if _, _, err := allocator.ForSeat(s, "A1-01"); err == nil {
		t.Fatal("invalid subnet accepted for late binding")
	}
}
