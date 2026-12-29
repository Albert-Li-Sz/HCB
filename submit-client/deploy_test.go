package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const deployTestTid = "68ea00000000000000000000"
const deployTestMachine = "PC-001ABF000001"
const deployTestDevice = "a5d08fc6a1bf000000000011"

func testGrant(server string) deployGrant {
	return deployGrant{Server: server, Tid: deployTestTid, SiteID: "east", MachineID: deployTestMachine,
		Token: strings.Repeat("a", 64), Seat: "A1", ExpiresAt: time.Now().Add(time.Hour).UnixMilli()}
}

func writeGrant(t *testing.T, path string, grant deployGrant) {
	t.Helper()
	data, err := json.Marshal(grant)
	if err != nil {
		t.Fatal(err)
	}
	if err := atomicCopy(path, strings.NewReader(string(data)), 0600); err != nil {
		t.Fatal(err)
	}
}

func privateRoomDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if runtime.GOOS != "windows" {
		if err := os.Chmod(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestDeployScopeAndPermissions(t *testing.T) {
	const base = "https://hcb/d/east"
	path := filepath.Join(privateRoomDir(t), "deploy.json")
	remote := roomRemote{api: newClient(base), tid: deployTestTid, siteID: "east", key: strings.Repeat("b", 64)}
	load := func() roomEnrollment { return loadRoomEnrollment(path, remote) }
	if got := load(); got != (roomEnrollment{}) {
		t.Fatal("manual install unexpectedly attempted enrollment")
	}
	grant := testGrant(base + "/")
	writeGrant(t, path, grant)
	if got := load(); got.grant == nil || got.grant.Seat != "A-01" || got.grant.Server != base {
		t.Fatal("did not load normalized deployment")
	}
	for _, change := range []func(*deployGrant){
		func(g *deployGrant) { g.Server = "https://hcb/d/west" },
		func(g *deployGrant) { g.Server = "http://hcb/d/east" },
		func(g *deployGrant) { g.Tid = strings.Repeat("a", 24) },
		func(g *deployGrant) { g.SiteID = "west" },
	} {
		wrong := grant
		change(&wrong)
		writeGrant(t, path, wrong)
		if got := load(); got != (roomEnrollment{}) {
			t.Fatal("accepted an unrelated site, protocol or contest")
		}
	}
	for _, change := range []func(*deployGrant){
		func(g *deployGrant) { g.Server = "https://private@hcb/d/east" },
		func(g *deployGrant) { g.MachineID = "PC-001abf000001" },
		func(g *deployGrant) { g.Token = "wrong" },
		func(g *deployGrant) { g.Token = remote.key },
		func(g *deployGrant) { g.ExpiresAt = -1 },
		func(g *deployGrant) { g.SiteID = "" },
	} {
		invalid := grant
		change(&invalid)
		writeGrant(t, path, invalid)
		if got := load(); got.grant != nil || got.status != "invalid" {
			t.Fatal("accepted a malformed grant")
		}
	}
	for _, contents := range []string{"{", "{} {}", strings.Repeat("a", 4097)} {
		if err := os.WriteFile(path, []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
		if got := load(); got.grant != nil || got.status != "invalid" {
			t.Fatal("accepted malformed or oversized JSON")
		}
	}
	if runtime.GOOS == "windows" {
		return
	}
	writeGrant(t, path, grant)
	if err := os.Chmod(path, 0644); err != nil || load().grant != nil {
		t.Fatal("exposed enrollment file", err)
	}
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Dir(path), 0755); err != nil || load().grant != nil {
		t.Fatal("exposed profile", err)
	}
	if err := os.Chmod(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path, path+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path+".old", path); err != nil || load().grant != nil {
		t.Fatal("followed credential link", err)
	}
}

func TestDeployLANAndSeat(t *testing.T) {
	for _, test := range []struct {
		base string
		lan  bool
		ok   bool
	}{
		{"https://hcb/d/arena", false, true},
		{"http://127.0.0.1:3080/d/arena", false, true},
		{"http://10.42.0.1/d/arena", true, true},
		{"http://10.42.0.1/d/arena", false, false},
		{"http://hcb/d/arena", true, true},
		{"http://hcb/d/arena", false, false},
		{"http://hcb.school.lan/d/arena", true, true},
		{"http://example.org/d/arena", true, false},
		{"http://hcb:70000/d/arena", true, false},
		{"http://hcb/d/../../example", true, false},
		{"http://hcb/d/arena?fake=1", true, false},
		{"http://192.0.2.5", true, false},
		{"http://169.254.0.1", true, false},
	} {
		if deployHostAllowed(test.base, test.lan) != test.ok {
			t.Errorf("unexpected transport policy for %s, trusted=%t", test.base, test.lan)
		}
	}
	for input, want := range map[string]string{
		"a1": "A-01", "AA20": "AA-20", "A2-01": "A2-01", "A-05": "A-05",
		"A-1": "", "B0": "", "A00": "", "A-00": "", "A-9007199254740992": "", "A 1": "", "A1\n": "",
	} {
		if got := deploySeat(input); got != want {
			t.Errorf("seat %q produced %q, want %q", input, got, want)
		}
	}
}

func TestTrustedLANRequiresPrivatePeerAfterResolution(t *testing.T) {
	for address, ok := range map[string]bool{
		"192.168.1.1:8080": true, "127.0.0.1:4000": true, "172.20.1.2:443": true, "[::1]:80": true,
		"192.0.2.1:8080": false, "hcb:7777": false, "[2001:db8::1]:8080": false, "[::ffff:192.168.1.1]:8080": false,
		"[::ffff:127.0.0.1]:80": false, "[::1%eth0]:80": false,
	} {
		if (checkDeployPeer(context.Background(), "tcp", address, nil) == nil) != ok {
			t.Errorf("unexpected peer rule for %s", address)
		}
	}
	base := "http://hcb/d/arena"
	client := newClient(base)
	if client.configureLAN(config{Server: base}) != nil || client.trustedLAN {
		t.Fatal("changed a standalone installation")
	}
	if client.configureLAN(config{Server: base, TrustedLAN: true}) != nil || !client.trustedLAN {
		t.Fatal("did not enable private peer validation")
	}
	remote := roomRemote{api: client, key: strings.Repeat("b", 64), tid: deployTestTid, siteID: "east"}
	path := filepath.Join(privateRoomDir(t), "deploy.json")
	grant := testGrant(base)
	grant.TrustedLAN = true
	writeGrant(t, path, grant)
	if loadRoomEnrollment(path, remote).grant == nil {
		t.Fatal("authorized LAN grant rejected")
	}
	remote.api = newClient(base)
	if loadRoomEnrollment(path, remote).grant != nil {
		t.Fatal("LAN grant accepted without a restricted transport")
	}
}

type deployStep struct {
	action string
	grant  bool
	status int
	reply  roomReply
}

func deployedController(t *testing.T, steps []deployStep, expired bool) (*roomController, string) {
	t.Helper()
	key, token := strings.Repeat("b", 64), strings.Repeat("a", 64)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		index := int(calls.Add(1)) - 1
		if index >= len(steps) {
			t.Error("unexpected room request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		step := steps[index]
		data, err := io.ReadAll(r.Body)
		var body map[string]string
		if err != nil || json.Unmarshal(data, &body) != nil || body["action"] != step.action || body["siteId"] != "east" ||
			body["tid"] != deployTestTid || r.URL.String() != "/d/test/hcb-agent/room" || r.Header.Get("X-HCB-Room") != key ||
			strings.Contains(string(data), token) {
			t.Errorf("unexpected request at step %d", index)
		}
		header := r.Header.Get("X-HCB-Enrollment")
		if step.grant {
			if header != token || body["machineId"] != deployTestMachine || body["action"] != "register" || body["seat"] != "" {
				t.Errorf("incorrect registration at step %d", index)
			}
		} else if header != "" || body["machineId"] != "" {
			t.Errorf("reused a first-boot credential at step %d", index)
		}
		if step.status != 0 {
			http.Error(w, token, step.status)
			return
		}
		reply := step.reply
		reply.ID, reply.SiteID = deployTestDevice, "east"
		reply.Deployment, reply.SuggestedSeat, reply.Network = token, "X-11", "ready"
		_ = json.NewEncoder(w).Encode(reply)
	}))
	t.Cleanup(func() {
		server.Close()
		if int(calls.Load()) != len(steps) {
			t.Errorf("expected %d requests, got %d", len(steps), calls.Load())
		}
	})
	dir := privateRoomDir(t)
	path := filepath.Join(dir, "deploy.json")
	base := server.URL + "/d/test"
	grant := testGrant(base)
	if expired {
		grant.ExpiresAt = time.Now().Add(-time.Minute).UnixMilli()
	}
	writeGrant(t, path, grant)
	c := &roomController{
		remote:  roomRemote{api: newClient(base), key: key, tid: deployTestTid, siteID: "east"},
		proofs:  roomProofFiles{proof: filepath.Join(dir, "proof"), marker: filepath.Join(dir, "marker"), tid: deployTestTid + "/east"},
		waiting: fakeWindow(), out: io.Discard, snapshot: roomView{State: "pending"},
	}
	c.enrollment = loadRoomEnrollment(path, c.remote)
	if c.enrollment.grant == nil {
		t.Fatal("missing test deployment")
	}
	return c, path
}

func TestDeployRetryAndSeatConfirmation(t *testing.T) {
	ctx := context.Background()
	c, path := deployedController(t, []deployStep{
		{action: "register", grant: true, status: 503},
		{action: "register", grant: true, status: 423},
		{action: "register", grant: true, reply: roomReply{Enrolled: true, MachineID: deployTestMachine,
			roomView: roomView{State: "unbound"}}},
		{action: "status", reply: roomReply{roomView: roomView{State: "unbound", CanBind: true, PairArea: "B"}}},
		{action: "status", reply: roomReply{roomView: roomView{State: "unbound", CanBind: true, PairArea: "A"}}},
		{action: "bind", reply: roomReply{roomView: roomView{State: "waiting", Seat: "A-01"}}},
		{action: "status", reply: roomReply{roomView: roomView{State: "unbound", CanBind: true}}},
	}, false)
	for step, status := range []string{"", "closed", "", "", ""} {
		c.poll(ctx)
		view := c.view()
		if view.Deployment != status || view.Network != "" || view.Online != (step >= 2) {
			t.Fatalf("incorrect approval state at step %d", step)
		}
		if raw, err := json.Marshal(view); err != nil || strings.Contains(string(raw), strings.Repeat("a", 64)) ||
			strings.Contains(string(raw), deployTestMachine) || strings.Contains(string(raw), c.remote.key) {
			t.Fatal("local status leaked deployment or room credentials")
		}
		if step < 4 && view.SuggestedSeat != "" {
			t.Fatal("suggested a seat outside the approval window or restricted area")
		}
		if _, err := os.Stat(path); (step < 2 && err != nil) || (step >= 2 && !os.IsNotExist(err)) {
			t.Fatal("grant was retired at the wrong time")
		}
	}
	if c.enrollment.grant != nil || c.view().SuggestedSeat != "A-01" || c.view().Seat != "" {
		t.Fatal("approval did not permit an explicit seat confirmation")
	}
	if got, err := c.bind(ctx, "A-01", ""); err != nil || got.Seat != "A-01" {
		t.Fatal("failed to bind approved device", err)
	}
	c.poll(ctx)
	if c.view().SuggestedSeat != "" {
		t.Fatal("stale seat suggestion after unbinding")
	}
}

func TestDeployManualApprovalFallback(t *testing.T) {
	for _, test := range []struct {
		name string
		code int
	}{
		{"expired", -1}, {"legacy", 0}, {"denied", 403}, {"conflict", 409},
	} {
		t.Run(test.name, func(t *testing.T) {
			pending := roomReply{roomView: roomView{State: "pending"}}
			var steps []deployStep
			if test.code >= 0 {
				steps = append(steps, deployStep{action: "register", grant: true, status: test.code, reply: pending})
			}
			if test.code != 0 {
				steps = append(steps, deployStep{action: "register", reply: pending})
			}
			steps = append(steps, deployStep{action: "status", reply: roomReply{roomView: roomView{State: "unbound", CanBind: true}}})
			c, path := deployedController(t, steps, test.code == -1)
			ctx := context.Background()
			c.poll(ctx)
			if _, err := os.Stat(path); !os.IsNotExist(err) {
				t.Fatal("retained a rejected grant")
			}
			if view := c.view(); !view.Online || view.State != "pending" || view.Deployment == "" || view.SuggestedSeat != "" {
				t.Fatal("invalid manual approval fallback")
			}
			if _, err := c.bind(ctx, "A-01", ""); err == nil {
				t.Fatal("manual approval bypass")
			}
			c.poll(ctx)
			if view := c.view(); view.Deployment != "" || !view.CanBind || view.SuggestedSeat != "" {
				t.Fatal("manual approval did not clear guidance")
			}
		})
	}
}

func TestDeployAckAndReplacement(t *testing.T) {
	c, path := deployedController(t, []deployStep{
		{action: "register", grant: true, reply: roomReply{Enrolled: true, MachineID: "PC-001ABF000002", roomView: roomView{State: "released"}}},
		{action: "register", grant: true, reply: roomReply{Enrolled: true, MachineID: deployTestMachine, roomView: roomView{State: "unbound", CanBind: true, ReplacementOnly: true}}},
	}, false)
	c.poll(context.Background())
	if _, err := os.Stat(path); err != nil || c.registered || c.view().Online || c.view().Deployment != "mismatch" {
		t.Fatal("accepted a response for a different machine")
	}
	updated := testGrant(c.remote.api.base)
	updated.Token = strings.Repeat("c", 64)
	writeGrant(t, path, updated)
	c.poll(context.Background())
	if current := loadRoomEnrollment(path, c.remote); current.grant == nil || current.grant.Token != updated.Token ||
		c.view().SuggestedSeat != "" || !c.view().ReplacementOnly {
		t.Fatal("consumed the operator's replacement, or prefilled a spare seat")
	}
}

func TestDeployManualRegistrationRetries(t *testing.T) {
	c, _ := deployedController(t, []deployStep{
		{action: "register", grant: true, status: 403},
		{action: "register", status: 403},
		{action: "register", reply: roomReply{roomView: roomView{State: "pending"}}},
	}, false)
	c.poll(context.Background())
	if view := c.view(); c.registered || view.Online || view.Deployment != "denied" {
		t.Fatal("did not explain a closed or unapproved registration")
	}
	c.poll(context.Background())
	if view := c.view(); !c.registered || !view.Online || view.Deployment != "manual" || view.CanBind {
		t.Fatal("did not resume ordinary registration after pairing opened")
	}
}

func TestRoomLogoRefreshKeepsAuthorization(t *testing.T) {
	c := roomController{remote: roomRemote{api: newClient("https://hcb/d/test")}}
	reply := roomReply{roomView: roomView{State: "waiting", Online: true, Logo: "/badge.png"}}
	first := c.accept(reply)
	c.logoBytes = []byte("cached")
	reply.Now = 10
	if next := c.accept(reply); next.LogoVersion != first.LogoVersion || next.Now != 10 || c.logoBytes == nil {
		t.Fatal("unchanged emblem lost its cache or server clock")
	}
	c.offline(errors.New("offline"))
	if c.logoBytes != nil || c.logoURL != "" || c.view().Logo != "" {
		t.Fatal("offline transition retained the old emblem")
	}
	if next := c.accept(reply); next.LogoVersion != first.LogoVersion || next.LogoVersion == "" {
		t.Fatal("reconnect lost the emblem")
	}
	for _, bad := range []string{"//bad/logo", "https://bad/logo", "/logo#fragment"} {
		reply.Logo = bad
		if next := c.accept(reply); next.LogoVersion != "" || next.Logo != "" {
			t.Error("accepted off-site or invalid logo")
		}
	}
}
