package server

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"hcb/deploy/internal/model"
)

func sampleRAM(n int64) func(*http.Request) {
	return func(r *http.Request) {
		r.Header.Set(model.AvailableRAMHeader, fmt.Sprint(n))
	}
}

func TestMemoryPreflightLifecycle(t *testing.T) {
	f := makeFixture(t)
	old := f.register(1)
	d := device{token: key(32), inv: inventory(2)}
	d.id = machineID(d.inv.MAC)
	const register = "/v1/boot/register"
	const need = 3<<30 + int64(len(imageContent))
	f.call(register, d.token, d.inv, nil, 409, sampleRAM(-1))
	f.call(register, d.token, d.inv, nil, 409, sampleRAM(d.inv.RAM+1))
	f.call(register, d.token, d.inv, nil, 200, sampleRAM(0))
	b := f.batch("keep")
	rows := f.dashboard().Machines
	if rows[0].AvailableRAM != nil || rows[1].AvailableRAM == nil || *rows[1].AvailableRAM != 0 {
		t.Fatal("missing and zero memory samples must remain distinct")
	}
	selection := f.selected(b.ID, old, d)
	f.call("/v1/admin/preview", f.admin, selection, nil, 409)
	f.call("/v1/admin/stage", f.admin, selection, nil, 409)
	// Re-registration is safe with a different live reading, never with
	// a different disk, CPU or physical capacity.
	f.call(register, d.token, d.inv, nil, 200, sampleRAM(need))
	changed := d.inv
	changed.RAM++
	f.call(register, d.token, changed, nil, 409, sampleRAM(need))
	f.call("/v1/admin/stage", f.admin, selection, nil, 200)
	revision := f.dashboard().Machines[1].Revision
	f.call(d.path("plan"), d.token, nil, nil, 409, sampleRAM(-1))
	f.call(d.path("plan"), d.token, nil, nil, 200, sampleRAM(need-1))
	rows = f.dashboard().Machines
	if rows[1].Revision != revision || rows[1].RequiredRAM != need || rows[1].RAMShortfall != 1 ||
		rows[0].RequiredRAM != need || rows[0].RAMShortfall != 0 {
		t.Fatalf("wrong dashboard memory check: %+v", rows)
	}
	f.action(b, "start", 409, old, d)
	if got := f.plan(old); got.State != "pending" || got.Claim != "" {
		t.Fatal("partial approval despite insufficient RAM")
	}
	f.call(d.path("plan"), d.token, nil, nil, 200, sampleRAM(need))
	f.action(b, "start", 204, old, d)
	// A running download occupies memory. Do not reinterpret it as a
	// preflight failure on the next control poll.
	f.call(d.path("plan"), d.token, nil, nil, 200, sampleRAM(0))
	if m := f.dashboard().Machines[1]; *m.AvailableRAM != need || m.RAMShortfall != 0 {
		t.Fatal("download changed preflight result")
	}
	f.call(d.path("report"), d.token, model.Report{BatchID: b.ID, Phase: "failed", Retryable: true}, nil, 204)
	f.call(d.path("plan"), d.token, nil, nil, 200, sampleRAM(0))
	f.device(d, "retry", 409)
	f.call(d.path("plan"), d.token, nil, nil, 200, sampleRAM(need))
	f.device(d, "retry", 204)
}

func TestHTTPBudgetPersistence(t *testing.T) {
	f := makeFixture(t)
	d := f.register(1)
	const endpoint = "/v1/admin/http-budget"
	if got := f.dashboard().HTTPBytesPerSecond; got != 100<<20 {
		t.Fatal("missing default venue budget", got)
	}
	f.call(endpoint, d.token, record{"httpBytesPerSecond": 80 << 20}, nil, 401)
	for _, invalid := range []any{nil, -1, 0, (1 << 20) - 1, (10 << 30) + 1} {
		f.call(endpoint, f.admin, record{"httpBytesPerSecond": invalid}, nil, 409)
	}
	spec := f.spec("keep")
	spec.HTTPBytesPerSecond = -1
	f.call("/v1/admin/batches", f.admin, spec, nil, 409)
	spec.HTTPBytesPerSecond = 12 << 20
	var b model.Batch
	f.call("/v1/admin/batches", f.admin, spec, &b, 200)
	f.stage(b, d)
	f.call(endpoint, f.admin, record{"httpBytesPerSecond": 80 << 20}, nil, 204)
	f.action(b, "start", 204, d)
	f.call(endpoint, f.admin, record{"batchId": b.ID, "httpBytesPerSecond": 14 << 20}, nil, 204)
	if p := f.plan(d); p.Image.BytesPerSecond != 50<<20 || p.State != "approved" {
		t.Fatal("aggregate cap changed a device assignment")
	}
	f.restart()
	state := f.dashboard()
	b = state.Batches[0]
	if state.HTTPBytesPerSecond != 80<<20 || b.HTTPBytesPerSecond != 14<<20 ||
		b.State != "paused" || b.HTTPPlan == nil || b.HTTPPlan.BytesPerSecond != 14<<20 {
		t.Fatalf("budget or safe restart state lost: %+v", b)
	}
	f.call(endpoint, f.admin, record{"batchId": b.ID}, nil, 409)
	f.call(endpoint, f.admin, record{"batchId": b.ID, "httpBytesPerSecond": 0}, nil, 204)
	if p := f.dashboard().Batches[0].HTTPPlan; p.BytesPerSecond != 50<<20 {
		t.Fatal("inheriting the venue budget must preserve the per-device cap")
	}
	// Advance just the clock; the paused batch has no fresh status report
	// to invalidate the cached dashboard.
	tag := f.call("/v1/admin/state", f.admin, nil, nil, 200).Header().Get("ETag")
	f.now.Add((121 * time.Minute).Milliseconds())
	f.call("/v1/admin/state", f.admin, nil, nil, 200, func(r *http.Request) { r.Header.Set("If-None-Match", tag) })
	if f.dashboard().Batches[0].HTTPPlan != nil {
		t.Fatal("expired authorization has a transfer plan")
	}
	f.call(endpoint, f.admin, record{"batchId": b.ID, "httpBytesPerSecond": 1 << 20}, nil, 409)
}
