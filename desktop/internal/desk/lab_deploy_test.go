package desk

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const (
	testDeployBatch   = "aaaabbbbccccddddeeeeffff"
	testHydroBatch    = "000011112222333344445555"
	testDeployMachine = "PC-001ABF000001"
)

func TestDeployOrigin(t *testing.T) {
	for _, raw := range []string{
		"file:///tmp/a", "http://deploy.example.org", "https://127.1", "https://host/", "https://[::ffff:127.0.0.1]", "http://[fc00::1]", "http://169.254.1.2",
		"http://192.0.2.1", "http://127.1", "https://user:secret@deploy.example", "https://deploy.example/path",
		"https://example.com//", "https://example.com?token", "https://example.com#fragment", "https://example.com:0",
		"https://example.com%2f@attacker", "https://bad\\name", "https://example.com:65536", "https://example.com:",
	} {
		if got := deployOrigin(raw, true); got != "" {
			t.Errorf("accepted %s as %s", raw, got)
		}
	}
	for _, raw := range []string{"https://deploy.example", "http://127.0.0.1:9000", "http://[::1]:9000"} {
		if got := deployOrigin(raw, false); got != raw {
			t.Errorf("rejected %s", raw)
		}
	}
	for _, raw := range []string{"http://192.168.2.54:9000", "http://10.0.1.2", "http://172.17.0.1", "http://hcb",
		"http://deploy.lan", "http://judge.internal", "http://host.local", "http://judge.home.arpa"} {
		if deployOrigin(raw, true) != raw || deployOrigin(raw, false) != "" {
			t.Errorf("missing isolated LAN opt-in for %s", raw)
		}
	}
}

func TestDeployLANPeer(t *testing.T) {
	for _, peer := range []string{"10.0.1.2:9443", "192.168.1.5:80", "127.0.0.1:80", "[::1]:8080", "172.16.3.2:80"} {
		if deployLANPeer(context.Background(), "tcp", peer, nil) != nil {
			t.Errorf("unexpected private peer rejection %s", peer)
		}
	}
	for _, peer := range []string{"", "hcb:80", "[fc00::10]:8080", "192.0.2.2:80", "169.254.5.2:80", "[::ffff:127.0.0.1]:80"} {
		if deployLANPeer(context.Background(), "tcp", peer, nil) == nil {
			t.Errorf("unexpected plain HTTP destination %s", peer)
		}
	}
}

// Two independent servers verify the boundary in both directions, including
// the rollback request when a controller acknowledgement is ambiguous.
type deployFixture struct {
	c                                          *client
	controller                                 *httptest.Server
	key, invite                                string
	fault                                      atomic.Value
	lists, issued, delivered, revoked, cleared atomic.Int32
}

func (f *deployFixture) faultIs(name string) bool { return f.fault.Load() == name }

func newDeployFixture(t *testing.T) *deployFixture {
	t.Helper()
	f := &deployFixture{key: strings.Repeat("c", 64), invite: strings.Repeat("a", 64)}
	f.fault.Store("")
	hydro := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-HCB-Desktop") != "hydro-proof" || r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" ||
			r.URL.Path != "/d/main/contest/"+labContest+"/workstations/lab" {
			t.Error("Hydro received the wrong route or credential")
		}
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet {
			if r.URL.Query().Get("siteId") != "east" || r.URL.Query().Get("view") != "authorization" {
				t.Error("authorization must include the site")
			}
			a := labAuthorization{Operator: 17, SiteID: "east", SiteRevision: 9, AgentAreas: []string{"A"},
				Permissions: labPermissions{Pair: !f.faultIs("permission")}}
			if f.faultIs("operator") {
				a.Operator++
			}
			if f.faultIs("site") {
				a.SiteRevision++
			}
			_ = json.NewEncoder(w).Encode(a)
			return
		}
		var q struct {
			Action, SiteID, PairArea, BatchID string
			Revision, SiteRevision, Minutes   int
			MachineIDs                        []string
		}
		if json.NewDecoder(r.Body).Decode(&q) != nil || q.SiteID != "east" || q.SiteRevision != 9 {
			t.Error("Hydro command without current site revision")
		}
		switch q.Action {
		case "deploy-issue":
			f.issued.Add(1)
			if q.Minutes != 30 || q.PairArea != "A" || q.Revision != 3 || !slices.Equal(q.MachineIDs, []string{testDeployMachine}) {
				t.Error("unexpected issue request")
			}
			id, invitation := testDeployMachine, f.invite
			if f.faultIs("wrongInvitation") {
				id = "PC-001ABF000002"
			}
			if f.faultIs("reusedBearer") {
				invitation = f.key
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"revision": 4, "batchId": testHydroBatch, "expiresAt": time.Now().Add(20 * time.Minute).UnixMilli(),
				"tokens": []deployInvitation{{MachineID: id, Token: invitation}},
			})
		case "deploy-revoke":
			f.revoked.Add(1)
			if q.BatchID != testHydroBatch || q.Revision != 4 {
				t.Error("revoke did not pin the returned Hydro batch")
			}
			if f.faultIs("rollback") {
				w.WriteHeader(409)
				_ = json.NewEncoder(w).Encode(map[string]string{"error": f.invite})
				return
			}
			_, _ = io.WriteString(w, `{"revision":5}`)
		default:
			t.Error("unexpected Hydro operation")
		}
	}))
	t.Cleanup(hydro.Close)
	c := &client{http: hydro.Client(), base: hydro.URL + "/d/main", secret: "hydro-proof"}
	f.c = c
	scope := deployScope{Server: c.base, TID: labContest, SiteID: "east"}
	f.controller = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+f.key || r.Header.Get("Cookie") != "" || r.Header.Get("X-HCB-Desktop") != "" ||
			r.Header.Get("Referer") != "" || strings.Contains(r.RequestURI, f.key) {
			t.Error("wrong Deploy credential or leaked unrelated Hydro information")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/desk/machines":
			f.lists.Add(1)
			query := r.URL.Query()
			if r.Method != http.MethodGet || query.Get("server") != c.base || query.Get("siteId") != "east" || query.Get("tid") != labContest {
				t.Error("list did not pin the Hydro domain, contest and site")
			}
			if f.faultIs("redirect") {
				http.Redirect(w, r, hydro.URL+"/discard", http.StatusTemporaryRedirect)
				return
			}
			if f.faultIs("wrongKey") {
				w.WriteHeader(401)
				_, _ = io.WriteString(w, f.key)
				return
			}
			b := deployBatch{deployScope: scope, ID: testDeployBatch, Name: "机房 A", Area: "A", State: "draft"}
			m := map[string]any{"machineId": testDeployMachine, "mac": "00:1a:bf:00:00:01", "state": "staged",
				"batchId": b.ID, "revision": 2, "token": "should-not-appear", "report": map[string]any{"phase": "joined"}}
			if f.faultIs("wrongSite") {
				b.SiteID = "west"
			}
			if f.faultIs("wrongServer") {
				b.Server += "2"
			}
			if f.faultIs("wrongMAC") {
				m["mac"] = "00:1a:bf:00:00:02"
			}
			if f.faultIs("started") {
				b.State = "active"
			}
			if f.faultIs("changed") {
				m["revision"] = 3
			}
			if f.faultIs("existing") {
				m["enrollBatchId"] = testHydroBatch
				m["enrollmentExpires"] = time.Now().Add(time.Hour).UnixMilli()
			}
			rows := []map[string]any{m}
			if f.faultIs("duplicate") {
				rows = append(rows, m)
			}
			if f.faultIs("capacity") || f.faultIs("zeroRam") {
				m["availableRam"], m["requiredRam"], m["ramShortfall"] = int64(4<<30), int64(6<<30), int64(2<<30)
				if f.faultIs("zeroRam") {
					m["availableRam"], m["ramShortfall"] = 0, m["requiredRam"]
				}
				plan := map[string]any{
					"bytesPerSecond": 32 << 20, "remainingBytes": int64(8 << 30), "seconds": 256,
					"machines": 1, "suggestedMachines": 0, "expiresAt": int64(1950000000000),
					"atRisk": true, "fallback": true, "key": "should-not-appear",
				}
				batch := map[string]any{
					"server": b.Server, "tid": b.TID, "siteId": b.SiteID, "id": b.ID, "area": b.Area,
					"state": b.State, "httpBytesPerSecond": 48 << 20, "httpPlan": plan,
				}
				_ = json.NewEncoder(w).Encode(map[string]any{
					"httpBytesPerSecond": 64 << 20, "batches": []any{batch}, "machines": rows,
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"batches": []deployBatch{b}, "machines": rows})
		case "/v1/desk/enroll":
			f.delivered.Add(1)
			var q struct {
				deployScope
				DeployBatchID, BatchID, PairArea string
				Revisions                        map[string]int64
				Tokens                           []deployInvitation
				ExpiresAt                        int64
			}
			if r.Method != http.MethodPost || json.NewDecoder(r.Body).Decode(&q) != nil || q.deployScope != scope ||
				q.DeployBatchID != testDeployBatch || q.BatchID != testHydroBatch || q.PairArea != "A" || q.ExpiresAt <= time.Now().UnixMilli() ||
				len(q.Revisions) != 1 || q.Revisions[testDeployMachine] != 2 || !slices.Equal(q.Tokens, []deployInvitation{{testDeployMachine, f.invite}}) {
				t.Error("incorrect Deploy enrollment")
			}
			if f.faultIs("badAck") || f.faultIs("rollback") {
				_, _ = io.WriteString(w, `{"accepted":["PC-001ABF000002"]}`)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string][]string{"accepted": {testDeployMachine}})
		case "/v1/desk/revoke":
			f.cleared.Add(1)
			var q struct {
				deployScope
				BatchID string
			}
			if r.Method != http.MethodPost || json.NewDecoder(r.Body).Decode(&q) != nil || q.deployScope != scope || q.BatchID != testHydroBatch {
				t.Error("wrong controller revocation")
			}
			if f.faultIs("offline") {
				w.WriteHeader(503)
				return
			}
			w.WriteHeader(204)
		default:
			t.Errorf("unexpected controller route %s", r.URL.Path)
		}
	}))
	t.Cleanup(f.controller.Close)
	t.Cleanup(c.lab.clear)
	if r := f.run(t, "labScope", nil); r.Error != "" {
		t.Fatal(r.Error)
	}
	return f
}

func (f *deployFixture) run(t *testing.T, action string, body any) response {
	t.Helper()
	raw, _ := json.Marshal(body)
	out := f.c.run(context.Background(), action, input{Path: labContest, SiteID: "east", Body: raw})
	for _, secret := range []string{f.key, f.invite, "hydro-proof", "should-not-appear"} {
		if strings.Contains(string(out.Data)+out.Error, secret) {
			t.Fatal("credential crossed the UI boundary")
		}
	}
	return out
}

func (f *deployFixture) connect(t *testing.T) response {
	t.Helper()
	return f.run(t, "labDeployConnect", map[string]any{
		"origin": f.controller.URL, "token": f.key, "siteRevision": 9, "operator": 17,
	})
}

func (f *deployFixture) enroll(t *testing.T) response {
	t.Helper()
	return f.run(t, "labDeployEnroll", map[string]any{
		"session": f.c.lab.scope.deploy.session, "revision": 3, "deployBatchId": testDeployBatch, "pairArea": "A",
		"minutes": 30, "targets": []map[string]any{{"machineId": testDeployMachine, "revision": 2}},
	})
}

func TestDeployEnrollmentAndRevocation(t *testing.T) {
	f := newDeployFixture(t)
	r := f.connect(t)
	if r.Error != "" || !strings.Contains(string(r.Data), testDeployMachine) || !strings.Contains(string(r.Data), f.controller.URL) {
		t.Fatalf("missing inventory %+v", r)
	}
	if r = f.enroll(t); r.Error != "" || !strings.Contains(string(r.Data), `"accepted":1`) || f.issued.Load() != 1 || f.delivered.Load() != 1 {
		t.Fatalf("handoff failed %+v", r)
	}
	d := f.c.lab.scope.deploy
	f.fault.Store("offline")
	r = f.run(t, "labDeployRevoke", map[string]any{"session": d.session, "batchId": testHydroBatch, "revision": 4})
	if r.Error != "" || string(r.Data) != `{"cleared":false}` || f.revoked.Load() != 1 || f.cleared.Load() != 1 {
		t.Fatalf("revocation was not independent of controller reachability %+v", r)
	}
	f.c.lab.clear()
	if d.token != "" {
		t.Fatal("bearer retained after exiting the lab")
	}
}

func TestDeployCapacityAndLegacyInventory(t *testing.T) {
	f := newDeployFixture(t)
	r := f.connect(t)
	if r.Error != "" || bytes.Contains(r.Data, []byte("httpPlan")) || bytes.Contains(r.Data, []byte("availableRam")) {
		t.Fatal("legacy inventory must not imply a measured memory limit or a network plan")
	}
	f.fault.Store("capacity")
	r = f.run(t, "labDeployList", map[string]string{"session": f.c.lab.scope.deploy.session})
	var state deploySummary
	if r.Error != "" || json.Unmarshal(r.Data, &state) != nil || len(state.Batches) != 1 || len(state.Machines) != 1 {
		t.Fatal("capacity inventory unavailable")
	}
	b, m := state.Batches[0], state.Machines[0]
	want := deployHTTPPlan{BytesPerSecond: 32 << 20, RemainingBytes: 8 << 30, Seconds: 256,
		Machines: 1, ExpiresAt: 1950000000000, AtRisk: true, Fallback: true}
	if state.HTTPBytesPerSecond != 64<<20 || b.HTTPBytesPerSecond != 48<<20 || b.HTTPPlan == nil || *b.HTTPPlan != want {
		t.Fatal("global budget, batch limit, effective rate or fallback deadline lost")
	}
	if m.AvailableRAM == nil || *m.AvailableRAM != 4<<30 || m.RequiredRAM != 6<<30 || m.RAMShortfall != 2<<30 {
		t.Fatal("missing per-machine memory measurements")
	}
	f.fault.Store("zeroRam")
	r = f.run(t, "labDeployList", map[string]string{"session": f.c.lab.scope.deploy.session})
	if r.Error != "" || !bytes.Contains(r.Data, []byte(`"availableRam":0`)) {
		t.Fatal("zero available memory is not a legacy client")
	}
}

func TestDeployRejectsInvalidCredentialsAndInventory(t *testing.T) {
	for _, fault := range []string{"wrongKey", "redirect", "duplicate", "wrongMAC", "wrongSite", "wrongServer", "permission", "operator", "site"} {
		t.Run(fault, func(t *testing.T) {
			f := newDeployFixture(t)
			f.fault.Store(fault)
			r := f.connect(t)
			if r.Error == "" || r.Code == 401 || f.c.lab.scope.deploy != nil {
				t.Fatalf("unsafe or unauthenticated connection %+v", r)
			}
			if (fault == "operator" || fault == "site" || fault == "permission") && f.lists.Load() != 0 {
				t.Error("contacted Deploy before authorizing operator")
			}
		})
	}
}

func TestDeployRevalidatesSelection(t *testing.T) {
	for _, fault := range []string{"permission", "operator", "site", "existing", "started", "changed"} {
		t.Run(fault, func(t *testing.T) {
			f := newDeployFixture(t)
			if r := f.connect(t); r.Error != "" {
				t.Fatal(r.Error)
			}
			f.fault.Store(fault)
			if r := f.enroll(t); r.Error == "" || f.issued.Load() != 0 {
				t.Fatalf("issued against a stale approval %+v", r)
			}
		})
	}
}

func TestDeployCompensatesFailedDelivery(t *testing.T) {
	for _, fault := range []string{"wrongInvitation", "reusedBearer", "badAck", "rollback"} {
		t.Run(fault, func(t *testing.T) {
			f := newDeployFixture(t)
			if r := f.connect(t); r.Error != "" {
				t.Fatal(r.Error)
			}
			f.fault.Store(fault)
			r := f.enroll(t)
			if r.Error == "" || f.revoked.Load() != 1 || (f.cleared.Load() == 0) != (fault == "rollback") ||
				(f.delivered.Load() == 0) != (fault == "wrongInvitation" || fault == "reusedBearer") || strings.Contains(r.Error, testHydroBatch) != (fault == "rollback") {
				t.Fatalf("failure did not identify remaining action %+v", r)
			}
		})
	}
}

func TestDeployDisconnectCannotClearLaterConnection(t *testing.T) {
	f := newDeployFixture(t)
	if r := f.connect(t); r.Error != "" {
		t.Fatal(r.Error)
	}
	old := f.c.lab.scope.deploy
	if r := f.connect(t); r.Error != "" {
		t.Fatal(r.Error)
	}
	current := f.c.lab.scope.deploy
	if r := f.run(t, "labDeployDisconnect", map[string]string{"session": old.session}); r.Code != 409 || current.token == "" || old.token != "" {
		t.Fatalf("old disconnect affected a new session %+v", r)
	}
	if r := f.run(t, "labDeployDisconnect", map[string]string{"session": current.session}); r.Error != "" || f.c.lab.scope.deploy != nil {
		t.Fatalf("disconnect failed %+v", r)
	}
}

func TestDeployRejectsInvalidBulkScopeBeforeIssuance(t *testing.T) {
	f := newDeployFixture(t)
	if r := f.connect(t); r.Error != "" {
		t.Fatal(r.Error)
	}
	type fields = map[string]any
	one := fields{"machineId": testDeployMachine, "revision": 2}
	for _, change := range []fields{
		{"targets": []fields{}}, {"targets": []fields{one, one}}, {"targets": make([]fields, 1001)},
		{"pairArea": "B"}, {"minutes": 0}, {"minutes": 181}, {"deployBatchId": testHydroBatch},
		{"session": "stale"}, {"siteId": "west"}, {"tokens": []string{"not from Hydro"}},
	} {
		cmd := fields{"session": f.c.lab.scope.deploy.session, "revision": 3, "deployBatchId": testDeployBatch,
			"pairArea": "A", "minutes": 30, "targets": []fields{one}}
		for name, value := range change {
			cmd[name] = value
		}
		if r := f.run(t, "labDeployEnroll", cmd); r.Error == "" || f.issued.Load() != 0 || f.delivered.Load() != 0 {
			t.Error("invalid selection resulted in an invitation")
		}
	}
}

func TestDeployInvitationsNeverReachGenericRendererAPI(t *testing.T) {
	const lab = "/contest/" + labContest + "/workstations/lab"
	secret := strings.Repeat("a", 64)
	var posts atomic.Int32
	hydro := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/d/main/hcb-desktop/device":
			_, _ = io.WriteString(w, `{"code":"12345678","expires":1950000000000}`)
		case r.Method == http.MethodGet && r.URL.Path == "/d/main"+lab:
			_, _ = io.WriteString(w, `{"revision":4,"deployBatches":[]}`)
		case r.Method == http.MethodPost && r.URL.Path == "/d/main"+lab:
			posts.Add(1)
			var cmd struct{ Action string }
			_ = json.NewDecoder(r.Body).Decode(&cmd)
			switch cmd.Action {
			case "deploy-revoke":
				_, _ = io.WriteString(w, `{"revision":5}`)
			case "logo":
				// A server bug must not turn a public request into a secret-bearing reply.
				_, _ = io.WriteString(w, `{"batchId":"`+testHydroBatch+`","toke\u006es":[{"machineId":"`+testDeployMachine+`","token":"`+secret+`"}]}`)
			default:
				t.Error("unexpected Hydro mutation")
			}
		default:
			t.Error("blocked request reached Hydro")
		}
	}))
	defer hydro.Close()
	var in, out bytes.Buffer
	write := func(action string, args map[string]any) {
		raw, _ := json.Marshal(args)
		_ = json.NewEncoder(&in).Encode(map[string]string{"Action": action, "Argument": string(raw)})
	}
	write("start", map[string]any{"site": hydro.URL, "domain": "main"})
	for _, path := range []string{lab, lab + "?siteId=east", lab + "/"} {
		write("api", map[string]any{"path": path, "deployIssue": true,
			"body": json.RawMessage(`{"a\u0063tion":"deploy-issue","Action":"other","siteId":"east"}`)})
	}
	write("api", map[string]any{"path": lab})
	write("api", map[string]any{"path": lab, "body": map[string]string{"action": "deploy-revoke"}})
	write("api", map[string]any{"path": lab, "body": map[string]string{"action": "logo"}})
	if err := Serve(context.Background(), &in, &out); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(out.String(), secret) || posts.Load() != 2 {
		t.Fatal("generic API exposed a credential or issued a grant")
	}
	dec := json.NewDecoder(&out)
	for i, want := range []int{0, 403, 403, 403, 0, 0, 403} {
		var reply response
		if dec.Decode(&reply) != nil || reply.Code != want || (want == 0 && reply.Error != "") {
			t.Fatalf("unexpected status in reply %d", i)
		}
		if i == 4 && string(reply.Data) != `{"revision":4,"deployBatches":[]}` || i == 5 && string(reply.Data) != `{"revision":5}` {
			t.Fatal("public lab reply changed")
		}
	}
}
