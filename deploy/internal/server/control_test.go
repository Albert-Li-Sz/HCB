package server

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"hcb/deploy/internal/model"
)

func TestOperatorBoundary(t *testing.T) {
	f := makeFixture(t)
	for _, path := range []string{"/", "/main.js", "/console.css", "/brand.png"} {
		w := f.call(path, "", nil, nil, 200)
		if !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") || strings.Contains(w.Body.String(), f.admin) {
			t.Fatal("unsafe public asset")
		}
	}
	for _, path := range []string{"/embed.go", "/tests/console.mjs", "/admin.key", "/pxe/boot.json", "/operations.bin", "/contest.iso"} {
		f.call(path, "", nil, nil, 404)
	}
	const endpoint = "/v1/admin/batches"
	for _, payload := range []string{"null", "{}", `{"minutes":5,"nonexistent":true}`, "{} {}", "{", strings.Repeat(" ", 2<<20+1) + "{}"} {
		result := f.request(endpoint, f.admin, record{}, func(r *http.Request) { r.Body = io.NopCloser(strings.NewReader(payload)) })
		if result.Code < 400 {
			t.Fatal("bad request accepted")
		}
	}
	f.call(endpoint, f.admin, f.spec("dhcp"), nil, 400, func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") })
	f.call(endpoint, f.admin, f.spec("dhcp"), nil, 403, func(r *http.Request) { r.Header.Set("Origin", "https://another.invalid") })
	f.call(endpoint, f.admin, f.spec("dhcp"), nil, 401, func(r *http.Request) { r.Header.Add("Authorization", "Bearer "+f.admin) })
	f.call("/v1/admin/state?k=not-allowed", f.admin, nil, nil, 400)
	f.call("/v1/admin/state", "", nil, nil, 401)
	f.call("/v1/admin/state", "123", nil, nil, 401)
	f.call("/v1/admin/state", key(32), nil, nil, 401)
	f.call("/v1/boot/register", key(32), inventory(1), nil, 401, func(r *http.Request) { r.Header.Del("Authorization") })
	for _, change := range []func(*model.BatchSpec){
		func(v *model.BatchSpec) { v.Name = " " },
		func(v *model.BatchSpec) { v.Tid = strings.Repeat("0", 24) },
		func(v *model.BatchSpec) { v.SiteID = ".." },
		func(v *model.BatchSpec) { v.Area = " " },
		func(v *model.BatchSpec) { v.Server = "http://203.0.113.1" },
		func(v *model.BatchSpec) { v.Server = "https://lab:password@hcb/" },
		func(v *model.BatchSpec) { v.Group = "239.1.1.2:69" },
		func(v *model.BatchSpec) { v.Group = "224.0.0.1:7000" },
		func(v *model.BatchSpec) { v.Minutes = 1 },
		func(v *model.BatchSpec) { v.BytesPerSecond = -1 },
		func(v *model.BatchSpec) { v.JoinSeconds = 4 },
		func(v *model.BatchSpec) { v.ImageID = "other" },
	} {
		spec := f.spec("sequential")
		change(&spec)
		f.call(endpoint, f.admin, spec, nil, 409)
	}
	if len(f.dashboard().Batches) != 0 {
		t.Fatal("invalid batch persisted")
	}
	for _, change := range []func(*model.Inventory){
		func(v *model.Inventory) { v.RAM = 0 },
		func(v *model.Inventory) { v.MAC = "ff:ff:ff:ff:ff:ff" },
		func(v *model.Inventory) { v.Firmware = "other" },
		func(v *model.Inventory) { v.Disks[0].Name = "/dev/vda1" },
		func(v *model.Inventory) { v.Disks[0].Serial = "*" },
		func(v *model.Inventory) { v.Disks = append(v.Disks, v.Disks...) },
	} {
		inv := inventory(1)
		change(&inv)
		f.call("/v1/boot/register", key(32), inv, nil, 409)
	}
	inv := inventory(1)
	inv.Serial = "  =IGNORE()"
	inv.Disks = nil
	f.call("/v1/boot/register", key(32), inv, nil, 200)
	batch := f.batch("dhcp")
	one := f.dashboard().Machines[0]
	if one.Disks == nil || len(one.Disks) != 0 {
		t.Fatal("missing inventory placeholder")
	}
	f.call("/v1/admin/stage", f.admin, selection{BatchID: batch.ID, Targets: []model.Selection{{MachineID: one.MachineID, Revision: one.Revision}}}, nil, 409)
	exported := f.call("/v1/admin/export", f.admin, nil, nil, 200)
	rows, err := csv.NewReader(exported.Body).ReadAll()
	if err != nil || len(rows) != 2 || !strings.HasPrefix(rows[1][3], "'") {
		t.Fatal("unsafe CSV")
	}
	tag := f.call("/v1/admin/state", f.admin, nil, nil, 200).Header().Get("ETag")
	if tag == "" {
		t.Fatal("missing ETag")
	}
	conditional := func(r *http.Request) { r.Header.Set("If-None-Match", tag) }
	f.call("/v1/admin/state", f.admin, nil, nil, 304, conditional)
	_ = f.register(2)
	f.call("/v1/admin/state", f.admin, nil, nil, 200, conditional)
	f.restart()
	f.call("/v1/admin/state", f.admin, nil, nil, 200, conditional)
}

func TestReadOnlyOrChangedImage(t *testing.T) {
	f := makeFixture(t)
	if _, err := New(context.Background(), f.cfg); err == nil {
		t.Fatal("ledger opened twice")
	}
	if err := Init(f.cfg.Data); err == nil {
		t.Fatal("existing keys overwritten")
	}
	d := f.register(1)
	b := f.batch("dhcp")
	f.stage(b, d)
	f.action(b, "start", 204, d)
	approved := f.plan(d)
	writeFile(t, f.cfg.Images[0], []byte("changed"))
	f.call(d.path("image"), d.token, nil, nil, 409)
	f.call(d.path("claim"), d.token, claimFor(approved), nil, 409)
	if f.plan(d).State != "paused" {
		t.Fatal("changed image did not fail closed")
	}
	if err := f.s.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := New(context.Background(), f.cfg); err == nil {
		t.Fatal("mismatched ISO was accepted")
	}
	f.cfg.Images = nil
	f.start()
	f.action(b, "resume", 409)
	f.action(b, "cancel", 204)
	if err := f.s.Close(); err != nil {
		t.Fatal(err)
	}
	ledger := filepath.Join(f.cfg.Data, journalName)
	raw, err := os.ReadFile(ledger)
	if err != nil {
		t.Fatal(err)
	}
	encrypted := append([]byte(nil), raw...)
	for _, index := range []int{4, 12, len(raw) - 1} {
		encrypted[index] ^= 127
		writeFile(t, ledger, encrypted)
		if _, err := New(context.Background(), f.cfg); err == nil {
			t.Fatal("corrupt ledger accepted")
		}
		encrypted[index] ^= 127
	}
	for _, n := range []int{1, 11, 17, len(raw) - 1} {
		writeFile(t, ledger, raw[:n])
		if _, err := New(context.Background(), f.cfg); err == nil {
			t.Fatal("truncated ledger accepted")
		}
	}
	writeFile(t, ledger, raw)
	if err := os.Chmod(ledger, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := New(context.Background(), f.cfg); err == nil {
		t.Fatal("non-private ledger accepted")
	}
	if err := os.Chmod(ledger, 0600); err != nil {
		t.Fatal(err)
	}
	f.start()
}

func TestStorageFailureNeverReturnsPermission(t *testing.T) {
	f := makeFixture(t)
	d := f.register(1)
	b := f.batch("sequential")
	f.stage(b, d)
	f.action(b, "start", 204, d)
	c := claimFor(f.plan(d))
	f.s.mu.Lock()
	_ = f.s.storage.file.Close()
	f.s.mu.Unlock()
	f.call(d.path("claim"), d.token, c, nil, 503)
	f.call(d.path("claim"), d.token, c, nil, 503)
	if f.plan(d).State != "paused" || f.s.canBoot(inventory(2).MAC) {
		t.Fatal("controller continued after ledger failure")
	}
	if f.s.Close() == nil {
		t.Fatal("missing failure on close")
	}
	f.start()
	if f.plan(d).State != "paused" {
		t.Fatal("armed after storage recovery")
	}
}

func TestSwapsAndPendingReset(t *testing.T) {
	f := makeFixture(t)
	x, y := f.register(4), f.register(9)
	for round := 0; round < 2; round++ {
		batch := f.batch("seat")
		sel := f.selected(batch.ID, x, y)
		sel.Targets[0].Seat, sel.Targets[1].Seat = "A1", "A2"
		if round == 1 {
			sel.Targets[0].Seat, sel.Targets[1].Seat = "A2", "A1"
		}
		f.call("/v1/admin/stage", f.admin, sel, nil, 200)
		if round == 1 {
			f.call("/v1/admin/unstage", f.admin, f.selected(batch.ID, x), nil, 409)
			f.call("/v1/admin/unstage", f.admin, f.selected(batch.ID, x, y), nil, 204)
			row := f.dashboard().Machines[0]
			if row.Network.Address != "10.20.4.1/21" || row.Seat != "A-01" || row.BatchID != "" {
				t.Fatal("unstage lost original assignment")
			}
			break
		}
		f.action(batch, "start", 204, x, y)
		f.action(batch, "cancel", 204)
		for _, d := range []device{x, y} {
			f.device(d, "reset", 204)
		}
		x, y = f.register(4), f.register(9)
	}
}

func TestDemoIsLocalAndIsolated(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if _, _, err := Demo(ctx, "http://10.1.1.1", 3); err == nil {
		t.Fatal("demo leaked outside loopback")
	}
	if _, _, err := Demo(ctx, "http://127.0.0.1", maxMachines+1); err == nil {
		t.Fatal("too many machines")
	}
	s, admin, err := Demo(ctx, "http://127.0.0.1", 800)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.cancel()
	s.workers.Wait()
	f := &fixture{t: t, s: s, admin: admin, scope: model.Scope{Server: "https://hcb", Tid: key(12), SiteID: "east"}, h: s.Handler()}
	f.now.Store(time.Now().UnixMilli())
	s.now = f.now.Load
	file := filepath.Join(t.TempDir(), "demo.key")
	if WriteDemoToken(file, admin) != nil || WriteDemoToken(file, key(32)) == nil {
		t.Fatal("demo key overwrite protection")
	}
	if got, err := readKey(filepath.Dir(file), "demo.key"); err != nil || got != admin {
		t.Fatal("demo key permissions")
	}
	d := f.dashboard()
	if len(d.Machines) != 800 || !d.Demo || len(d.Images) != 2 {
		t.Fatal("missing demo data")
	}
	f.call("/v1/boot/register", key(32), inventory(1), nil, 405)
	f.call("/pxe/boot.ipxe", "", nil, nil, 404)
	spec := f.spec("sequential")
	spec.ImageID = d.Images[1].ID
	spec.Group = "239.192.0.1:8079"
	var b model.Batch
	f.call("/v1/admin/batches", admin, spec, &b, 200)
	row := d.Machines[0]
	dev := device{id: row.MachineID, inv: row.Inventory}
	f.stage(b, dev)
	f.action(b, "start", 204, dev)
	f.action(b, "send", 409)
	f.advance(time.Second)
	f.action(b, "pause", 204)
	f.advance(3 * time.Second)
	if s.db.batches[b.ID].StreamBytes != 0 {
		t.Fatal("paused stream advanced")
	}
	f.action(b, "resume", 204)
	for i := 0; i < 32; i++ {
		f.advance(time.Second)
	}
	result := f.dashboard()
	if result.Machines[0].State != "done" || result.Batches[0].Stream != "sent" || result.Batches[0].State != "completed" {
		t.Fatal("simulation did not complete")
	}
	f.device(dev, "reset", 204)
	f.advance(4 * time.Second)
	if f.dashboard().Machines[0].State != "pending" {
		t.Fatal("reset simulation did not restart")
	}
}

func TestStreamFallbackAndExpiry(t *testing.T) {
	f := makeFixture(t)
	// A nonexistent interface causes local fallback without sending a datagram.
	f.s.cfg.Interface = "hcb-test-no-such-network"
	spec := f.spec("dhcp")
	spec.Group = "239.192.0.1:8053"
	var b, other model.Batch
	f.call("/v1/admin/batches", f.admin, spec, &b, 200)
	f.call("/v1/admin/batches", f.admin, spec, &other, 200)
	a, c, x := f.register(1), f.register(2), f.register(3)
	f.stage(b, a, c)
	f.stage(other, x)
	f.action(b, "start", 204, a, c)
	f.action(other, "start", 409, x)
	if f.plan(a).Image.StreamID != b.ID {
		t.Fatal("missing stream")
	}
	f.call(a.path("report"), a.token, model.Report{BatchID: b.ID, Phase: "joined"}, nil, 204)
	f.action(b, "send", 204)
	until := time.Now().Add(4 * time.Second)
	for f.plan(a).Image.Group != "" {
		if time.Now().After(until) {
			t.Fatal("multicast failure did not trigger HTTP fallback")
		}
		time.Sleep(10 * time.Millisecond)
	}
	f.action(other, "start", 204, x)
	f.advance(time.Second * 301)
	f.action(other, "cancel", 204)
	f.action(b, "cancel", 204)
	if f.s.waitStream(context.Background(), b.ID) == nil {
		t.Fatal("cancel did not stop stream")
	}
}

func BenchmarkDashboard800(b *testing.B) {
	s, secret, err := Demo(context.Background(), "http://127.0.0.1:8090", 800)
	if err != nil {
		b.Fatal(err)
	}
	defer s.Close()
	s.cancel()
	s.workers.Wait()
	h := s.Handler()
	req := httptest.NewRequest("GET", "/v1/admin/state", nil)
	req.Header.Set("Authorization", "Bearer "+secret)
	sample := httptest.NewRecorder()
	h.ServeHTTP(sample, req)
	var value model.Dashboard
	if json.Unmarshal(sample.Body.Bytes(), &value) != nil || len(value.Machines) != 800 {
		b.Fatal("invalid snapshot")
	}
	for _, mode := range []string{"full", "sameRevision", "conditional"} {
		b.Run(mode, func(b *testing.B) {
			r := req.Clone(context.Background())
			if mode == "conditional" {
				r.Header.Set("If-None-Match", sample.Header().Get("ETag"))
			}
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				if mode == "full" {
					s.cache.rev = 0
				}
				w := httptest.NewRecorder()
				h.ServeHTTP(w, r)
				if mode == "conditional" {
					if w.Code != 304 || w.Body.Len() != 0 {
						b.Fatal("expected no response body")
					}
				} else if !bytes.Equal(w.Body.Bytes(), sample.Body.Bytes()) {
					b.Fatal("snapshot changed")
				}
			}
		})
	}
}
