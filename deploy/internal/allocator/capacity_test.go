package allocator_test

import (
	"fmt"
	"math/rand"
	"strings"
	"testing"

	"hcb/deploy/internal/allocator"
	"hcb/deploy/internal/model"
)

func deskRange(first, last int, exclude ...int) model.BatchSpec {
	s := batch("seat-dynamic")
	s.Pool.Start = fmt.Sprintf("10.20.1.%d", first)
	s.Pool.End = fmt.Sprintf("10.20.1.%d", last)
	for _, n := range exclude {
		s.Pool.Exclude = append(s.Pool.Exclude, fmt.Sprintf("10.20.1.%d", n))
	}
	return s
}

func TestSeatCapacityOverlap(t *testing.T) {
	batches := []model.Batch{
		{ID: "b1", BatchSpec: deskRange(102, 103)},
		{ID: "b2", BatchSpec: deskRange(103, 104)},
	}
	machines := []model.Machine{
		{BatchID: "b1", State: "staged"},
		{BatchID: "b2", State: "installing"},
		{BatchID: "b2", State: "approved"},
	}
	s := deskRange(101, 102)
	if err := allocator.CheckSeatCapacity(s, machines, batches, 1); err != nil {
		t.Fatalf("four desks fit across three ranges: %v", err)
	}
	if err := allocator.CheckSeatCapacity(s, machines, batches, 2); err == nil || !strings.Contains(err.Error(), "缺 1") {
		t.Fatalf("expected a one-address shortage through indirect overlap: %v", err)
	}
	s.Pool.Mode = "sequential"
	machines = append(machines, model.Machine{Network: model.Network{Address: "10.20.1.102/24"}})
	if err := allocator.CheckSeatCapacity(s, machines, batches, 0); err == nil {
		t.Fatal("new static assignment took the last dynamic seat")
	}
	for _, n := range []int{100, 105} {
		if err := allocator.CheckSeatCapacity(deskRange(n, n), machines, batches, 1); err != nil {
			t.Errorf("unrelated hall blocked by shortage: %v", err)
		}
	}
}

func TestSeatCapacityExclusions(t *testing.T) {
	// The previous group gets first pick. Only the second address leaves a
	// workable assignment for the incoming group.
	batches := []model.Batch{{ID: "b", BatchSpec: deskRange(101, 102)}}
	machines := []model.Machine{{BatchID: "b", State: "done"}}
	s := deskRange(101, 103, 102, 103)
	if err := allocator.CheckSeatCapacity(s, machines, batches, 1); err != nil {
		t.Fatalf("two feasible addresses despite different exclusions: %v", err)
	}
	machines[0].RequestedIP = "10.20.1.101"
	if err := allocator.CheckSeatCapacity(s, machines, batches, 1); err == nil {
		t.Fatal("ignored pending request")
	}
	machines[0].RequestedIP = "10.20.1.102"
	if err := allocator.CheckSeatCapacity(s, machines, batches, 1); err != nil {
		t.Fatalf("pending request counted twice: %v", err)
	}
}

func TestSeatCapacityState(t *testing.T) {
	s := deskRange(101, 101)
	for _, c := range []struct {
		state, batch string
		claimed      int64
		needsSeat    bool
	}{
		{"pending", "active", 0, false},
		{"cancelled", "cancelled", 0, false},
		{"failed", "active", 0, true},
		{"failed", "paused", 0, true},
		{"failed", "active", 1, false},
		{"failed", "completed", 0, false},
		{"done", "cancelled", 1, true},
		{"done", "completed", 1, true},
	} {
		batches := []model.Batch{{ID: "b", State: c.batch, BatchSpec: s}}
		fleet := []model.Machine{{BatchID: "b", State: c.state, ClaimedAt: c.claimed}}
		err := allocator.CheckSeatCapacity(s, fleet, batches, 1)
		if (err != nil) != c.needsSeat {
			t.Errorf("wrong capacity for %+v: %v", c, err)
		}
	}
}

func TestSeatCapacityInputs(t *testing.T) {
	s := deskRange(101, 101)
	invalid := s
	invalid.Pool.Prefix = 32
	if allocator.CheckSeatCapacity(invalid, nil, nil, 0) == nil ||
		allocator.CheckSeatCapacity(s, nil, nil, -1) == nil ||
		allocator.CheckSeatCapacity(batch("sequential"), nil, nil, 1) == nil {
		t.Fatal("invalid pool or demand accepted")
	}
	bad := []model.Batch{{ID: "damaged", BatchSpec: invalid}}
	machines := []model.Machine{{BatchID: "damaged", State: "staged"}}
	if err := allocator.CheckSeatCapacity(s, machines, bad, 0); err == nil || !strings.Contains(err.Error(), "damaged") {
		t.Fatalf("invalid active batch accepted: %v", err)
	}
	for _, mode := range []string{"dhcp", "keep", "sequential", "imported", "seat"} {
		b := model.Batch{ID: "other", BatchSpec: batch(mode)}
		if err := allocator.CheckSeatCapacity(b.BatchSpec, nil, []model.Batch{b}, 0); err != nil {
			t.Errorf("non-dynamic mode %s: %v", mode, err)
		}
	}
}

// Exhaustively enumerate assignments in a small lab to independently check
// the capacity planner on randomized overlap, exclusions and occupied IPs.
func TestSeatCapacityMatchesExhaustiveSearch(t *testing.T) {
	r := rand.New(rand.NewSource(86753))
	for trial := range 300 {
		var machines []model.Machine
		var batches []model.Batch
		var allowed []uint
		for i := range 1 + r.Intn(4) {
			start := r.Intn(6)
			end := start + r.Intn(6-start)
			id := fmt.Sprintf("b-%d", i)
			var mask uint
			var exclude []int
			for j := start; j <= end; j++ {
				if r.Intn(3) > 0 || (j == end && mask == 0) {
					mask |= 1 << j
				} else {
					exclude = append(exclude, 101+j)
				}
			}
			batches = append(batches, model.Batch{ID: id, BatchSpec: deskRange(101+start, 101+end, exclude...)})
			for range 1 + r.Intn(2) {
				allowed = append(allowed, mask)
				machines = append(machines, model.Machine{BatchID: id, State: "staged"})
			}
		}
		taken := r.Intn(6)
		machines = append(machines, model.Machine{Source: fmt.Sprintf("10.20.1.%d", 101+taken)})
		allowed = append(allowed, 63)
		var feasible func(int, uint) bool
		feasible = func(index int, used uint) bool {
			if index == len(allowed) {
				return true
			}
			for j := range 6 {
				bit := uint(1 << j)
				if allowed[index]&bit != 0 && used&bit == 0 && feasible(index+1, used|bit) {
					return true
				}
			}
			return false
		}
		err := allocator.CheckSeatCapacity(deskRange(101, 106), machines, batches, 1)
		if (err == nil) != feasible(0, 1<<taken) {
			t.Fatalf("trial %d: allowed=%b taken=%d error=%v", trial, allowed, taken, err)
		}
	}
}
