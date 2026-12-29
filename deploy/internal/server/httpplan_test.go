package server

import (
	"context"
	"testing"

	"hcb/deploy/internal/model"
)

func TestHTTPPlanRemainingAndWindow(t *testing.T) {
	s := newServer(context.Background(), Config{})
	defer s.Close()
	const now = 1000000000
	s.now = func() int64 { return now }
	const size = 8 << 30
	s.resources["image"] = resource{CatalogImage: model.CatalogImage{Image: model.Image{Size: size, Kind: "iso"}}}
	area := model.Scope{SiteID: "east"}
	b := model.Batch{ID: "one", State: "draft", BatchSpec: model.BatchSpec{Scope: area, ImageID: "image", Group: "239.1.1.1:9453", BytesPerSecond: 50 << 20, Minutes: 120}}
	s.db.batches[b.ID] = b
	for i := 1; i <= 400; i++ {
		inv := inventory(i)
		id := machineID(inv.MAC)
		s.db.stations[id] = station{Machine: model.Machine{MachineID: id, Inventory: inv, BatchID: b.ID, State: "staged"}}
	}
	d := s.summary(&area)
	p := d.Batches[0].HTTPPlan
	if p == nil || !p.AtRisk || !p.Fallback || p.RemainingBytes != 400*size || p.Machines != 400 ||
		p.Seconds != 32768 || p.SuggestedMachines != 87 || p.ExpiresAt != now+7200000 {
		t.Fatalf("wrong multicast fallback estimate: %+v", p)
	}
	if s.db.batches[b.ID].HTTPPlan != nil || s.db.stations[d.Machines[0].MachineID].RequiredRAM != 0 {
		t.Fatal("snapshot calculation persisted derived values")
	}
	// Active work at another site competes for venue bandwidth without
	// exposing any of its machine IDs or authorization details.
	other := b
	other.ID, other.SiteID, other.State, other.ExpiresAt = "west-b", "west", "active", now+100000
	s.db.batches[other.ID] = other
	s.db.stations["foreign"] = station{Machine: model.Machine{MachineID: "foreign", BatchID: other.ID, State: "approved"}}
	for i, m := range d.Machines {
		m.State = "approved"
		m.Report = model.Report{BatchID: b.ID, Phase: "verify", Total: size, Bytes: 1}
		if i < 2 {
			m.Report.Phase, m.Report.Bytes = "repair", size/2
			m.Enrollment, m.EnrollmentExpires = "pending", now+90000
		}
		s.db.stations[m.MachineID] = station{Machine: m}
	}
	b.State, b.Stream, b.ExpiresAt = "active", "sent", now+1200000
	s.db.batches[b.ID] = b
	d = s.summary(&area)
	p = d.Batches[0].HTTPPlan
	if len(d.Batches) != 1 || len(d.Machines) != 400 || p.Fallback || p.Machines != 2 || p.RemainingBytes != size ||
		p.BytesPerSecond != 50<<20 || p.Seconds != 164 || p.ExpiresAt != now+90000 || !p.AtRisk || p.SuggestedMachines != 0 {
		t.Fatalf("wrong remaining repair estimate or wrong scope: %+v", p)
	}
	s.now = func() int64 { return b.ExpiresAt }
	if s.summary(&area).Batches[0].HTTPPlan != nil {
		t.Fatal("should not estimate expired work")
	}
}
