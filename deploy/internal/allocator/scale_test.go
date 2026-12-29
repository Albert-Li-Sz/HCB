package allocator_test

import (
	"fmt"
	"math/rand"
	"reflect"
	"slices"
	"testing"

	"hcb/deploy/internal/allocator"
	"hcb/deploy/internal/model"
)

// A repeatable hall-size scenario with concurrent transfer, a reserved
// service address and interleaved PXE registrations and staff selections.
func hall(n int) (model.BatchSpec, []model.Machine, []model.Selection) {
	spec := model.BatchSpec{
		Area: "HALL",
		Pool: model.Pool{
			Mode: "sequential", Start: "10.60.0.1", End: "10.60.255.254", Prefix: 16,
			Gateway: "10.60.0.1", DNS: []string{"10.60.0.2"}, HostIP: "10.60.0.3",
		},
	}
	fleet, choices := make([]model.Machine, n), make([]model.Selection, n)
	for i := range fleet {
		id := fmt.Sprintf("PC-%012X", i+1)
		fleet[i] = model.Machine{
			MachineID: id, Order: int64(i + 1), Revision: 1, State: "pending",
			Source:    fmt.Sprintf("10.61.%d.%d", i/250, i%250+1),
			Inventory: model.Inventory{Disks: []model.Disk{{Serial: id, Size: 1 << 37}}},
		}
		choices[i] = model.Selection{MachineID: id, Revision: 1, Disk: fleet[i].Disks[0]}
	}
	r := rand.New(rand.NewSource(2026))
	r.Shuffle(n, func(i, j int) { fleet[i], fleet[j] = fleet[j], fleet[i] })
	r.Shuffle(n, func(i, j int) { choices[i], choices[j] = choices[j], choices[i] })
	return spec, fleet, choices
}

func TestLargeHall(t *testing.T) {
	spec, fleet, choices := hall(5000)
	got, err := allocator.Plan(spec, fleet, choices)
	if err != nil || len(got) != len(choices) {
		t.Fatalf("got %d plans: %v", len(got), err)
	}
	for i := range got {
		want := fmt.Sprintf("10.60.%d.%d/16", (i+4)/256, (i+4)%256)
		if got[i].Order != int64(i+1) || got[i].Network.Address != want || got[i].Hostname != fmt.Sprintf("HCB-HALL-%03d", i+1) {
			t.Fatalf("machine %d: order=%d, address=%s, host=%s", i, got[i].Order, got[i].Network.Address, got[i].Hostname)
		}
	}
	beforeDNS, beforeDisk := got[1].Network.DNS[0], got[1].Disks[0]
	got[0].Network.DNS = append(got[0].Network.DNS, "10.0.0.7")
	got[0].Disks = append(got[0].Disks, model.Disk{Serial: "extra"})
	if got[1].Network.DNS[0] != beforeDNS || got[1].Disks[0] != beforeDisk {
		t.Fatal("append crossed machine boundaries")
	}
}

func TestPlanConcurrent(t *testing.T) {
	spec, fleet, choices := hall(800)
	want, err := allocator.Plan(spec, fleet, choices)
	if err != nil {
		t.Fatal(err)
	}
	for i := range 12 {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			t.Parallel()
			got, err := allocator.Plan(spec, fleet, choices)
			if err != nil || !reflect.DeepEqual(got, want) {
				t.Fatalf("different result from same snapshot: %v", err)
			}
			got[0].Network.DNS[0], got[0].Disks[0].Serial = "changed", "changed"
		})
	}
}

func TestRandomIncrementalSelections(t *testing.T) {
	r := rand.New(rand.NewSource(202612))
	for trial := range 40 {
		n := 2 + r.Intn(96)
		spec, fleet, choices := hall(n)
		next := 4
		used := map[int]bool{}
		for i := 4; i < 200; i++ {
			if r.Intn(5) == 0 {
				spec.Pool.Exclude = append(spec.Pool.Exclude, fmt.Sprintf("10.60.0.%d", i))
				used[i] = true
			}
		}
		for len(choices) > 0 {
			count := 1 + r.Intn(len(choices))
			batch := choices[:count]
			choices = choices[count:]
			plans, err := allocator.Plan(spec, fleet, batch)
			if err != nil {
				t.Fatalf("trial %d: %v", trial, err)
			}
			var last int64
			for i := range plans {
				p := &plans[i]
				for used[next] {
					next++
				}
				if p.Order <= last || p.Network.Address != fmt.Sprintf("10.60.0.%d/16", next) {
					t.Fatalf("trial %d: order %d after %d, got %s, wanted address %d", trial, p.Order, last, p.Network.Address, next)
				}
				last = p.Order
				next++
				index := slices.IndexFunc(fleet, func(m model.Machine) bool { return m.MachineID == p.MachineID })
				fleet[index] = *p
			}
			slices.Reverse(batch)
			slices.Reverse(fleet)
			again, err := allocator.Plan(spec, fleet, batch)
			if err != nil || !reflect.DeepEqual(plans, again) {
				t.Fatalf("trial %d: same devices in reverse order after reinstall: %v", trial, err)
			}
		}
	}
}

func BenchmarkPlanSequential(b *testing.B) {
	for _, n := range []int{800, 5000} {
		b.Run(fmt.Sprint(n), func(b *testing.B) {
			spec, fleet, choices := hall(n)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				plans, err := allocator.Plan(spec, fleet, choices)
				if err != nil || len(plans) != n {
					b.Fatalf("got %d plans: %v", len(plans), err)
				}
			}
		})
	}
}
