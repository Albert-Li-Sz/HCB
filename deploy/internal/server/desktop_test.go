package server_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"hcb/deploy/internal/model"
	"hcb/deploy/internal/server"
)

// Run from the repository root with a freshly built Desktop worker:
//
//	tmp=$(mktemp -d)
//	(cd desktop && go build -o "$tmp/hcb-worker" .)
//	(cd deploy && HCB_DESKTOP_WORKER="$tmp/hcb-worker" go test ./internal/server -run '^TestDesktopHandoff$' -count=1)
//
// Both HTTP endpoints are ephemeral and loopback-only. Hydro is a fixture.
// The real controller runs in demo mode. No boot, disk or image access.
func TestDesktopHandoff(t *testing.T) {
	executable := os.Getenv("HCB_DESKTOP_WORKER")
	if executable == "" {
		t.Skip("set HCB_DESKTOP_WORKER to test Desktop ↔ Deploy over the native pipe")
	}
	if !filepath.IsAbs(executable) {
		t.Fatal("HCB_DESKTOP_WORKER must be an absolute path")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	const tid = "0123456789abcdef01234567"
	const siteID = "east"
	type fields = map[string]any
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		t.Fatal(err)
	}
	ticket := hex.EncodeToString(secret)
	const hydroBatch = "aabbccddeeff001122334455"
	const target = "PC-024843420001" // First computer in the two-machine demo.
	hydro := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(r.Header.Get("X-HCB-Desktop")) != 64 || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("unexpected Hydro request credentials")
		}
		w.Header().Set("Content-Type", "application/json")
		reply := func(v any) { _ = json.NewEncoder(w).Encode(v) }
		if r.URL.Path == "/d/main/hcb-desktop/device" {
			reply(fields{"code": "12345678", "expires": time.Now().Add(time.Minute).UnixMilli()})
			return
		}
		if r.URL.Path != "/d/main/contest/"+tid+"/workstations/lab" {
			t.Error("unexpected Hydro path")
			w.WriteHeader(404)
			return
		}
		if r.Method == http.MethodGet {
			if r.URL.Query().Get("siteId") != siteID || r.URL.Query().Get("view") != "authorization" {
				t.Error("missing site-specific permission check")
			}
			reply(fields{"siteId": siteID, "operator": 42, "siteRevision": 123456, "agentAreas": []string{"A"},
				"permissions": fields{"pair": true}})
			return
		}
		var cmd struct {
			Action, SiteID, PairArea, BatchID string
			Revision, SiteRevision, Minutes   int
			MachineIDs                        []string
		}
		if json.NewDecoder(r.Body).Decode(&cmd) != nil || cmd.SiteRevision != 123456 || cmd.SiteID != siteID {
			t.Error("incorrect Hydro scope")
		}
		if cmd.Action == "deploy-issue" && cmd.Revision == 2 && cmd.PairArea == "A" && cmd.Minutes == 30 &&
			len(cmd.MachineIDs) == 1 && cmd.MachineIDs[0] == target {
			reply(fields{"revision": 3, "batchId": hydroBatch, "tokens": []model.Invitation{{MachineID: target, Token: ticket}},
				"expiresAt": time.Now().Add(30 * time.Minute).UnixMilli()})
			return
		}
		if cmd.Action == "deploy-revoke" && cmd.Revision == 3 && cmd.BatchID == hydroBatch {
			reply(fields{"revision": 4})
			return
		}
		t.Error("unexpected Hydro operation")
		w.WriteHeader(400)
	}))
	defer hydro.Close()

	deploy := httptest.NewUnstartedServer(nil)
	base := "http://" + deploy.Listener.Addr().String()
	controller, admin, err := server.Demo(ctx, base, 2)
	if err != nil {
		deploy.Close()
		t.Fatal(err)
	}
	defer controller.Close()
	deploy.Config.Handler = controller.Handler()
	deploy.Start()
	defer deploy.Close()
	adminCall := func(route string, body, out any) {
		t.Helper()
		method := http.MethodGet
		var raw []byte
		if body != nil {
			method = http.MethodPost
			raw, _ = json.Marshal(body)
		}
		req, err := http.NewRequestWithContext(ctx, method, base+"/v1/admin/"+route, bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+admin)
		req.Header.Set("Content-Type", "application/json")
		r, err := deploy.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer r.Body.Close()
		if r.StatusCode != 200 || json.NewDecoder(r.Body).Decode(out) != nil {
			t.Fatalf("admin request %s failed (%d)", route, r.StatusCode)
		}
	}
	var dashboard model.Dashboard
	adminCall("state", nil, &dashboard)
	if !dashboard.Demo || len(dashboard.Machines) != 2 || len(dashboard.Images) == 0 {
		t.Fatal("expected two simulated machines")
	}
	scope := model.Scope{Tid: tid, SiteID: siteID, Server: hydro.URL + "/d/main"}
	var batch model.Batch
	adminCall("batches", model.BatchSpec{
		Scope: scope, Name: "一楼机房", Area: "A", ImageID: dashboard.Images[0].ID,
		Pool: model.Pool{Mode: "sequential", Start: "10.3.1.101", End: "10.3.1.102", Prefix: 24},
	}, &batch)
	var targets []model.Selection
	for _, m := range dashboard.Machines {
		targets = append(targets, model.Selection{MachineID: m.MachineID, Revision: m.Revision, Disk: m.Disks[0]})
	}
	var staged model.Summary
	adminCall("stage", fields{"batchId": batch.ID, "targets": targets}, &staged)
	var key struct{ Token string }
	adminCall("pair", fields{"server": scope.Server, "tid": tid, "siteId": siteID, "minutes": 30}, &key)

	child := exec.CommandContext(ctx, executable, "--desk")
	home := t.TempDir()
	child.Env = []string{"HOME=" + home, "APPDATA=" + home, "XDG_CONFIG_HOME=" + home}
	stdin, err := child.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := child.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = stdin.Close()
		if err := child.Wait(); err != nil {
			t.Error(err)
		}
	}()
	dec := json.NewDecoder(stdout)
	call := func(action string, body fields, out any) {
		t.Helper()
		in := fields{"path": tid, "siteId": siteID}
		if action == "start" {
			in = fields{"site": hydro.URL, "domain": "main"}
		} else if body != nil {
			in["body"] = body
		}
		b, _ := json.Marshal(in)
		if err := json.NewEncoder(stdin).Encode(fields{"Action": action, "Argument": string(b)}); err != nil {
			t.Fatal(err)
		}
		var reply struct {
			Data  json.RawMessage
			Error string
		}
		if err := dec.Decode(&reply); err != nil {
			t.Fatal(err)
		}
		for _, v := range []string{ticket, key.Token, admin} {
			if strings.Contains(string(reply.Data)+reply.Error, v) {
				t.Fatal("credential crossed the Desktop UI boundary")
			}
		}
		if reply.Error != "" || out != nil && json.Unmarshal(reply.Data, out) != nil {
			t.Fatalf("%s failed or returned the wrong response shape", action)
		}
	}
	call("start", nil, nil)
	call("labScope", nil, nil)
	var first struct {
		model.Summary
		Session string
	}
	call("labDeployConnect", fields{"origin": base, "operator": 42, "siteRevision": 123456, "token": key.Token}, &first)
	if first.Session == "" || len(first.Machines) != 2 || first.Machines[0].MachineID != target ||
		first.Machines[0].Network.Address != "10.3.1.101/24" || first.Machines[1].Network.Address != "10.3.1.102/24" {
		t.Fatal("Desktop lost the installation order, identity or sequential network plan")
	}
	var result struct {
		BatchID  string
		Accepted int
	}
	call("labDeployEnroll", fields{"session": first.Session, "revision": 2, "deployBatchId": batch.ID,
		"pairArea": "A", "minutes": 30, "targets": []fields{{"machineId": target, "revision": first.Machines[0].Revision}}}, &result)
	if result.BatchID != hydroBatch || result.Accepted != 1 {
		t.Fatal("missing acknowledgement")
	}
	check := func(expected string) {
		t.Helper()
		var list model.Summary
		call("labDeployList", fields{"session": first.Session}, &list)
		if len(list.Machines) != 2 || list.Machines[0].Enrollment != expected || list.Machines[1].Enrollment != "" {
			t.Fatal("unexpected enrollment scope")
		}
	}
	check("pending")
	var revoked struct{ Cleared bool }
	call("labDeployRevoke", fields{"session": first.Session, "revision": 3, "batchId": hydroBatch}, &revoked)
	if !revoked.Cleared {
		t.Fatal("controller did not confirm revocation")
	}
	check("")
	call("labDeployDisconnect", fields{"session": first.Session}, nil)
}
