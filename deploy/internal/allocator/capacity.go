package allocator

import (
	"cmp"
	"fmt"
	"slices"

	"hcb/deploy/internal/model"
)

type demand struct {
	*pool
	count int
	next  uint32 // cursor for addresses never occupied by any batch
	visit int    // last search to visit this pool
}

// CheckSeatCapacity checks whether every waiting workstation in overlapping
// dynamic pools could receive a distinct address. Pass a post-change fleet,
// with additional counting only new dynamic workstations not yet in a batch.
// It does not reserve a specific desk or guarantee an arbitrary desk choice.
func CheckSeatCapacity(spec model.BatchSpec, machines []model.Machine, batches []model.Batch, additional int) error {
	target, err := prepare(spec)
	if err != nil {
		return err
	}
	if additional < 0 || additional > maxSpan || (additional != 0 && target.Mode != "seat-dynamic") {
		return fmt.Errorf("模式 %s 的新增动态座位数 %d 无效", target.Mode, additional)
	}
	if target.start == 0 {
		return nil
	}
	// A requested address is already occupied. A failed machine that can
	// still retry without re-staging must retain capacity, too.
	waiting, retry := map[string]int{}, map[string]int{}
	for i := range machines {
		m := &machines[i]
		if m.BatchID == "" || m.Network.Address != "" || m.RequestedIP != "" {
			continue
		}
		switch m.State {
		case "staged", "approved", "installing", "done":
			waiting[m.BatchID]++
		case "failed":
			if m.ClaimedAt == 0 {
				retry[m.BatchID]++
			}
		}
	}
	groups := []*demand{{pool: target, count: additional, next: target.start}}
	for i := range batches {
		b := &batches[i]
		if b.Pool.Mode != "seat-dynamic" {
			continue
		}
		count := waiting[b.ID]
		if b.State == "active" || b.State == "paused" {
			count += retry[b.ID]
		}
		if count == 0 {
			continue
		}
		p, err := prepare(b.BatchSpec)
		if err != nil {
			return fmt.Errorf("批次 %s 的地址配置无效：%w", b.ID, err)
		}
		groups = append(groups, &demand{pool: p, count: count, next: p.start})
	}

	// Consider only the connected component of the changed interval. A
	// shortage in an unrelated hall must not prevent this deployment.
	slices.SortFunc(groups, func(a, b *demand) int { return cmp.Compare(a.start, b.start) })
	first, end := 0, groups[0].end
	for i, g := range groups {
		if g.start > end {
			if g.start > target.end {
				groups = groups[:i]
				break
			}
			first = i
		}
		end = max(end, g.end)
	}
	groups = groups[first:]
	total := 0
	for _, g := range groups {
		total += g.count
	}
	if total == 0 {
		return nil
	}
	taken := make(map[uint32]bool)
	for i := range machines {
		inventoryAddresses(&machines[i], func(ip uint32) {
			if ip >= groups[0].start && ip <= end {
				taken[ip] = true
			}
		})
	}
	slices.SortFunc(groups, func(a, b *demand) int { return cmp.Compare(a.end, b.end) })
	owners := make(map[uint32]*demand, total)
	for _, g := range groups {
		for range g.count {
			if !g.place(taken, owners, len(owners)+1) {
				break
			}
		}
	}
	if len(owners) < total {
		return fmt.Errorf("地址池 %s 至 %s 及重叠批次共需 %d 个动态座位地址，最多可分配 %d 个，还缺 %d 个", target.Start, target.End, total, len(owners), total-len(owners))
	}
	return nil
}

// Try a free address first. Different pools can have different exclusions.
// If only an already-matched address fits, find an augmenting path to move
// its owner. The set of occupied addresses only grows, so each group's free
// scan can resume from its cursor even after a reassignment.
func (g *demand) place(taken map[uint32]bool, owners map[uint32]*demand, visit int) bool {
	g.visit = visit
	for g.next <= g.end {
		ip := g.next
		g.next++
		if !taken[ip] && owners[ip] == nil && g.reserved[ip] == "" {
			owners[ip] = g
			return true
		}
	}
	for ip := g.start; ip <= g.end; ip++ {
		other := owners[ip]
		if other != nil && other.visit != visit && g.reserved[ip] == "" && other.place(taken, owners, visit) {
			owners[ip] = g
			return true
		}
	}
	return false
}
