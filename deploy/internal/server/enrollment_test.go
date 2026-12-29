package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"hcb/deploy/internal/model"
)

func TestAtomicHandoffAndCrashRecovery(t *testing.T) {
	f := makeFixture(t)
	a, c := f.register(7), f.register(8)
	b := f.batch("seat-dynamic")
	f.stage(b, c, a)
	f.action(b, "start", 409, a, c)
	desk := f.pair()
	issue := f.enrollment(b, a, c)
	good := issue.Revisions[c.id]
	issue.Revisions[c.id]++
	f.call("/v1/desk/enroll", desk, issue, nil, 409)
	issue.Revisions[c.id] = good
	if f.dashboard().Machines[0].Enrollment != "" {
		t.Fatal("partial enrollment transaction")
	}
	issue.PairArea = "A1"
	f.call("/v1/desk/enroll", desk, issue, nil, 403)
	issue.PairArea = "A"
	issue.SiteID = "west"
	f.call("/v1/desk/enroll", desk, issue, nil, 403)
	issue.SiteID = b.SiteID
	issue.Tokens[1].Token = issue.Tokens[0].Token
	f.call("/v1/desk/enroll", desk, issue, nil, 409)
	issue.Tokens[1].Token = key(32)
	var received struct{ Accepted []string }
	f.call("/v1/desk/enroll", desk, issue, &received, 200)
	if len(received.Accepted) != 2 {
		t.Fatal("missing accepted ids")
	}
	f.call("/v1/desk/enroll", desk, issue, nil, 409)
	f.call("/v1/desk/revoke", desk, revocation{Scope: b.Scope, BatchID: issue.BatchID}, nil, 204)
	f.call("/v1/desk/revoke", desk, revocation{Scope: b.Scope, BatchID: issue.BatchID}, nil, 204)
	f.action(b, "start", 409, a, c)
	issue = f.enrollment(b, a, c)
	f.call("/v1/desk/enroll", desk, issue, nil, 200)
	f.action(b, "start", 204, a, c)
	old := f.plan(a)
	if !old.SeatNetwork || old.Network.Mode != "dhcp" || old.Seat != "" {
		t.Fatal("unexpected pre-seat configuration")
	}
	f.restart()
	if f.plan(a).State != "paused" {
		t.Fatal("a restart resumed an erase grant without operator intervention")
	}
	f.call(a.path("claim"), a.token, claimFor(old), nil, 409)
	f.action(b, "resume", 204)
	plan := f.plan(a)
	claim := claimFor(plan)
	const n = 32
	responses := make(chan *http.Response, n)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			responses <- f.request(a.path("claim"), a.token, claim).Result()
		}()
	}
	wg.Wait()
	close(responses)
	var allowed model.Plan
	count := 0
	for r := range responses {
		if r.StatusCode == 200 {
			count++
			if err := json.NewDecoder(r.Body).Decode(&allowed); err != nil {
				t.Fatal(err)
			}
		} else if r.StatusCode != 409 {
			t.Fatalf("unexpected claim status %d", r.StatusCode)
		}
		_ = r.Body.Close()
	}
	if count != 1 || allowed.Token != issue.Tokens[0].Token || allowed.Credential == allowed.Token || allowed.ExpiresAt != issue.ExpiresAt {
		t.Fatal("claim was not exactly once")
	}
	if f.plan(a).State != "installing" {
		t.Fatal("expected to hide used claim")
	}
	for _, where := range []struct{ path, auth string }{{"/v1/admin/state", f.admin}, {"/v1/admin/export", f.admin}, {deskPath(b.Scope), desk}} {
		body := f.call(where.path, where.auth, nil, nil, 200).Body.Bytes()
		checkSecrets(t, body, f.admin, a.token, desk, allowed.Credential, allowed.Token, issue.Tokens[1].Token, plan.Claim)
	}
	// Simulate an abrupt process exit: close descriptors without a compact.
	f.s.cancel()
	f.s.workers.Wait()
	f.s.dispose()
	ledger, err := os.ReadFile(filepath.Join(f.cfg.Data, journalName))
	if err != nil {
		t.Fatal(err)
	}
	checkSecrets(t, ledger, f.admin, a.token, desk, allowed.Credential, allowed.Token, issue.Tokens[1].Token, plan.Claim, a.id, a.inv.Disks[0].Serial)
	f.start()
	f.call(a.path("claim"), a.token, claim, nil, 409)
	if f.s.canBoot(a.inv.MAC) {
		t.Fatal("crashed server replayed authorization")
	}
	f.call(a.path("report"), allowed.Credential, model.Report{BatchID: b.ID, Phase: "ready", IP: "10.20.0.100"}, nil, 204)
	f.action(b, "resume", 204)
	second := f.claim(c)
	if second.Token != issue.Tokens[1].Token {
		t.Fatal("recovery lost pending invitation")
	}
}
func checkSecrets(t *testing.T, b []byte, deny ...string) {
	t.Helper()
	for _, s := range deny {
		if s == "" || bytes.Contains(b, []byte(s)) {
			t.Fatal("unexpected plaintext credential or private record")
		}
	}
}

func TestSeatAddressTwoPhaseAndConflicts(t *testing.T) {
	f := makeFixture(t)
	a, c := f.register(22), f.register(11)
	b := f.batch("seat-dynamic")
	f.stage(b, a, c)
	f.call("/v1/desk/enroll", f.pair(), f.enrollment(b, a, c), nil, 200)
	f.action(b, "start", 204, a, c)
	x, y := f.claim(a), f.claim(c)
	req := seatRequest{BatchID: b.ID, Seat: "A1"}
	f.call(a.path("seat"), x.Credential, req, nil, 403)
	for _, entry := range []struct {
		d    device
		cred string
	}{{a, x.Credential}, {c, y.Credential}} {
		f.call(entry.d.path("report"), entry.cred, model.Report{BatchID: b.ID, Phase: "ready", IP: "10.20.0.100"}, nil, 204)
	}
	f.advance(time.Second)
	if f.dashboard().Batches[0].State != "completed" {
		t.Fatal("batch did not complete")
	}
	f.call(a.path("seat"), a.token, req, nil, 401)
	f.call(a.path("seat"), y.Credential, req, nil, 401)
	f.call(a.path("seat"), x.Credential, seatRequest{BatchID: b.ID, Seat: "B1"}, nil, 409)
	var assigned struct {
		Network model.Network
		Seat    string
	}
	f.call(a.path("seat"), x.Credential, req, &assigned, 200)
	if assigned.Network.Address != "10.20.4.1/21" || assigned.Seat != "A-01" {
		t.Fatal("incorrect seat assignment")
	}
	f.call(a.path("seat"), x.Credential, req, nil, 200)
	f.call(c.path("seat"), y.Credential, req, nil, 409)
	f.restart()
	f.call(c.path("seat"), y.Credential, req, nil, 409)
	confirm := func(input seatRequest, ip string, status int) {
		t.Helper()
		f.call(a.path("seat/confirm"), x.Credential, input, nil, status, func(r *http.Request) { r.RemoteAddr = ip + ":9001" })
	}
	req.Address = assigned.Network.Address
	confirm(req, "10.20.0.100", 409)
	confirm(req, "10.20.4.1", 204)
	confirm(req, "10.20.4.1", 204)
	next := seatRequest{BatchID: b.ID, Seat: "A2"}
	f.call(a.path("seat"), x.Credential, next, nil, 200)
	f.call(c.path("seat"), y.Credential, next, nil, 409)
	req.Address = ""
	f.call(c.path("seat"), y.Credential, req, nil, 409)
	f.device(a, "reset", 409)
	next.Address = "10.20.4.2/21"
	confirm(next, "10.20.4.2", 204)
	f.call(c.path("seat"), y.Credential, req, nil, 200)
	m := f.dashboard().Machines[0]
	if m.Report.IP != "10.20.4.2" || m.Network.Address != "10.20.4.2/21" || m.Seat != "A-02" || m.RequestedIP != "" {
		t.Fatal("incomplete seat confirmation")
	}
}

func TestRetryExpiryAbandonAndReset(t *testing.T) {
	f := makeFixture(t)
	d := f.register(1)
	b := f.batch("dhcp")
	f.stage(b, d)
	f.action(b, "start", 204, d)
	before := claimFor(f.plan(d))
	failed := model.Report{Phase: "failed", BatchID: b.ID, Retryable: true, Message: "传输中断"}
	f.call(d.path("report"), d.token, failed, nil, 204)
	f.call(d.path("claim"), d.token, before, nil, 409)
	f.advance(3 * time.Minute)
	f.device(d, "retry", 409)
	if f.plan(d).State != "failed" {
		t.Fatal("missing failure state")
	}
	f.device(d, "retry", 204)
	f.call(d.path("claim"), d.token, before, nil, 409)
	p := f.claim(d)
	f.call(d.path("report"), d.token, failed, nil, 409)
	f.device(d, "abandon", 409)
	f.advance(11 * time.Minute)
	f.device(d, "abandon", 204)
	f.device(d, "retry", 409)
	f.call(d.path("report"), p.Credential, model.Report{BatchID: b.ID, Phase: "ready"}, nil, 401)
	f.device(d, "reset", 204)
	d = f.register(1)
	b = f.batch("keep")
	f.stage(b, d)
	f.action(b, "start", 204, d)
	failed.BatchID = b.ID
	f.call(d.path("report"), d.token, failed, nil, 204)
	f.advance(16 * time.Minute)
	_ = f.plan(d)
	f.device(d, "retry", 409)
	f.device(d, "release", 204)
	oldRev := f.s.db.order
	d = f.register(1)
	if f.dashboard().Machines[0].Order <= oldRev || f.dashboard().Machines[0].Revision == 1 {
		t.Fatal("release allowed stale selections")
	}
	b = f.batch("dhcp")
	f.stage(b, d)
	f.action(b, "start", 204, d)
	f.advance(121 * time.Minute)
	if f.plan(d).State != "cancelled" {
		t.Fatal("expired approval")
	}
}
