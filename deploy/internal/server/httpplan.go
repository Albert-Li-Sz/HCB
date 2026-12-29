package server

import (
	"errors"
	"fmt"
	"net/http"

	"hcb/deploy/internal/model"
)

var errHTTPRate = errors.New("HTTP 总限速需为 1 MiB/s 到 10 GiB/s，批次可设为 0 继承全场")

func validHTTPRate(rate int64) bool {
	return rate >= 1<<20 && rate <= 10<<30
}

type httpBudget struct {
	BatchID string `json:"batchId,omitempty"`
	Rate    *int64 `json:"httpBytesPerSecond"`
}

// A venue cap is mandatory. A batch may only narrow it. Changes are journaled
// before they take effect and do not alter the multicast or per-device rate.
func (s *Server) setHTTPBudget(_ *http.Request, v httpBudget) (any, error) {
	if v.Rate == nil || !validHTTPRate(*v.Rate) && (v.BatchID == "" || *v.Rate != 0) {
		return nil, errHTTPRate
	}
	detail := fmt.Sprintf("全场 HTTP %.2f MiB/s", float64(*v.Rate)/(1<<20))
	c := change{}
	if v.BatchID == "" {
		c.HTTPBytesPerSecond = *v.Rate
	} else {
		b, ok := s.db.batches[v.BatchID]
		if !ok || !canTransfer(b, s.now()) {
			return nil, errors.New("找不到可调整限速的装机批次")
		}
		b.HTTPBytesPerSecond = *v.Rate
		c.Batches = []model.Batch{b}
		detail = fmt.Sprintf("%s · HTTP %.2f MiB/s", b.Name, float64(*v.Rate)/(1<<20))
		if *v.Rate == 0 {
			detail = b.Name + " · HTTP 继承全场"
		}
	}
	c.Log = []model.Activity{s.event("http-budget", detail, v.BatchID)}
	return nil, s.commit(c)
}

func canTransfer(b model.Batch, now int64) bool {
	return b.State == "draft" || (b.State == "active" || b.State == "paused") && b.ExpiresAt > now
}

func outstanding(m model.Machine, size int64) int64 {
	if m.State != "staged" && m.State != "approved" {
		return 0
	}
	if m.Report.BatchID == m.BatchID && m.Report.Total == size {
		switch m.Report.Phase {
		case "unicast", "repair", "multicast":
			return max(0, size-max(0, m.Report.Bytes))
		case "verify": // Bytes now counts verified bytes, not downloaded bytes.
			return 0
		}
	}
	return size
}

// summary is called with the controller lock held. Compute a conservative
// equal share amongst active batches, counting other scopes as contention
// without including their identities or machines in the returned snapshot.
func (s *Server) summary(scope *model.Scope) model.Summary {
	v := s.db.summary(scope)
	now := s.now()
	active := make(map[string]bool)
	for _, m := range s.db.stations {
		b := s.db.batches[m.BatchID]
		if b.State == "active" && b.ExpiresAt > now && outstanding(m.Machine, s.resources[b.ImageID].Size) > 0 {
			active[b.ID] = true
		}
	}
	batches := make(map[string]*model.Batch, len(v.Batches))
	for i := range v.Batches {
		batches[v.Batches[i].ID] = &v.Batches[i]
	}
	largest := make(map[string]int64)
	for i := range v.Machines {
		m := &v.Machines[i]
		b := batches[m.BatchID]
		if b == nil {
			continue
		}
		img := s.resources[b.ImageID].Image
		if img.Size <= 0 {
			continue
		}
		m.RequiredRAM, m.RAMShortfall = m.MemoryRequirements(img)
		left := outstanding(*m, img.Size)
		if left <= 0 || !canTransfer(*b, now) {
			continue
		}
		if b.HTTPPlan == nil {
			expires := b.ExpiresAt
			if b.State == "draft" {
				expires = now + int64(b.Minutes)*60000
			}
			b.HTTPPlan = &model.HTTPPlan{ExpiresAt: expires, Fallback: b.Group != "" && b.Stream != "fallback" && b.Stream != "sent"}
		}
		p := b.HTTPPlan
		if m.Enrollment == "pending" && m.EnrollmentExpires > 0 {
			p.ExpiresAt = min(p.ExpiresAt, m.EnrollmentExpires)
		}
		p.RemainingBytes += left
		p.Machines++
		largest[b.ID] = max(largest[b.ID], left)
	}
	for i := range v.Batches {
		b := &v.Batches[i]
		p := b.HTTPPlan
		if p == nil {
			continue
		}
		shares := len(active)
		if !active[b.ID] {
			shares++
		}
		rate := v.HTTPBytesPerSecond / int64(shares)
		if b.HTTPBytesPerSecond > 0 {
			rate = min(rate, b.HTTPBytesPerSecond)
		}
		single := b.BytesPerSecond
		if single <= 0 {
			single = 50 << 20
		}
		rate = min(rate, int64(p.Machines)*single)
		p.BytesPerSecond = rate
		p.Seconds = max((p.RemainingBytes+rate-1)/rate, (largest[b.ID]+single-1)/single)
		// Keep the last second free: claim requires a strictly valid grant.
		window := max(0, (p.ExpiresAt-now-1)/1000)
		p.AtRisk = p.Seconds > window
		size := s.resources[b.ImageID].Size
		if window*single >= size {
			p.SuggestedMachines = int(min(int64(p.Machines), window*rate/size))
		}
	}
	return v
}
