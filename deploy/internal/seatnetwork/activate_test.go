package seatnetwork

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"hcb/deploy/internal/model"
)

type clientFunc func(*http.Request) (*http.Response, error)

func (f clientFunc) Do(req *http.Request) (*http.Response, error) { return f(req) }

// A pair of independent local HTTP fixtures. All network operations are
// injected. The test machine's NIC, host files and privileged paths are never
// used by activate.
type fixture struct {
	service
	t                                        *testing.T
	req                                      request
	view                                     map[string]any
	offer                                    assignment
	activeAddress                            string
	verifyCalls, reserves, applies, confirms int
	loseConfirm, offline, disconnected       bool
	stage                                    func(*fixture)
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	p := fixturePlan()
	root := t.TempDir()
	if err := Stage(root, p, accountName); err != nil {
		t.Fatal(err)
	}
	r := request{RoomKey: strings.Repeat("4", 64), DeviceID: strings.Repeat("5", 24), Revision: strings.Repeat("6", 64), Seat: "A2-07", Guard: "ubuntu"}
	f := &fixture{
		t: t, req: r, service: service{root: root, config: fromPlan(p)},
		view: map[string]any{"id": r.DeviceID, "siteId": p.SiteID, "machineId": p.MachineID, "seat": r.Seat, "bindingRevision": r.Revision, "state": "waiting"},
		offer: assignment{MachineID: p.MachineID, BatchID: p.BatchID, Seat: r.Seat,
			Network: model.Network{Mode: "static", Address: "10.20.1.107/24", Gateway: "10.20.1.1", DNS: []string{"10.20.1.2"}}},
	}
	f.active = func(mac, address string) bool {
		return mac == p.MAC && !f.disconnected && (address == "" || address == f.activeAddress)
	}
	f.apply = func(ctx context.Context, got model.Plan) error {
		f.applies++
		if got.Network.Address != f.offer.Network.Address || got.MAC != f.MAC || got.MachineID != f.MachineID ||
			got.Seat != f.offer.Seat || !got.SeatNetwork || got.Server != p.Server || got.DeployURL != p.DeployURL ||
			got.Credential != "" || got.Token != "" || got.Disk.Name != "" || got.Image.URL != "" || got.Claim != "" {
			t.Error("incorrect plan supplied to network applicator")
		}
		f.activeAddress = got.Network.Address
		return nil
	}
	f.client = f.transport
	return f
}

func (f *fixture) transport(base, address string, roots *x509.CertPool) httpClient {
	return clientFunc(func(req *http.Request) (*http.Response, error) {
		t := f.t
		if req.Method != http.MethodPost || req.Header.Get("Content-Type") != "application/json" {
			t.Error("invalid request type")
		}
		body, err := io.ReadAll(req.Body)
		if err != nil || strings.Contains(string(body), f.req.RoomKey) || strings.Contains(string(body), f.Credential) {
			t.Error("invalid or sensitive body")
		}
		var data map[string]any
		if json.Unmarshal(body, &data) != nil || !strings.HasPrefix(req.URL.String(), base+"/") {
			t.Error("incorrect origin or payload")
		}
		out := httptest.NewRecorder()
		switch req.URL.String() {
		case f.Server + "/hcb-agent/room":
			if roots != nil {
				t.Error("Hydro inherited deployment trust")
			}
			f.verifyCalls++
			if req.Header.Get("X-HCB-Room") != f.req.RoomKey || req.Header.Get("Authorization") != "" ||
				req.Header.Get("Referer") != f.Server+"/" || data["observe"] != false || data["action"] != "status" ||
				data["siteId"] != f.SiteID || data["tid"] != f.Tid || data["os"] != "linux" ||
				data["guard"] != f.req.Guard || len(data) != 6 {
				t.Error("unsafe room status request")
			}
			if f.activeAddress == f.offer.Network.Address && f.activeAddress != "" && address != f.activeAddress {
				t.Error("room request did not use assigned source")
			}
			if f.stage != nil {
				f.stage(f)
			}
			_ = json.NewEncoder(out).Encode(f.view)
		case f.DeployURL + "/v1/boot/" + f.MachineID + "/seat", f.DeployURL + "/v1/boot/" + f.MachineID + "/seat/confirm":
			if roots != f.deployRoots {
				t.Error("wrong controller trust")
			}
			if f.offline {
				return nil, io.EOF
			}
			if req.Header.Get("Authorization") != "Bearer "+f.Credential || req.Header.Get("X-HCB-Room") != "" ||
				data["batchId"] != f.BatchID || data["seat"] != f.req.Seat {
				t.Error("unsafe deployment request")
			}
			if strings.HasSuffix(req.URL.Path, "/confirm") {
				f.confirms++
				if address != f.activeAddress || data["address"] != address || len(data) != 3 {
					t.Error("invalid confirmation or source address")
				}
				if f.loseConfirm {
					f.loseConfirm = false
					return nil, io.ErrUnexpectedEOF
				}
				out.WriteHeader(http.StatusNoContent)
			} else {
				f.reserves++
				if len(data) != 2 {
					t.Error("reservation included extra parameters")
				}
				_ = json.NewEncoder(out).Encode(f.offer)
			}
		default:
			t.Error("contacted unexpected endpoint")
			out.WriteHeader(404)
		}
		return out.Result(), nil
	})
}

func (f *fixture) expect(want result) {
	f.t.Helper()
	if got := f.activate(context.Background(), f.req); got != want {
		f.t.Fatalf("got %s, want %s", got, want)
	}
}

func TestConfirmLostRestartAndOfflineRecovery(t *testing.T) {
	f := newFixture(t)
	f.loseConfirm = true
	f.expect(failed)
	var rec receipt
	if err := readJSON(f.root, stateFile, &rec, 0600); err != nil || rec.Confirmed || rec.Address != f.activeAddress {
		t.Fatal("missing durable unconfirmed address", err)
	}
	c, err := load(f.root)
	if err != nil {
		t.Fatal(err)
	}
	f.config = c
	f.expect(ready)
	f.offline = true
	f.view["state"] = "opened"
	f.expect(ready)
	if f.reserves != 1 || f.applies != 1 || f.confirms != 2 || f.verifyCalls != 5 {
		t.Errorf("unexpected retry counts reserve=%d apply=%d confirm=%d status=%d", f.reserves, f.applies, f.confirms, f.verifyCalls)
	}
	if err := readJSON(f.root, stateFile, &rec, 0600); err != nil || !rec.Confirmed {
		t.Fatal("missing durable confirmation", err)
	}
	data, err := os.ReadFile(filepath.Join(f.root, stateFile))
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{f.req.RoomKey, f.req.Revision, f.Credential, f.req.DeviceID} {
		if strings.Contains(string(data), secret) {
			t.Fatal("sensitive data persisted")
		}
	}
	f.activeAddress = ""
	f.expect(denied)
	if f.applies != 1 {
		t.Fatal("moved an opened browser session")
	}
}

func TestRejectUnverifiedBinding(t *testing.T) {
	for key, value := range map[string]any{"id": "other", "machineId": "PC-02000000CC02", "siteId": "annex", "bindingRevision": "stale", "seat": "A2-08", "needsKiosk": true, "state": "opened"} {
		t.Run(key, func(t *testing.T) {
			f := newFixture(t)
			f.view[key] = value
			f.expect(denied)
			if f.reserves+f.applies+f.confirms != 0 {
				t.Fatal("unapproved operation")
			}
		})
	}
	for _, state := range []string{"pending", "revoked", "ended", "unbound", "unknown"} {
		t.Run(state, func(t *testing.T) {
			f := newFixture(t)
			f.view["state"] = state
			f.expect(denied)
			if f.reserves != 0 {
				t.Fatal("reserved before approval")
			}
		})
	}
}

func TestRejectWrongOrUnsafeAssignment(t *testing.T) {
	for name, change := range map[string]func(*assignment){
		"batch":     func(a *assignment) { a.BatchID = "wrong" },
		"machine":   func(a *assignment) { a.MachineID = "PC-02000000CC02" },
		"seat":      func(a *assignment) { a.Seat = "A2-09" },
		"mode":      func(a *assignment) { a.Network.Mode = "dhcp" },
		"public":    func(a *assignment) { a.Network.Address = "192.0.2.3/24"; a.Network.Gateway = "" },
		"gateway":   func(a *assignment) { a.Network.Address = "10.20.1.1/24" },
		"broadcast": func(a *assignment) { a.Network.Address = "10.20.1.255/24" },
		"dns":       func(a *assignment) { a.Network.DNS = []string{"10.20.1.107"} },
		"host":      func(a *assignment) { a.Network.HostIP = "10.20.1.107" },
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			change(&f.offer)
			f.expect(denied)
			if f.applies != 0 || f.confirms != 0 {
				t.Fatal("unsafe network change")
			}
		})
	}
}

func TestRevocationAndDisconnectedWorkstations(t *testing.T) {
	f := newFixture(t)
	f.disconnected = true
	f.expect(failed)
	if f.verifyCalls+f.reserves+f.applies+f.confirms != 0 {
		t.Fatal("contacted service without enrolled NIC")
	}

	for _, when := range []int{2, 3} {
		f := newFixture(t)
		f.stage = func(f *fixture) {
			if f.verifyCalls == when {
				f.view["state"] = "revoked"
			}
		}
		f.expect(denied)
		if f.reserves != 1 || f.applies != when-2 || f.confirms != 0 {
			t.Errorf("did not stop at revocation step %d", when)
		}
	}
	f = newFixture(t)
	f.apply = func(context.Context, model.Plan) error { return errors.New("conflict, rolled back") }
	f.expect(failed)
	f.apply = func(context.Context, model.Plan) error { return nil } // false success, address absent
	f.expect(failed)
	if f.confirms != 0 || f.reserves != 2 {
		t.Fatal("confirmed an inactive IP")
	}
	if _, err := os.Stat(filepath.Join(f.root, stateFile)); !os.IsNotExist(err) {
		t.Fatal("saved a failed apply")
	}
}

func TestRefuseRedirectsAndInvalidResponses(t *testing.T) {
	var visits atomic.Int64
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { visits.Add(1) }))
	defer target.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer redirect.Close()
	h := map[string]string{"X-HCB-Room": "local-only"}
	var out any
	if status := post(context.Background(), direct(redirect.URL, "127.0.0.1/8", nil), redirect.URL, h, nil, &out); status != denied || visits.Load() != 0 {
		t.Fatalf("redirect result %s visits=%d", status, visits.Load())
	}
	for _, tc := range []struct {
		code int
		body string
		want result
	}{
		{200, "{", denied}, {200, "{}{}", denied}, {200, strings.Repeat(" ", 8193) + "{}", denied},
		{204, "", denied}, {409, "", denied}, {429, "", failed}, {500, "", failed},
	} {
		client := clientFunc(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: tc.code, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
		})
		if got := post(context.Background(), client, "https://example.invalid", h, nil, &out); got != tc.want {
			t.Errorf("%d got %s want %s", tc.code, got, tc.want)
		}
	}
}

func TestReceiptIsScopedAndRequiresCleanNetwork(t *testing.T) {
	f := newFixture(t)
	f.expect(ready)
	rec, err := f.current(f.req.Seat)
	if err != nil || !rec.Confirmed {
		t.Fatal("missing current assignment")
	}
	if err := write(f.root, networkJournal, []byte("fixture pending rollback"), 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := f.current(f.req.Seat); err != nil || got.Confirmed {
		t.Fatal("ignored interrupted rollback")
	}
	if err := os.Remove(filepath.Join(f.root, networkJournal)); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*receipt){
		func(r *receipt) { r.BatchID = "old" },
		func(r *receipt) { r.MachineID = "PC-02000000CC02" },
		func(r *receipt) { r.Seat = "B-99" },
		func(r *receipt) { r.Address = "bad" },
	} {
		other := rec
		change(&other)
		if err := writeJSON(f.root, stateFile, other, 0600); err != nil {
			t.Fatal(err)
		}
		f.expect(denied)
	}
	if f.reserves != 1 || f.applies != 1 || f.confirms != 1 {
		t.Fatal("corrupt receipt triggered a new operation")
	}
}

func TestCorrectionUsesFreshAuthorizationAndAddress(t *testing.T) {
	f := newFixture(t)
	f.expect(ready)
	f.req.Seat = "A2-08"
	f.req.Revision = strings.Repeat("7", 64)
	f.offer.Seat = f.req.Seat
	f.offer.Network.Address = "10.20.1.108/24"
	f.expect(denied)
	f.view["seat"] = f.req.Seat
	f.view["bindingRevision"] = f.req.Revision
	f.view["state"] = "released"
	f.expect(ready)
	if f.reserves != 2 || f.applies != 2 || f.confirms != 2 || f.activeAddress != f.offer.Network.Address {
		t.Fatal("failed to switch following confirmed correction")
	}
}

func TestForbiddenHydroAndDeployAddresses(t *testing.T) {
	f := newFixture(t)
	for _, endpoint := range []*string{&f.Server, &f.DeployURL} {
		orig := *endpoint
		*endpoint = "https://10.20.1.107"
		if f.offer.valid(f.config, f.req.Seat) {
			t.Error("accepted server address")
		}
		*endpoint = orig
	}
}
