package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
)

type fakeRoomWindow struct {
	done chan struct{}
	once sync.Once
}

func fakeWindow() *fakeRoomWindow               { return &fakeRoomWindow{done: make(chan struct{})} }
func (w *fakeRoomWindow) Done() <-chan struct{} { return w.done }
func (w *fakeRoomWindow) Close() error          { w.once.Do(func() { close(w.done) }); return nil }

func TestRoomProtocolTransitions(t *testing.T) {
	const tid = "68ea00000000000000000000"
	key, proof, ticket := strings.Repeat("a", 64), strings.Repeat("b", 64), strings.Repeat("c", 64)
	var mu sync.Mutex
	phase, seat, outage := "unbound", "", false
	binding := strings.Repeat("d", 64)
	var actions []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.URL.Path == "/d/arena/hcb-agent" {
			if r.Header.Get("X-HCB-Agent") != proof || r.Header.Get("X-HCB-Room") != "" {
				t.Error("heartbeat mixed Agent and Room authorization")
			}
			io.WriteString(w, `{"active":true,"capture":false}`)
			return
		}
		if r.URL.Path != "/d/arena/hcb-agent/room" || r.Method != http.MethodPost ||
			r.Header.Get("X-HCB-Room") != key || r.Header.Get("X-HCB-Agent") != "" ||
			r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("unexpected room target or authorization")
		}
		var request map[string]string
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil ||
			request["tid"] != tid || request["os"] != runtime.GOOS || request["host"] != "fixture" {
			t.Error("invalid workstation protocol", err)
		}
		action := request["action"]
		actions = append(actions, action)
		if outage {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		if action == "bind" {
			seat, phase = request["seat"], "waiting"
		}
		reply := roomReply{roomView: roomView{State: phase, CanBind: phase == "unbound", ID: "WKS-12", Seat: seat,
			Title: "测试赛", English: "Fixture", TeamName: "本队", TeamEnglish: "Blue", School: "校名",
			Logo: "/logo.png", Now: 1700000000000, BeginAt: 1700000001000}, BindingRevision: binding}
		if action == "enter" {
			reply.Proof, reply.Ticket = proof, ticket
		}
		_ = json.NewEncoder(w).Encode(reply)
	}))
	defer srv.Close()
	mutate := func(job func()) { mu.Lock(); defer mu.Unlock(); job() }
	dir := t.TempDir()
	controller := &roomController{remote: roomRemote{api: newClient(srv.URL + "/d/arena"), tid: tid, key: key, host: "fixture"},
		proofs: roomProofFiles{proof: filepath.Join(dir, "agent.key"), marker: filepath.Join(dir, "room.owner"), tid: tid},
		out:    io.Discard, waiting: fakeWindow()}
	var launched []string
	controller.launch = func(target string, waiting bool) (roomWindow, error) {
		if !waiting {
			launched = append(launched, target)
		}
		return fakeWindow(), nil
	}
	controller.portal, _ = newRoomPortal("127.0.0.1:23456", controller)
	ctx := context.Background()
	controller.poll(ctx)
	wait, err := controller.bind(ctx, "A-01", "")
	if err != nil || wait.State != "waiting" || wait.Seat != "A-01" {
		t.Fatal(wait.State, err)
	}
	if err := controller.enter(ctx); err == nil {
		t.Fatal("entered before release")
	}
	mutate(func() { phase = "released" })
	controller.poll(ctx)
	if data, _ := json.Marshal(controller.view()); strings.Contains(string(data), key) || strings.Contains(string(data), proof) ||
		strings.Contains(string(data), ticket) || controller.view().Logo != "/logo" {
		t.Fatal("browser view exposed portal backend material")
	}
	for i := 0; i < 2; i++ {
		if err := controller.enter(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if got := controller.proofs.current(); got != proof || !reflect.DeepEqual(launched,
		[]string{srv.URL + "/d/arena/hcb-agent/room/entry#" + ticket}) {
		t.Fatal("managed credentials and browser launch were not scoped")
	}
	mutate(func() { outage = true })
	controller.poll(ctx)
	if view := controller.view(); view.Online || view.Seat != "" || view.TeamName != "" || !windowRunning(controller.contest) {
		t.Fatal("offline state disclosed old identity or interrupted contest")
	}
	mutate(func() { outage, binding = false, strings.Repeat("e", 64) })
	controller.poll(ctx)
	if windowRunning(controller.contest) || !windowRunning(controller.waiting) || controller.proofs.current() != "" {
		t.Fatal("same-seat replacement retained the previous entry")
	}
	mutate(func() { binding = strings.Repeat("f", 64) })
	if err := controller.enter(ctx); err == nil || len(launched) != 1 || controller.proofs.current() != "" {
		t.Fatal("binding changed during admission")
	}
	controller.poll(ctx)
	if err := controller.enter(ctx); err != nil {
		t.Fatal(err)
	}
	mutate(func() { phase = "revoked" })
	controller.poll(ctx)
	if windowRunning(controller.contest) || !windowRunning(controller.waiting) || controller.proofs.current() != "" {
		t.Fatal("revocation did not clear scoped entry")
	}
	mutate(func() {
		if !reflect.DeepEqual(actions, []string{"register", "bind", "status", "enter", "status", "status", "enter", "status", "enter", "status"}) {
			t.Errorf("unexpected registration and binding sequence: %v", actions)
		}
	})
}

func TestRoomDeviceIdentityAndProofOwnership(t *testing.T) {
	dir := t.TempDir()
	filename := filepath.Join(dir, "machine.key")
	const n = 8
	keys := make(chan string, n)
	errs := make(chan error, n)
	for i := 0; i < n; i++ {
		go func() {
			key, err := roomIdentity(filename)
			keys <- key
			errs <- err
		}()
	}
	identity := <-keys
	for i := 1; i < n; i++ {
		if key := <-keys; key != identity {
			t.Fatal("concurrent first run generated different machine identities")
		}
	}
	for i := 0; i < n; i++ {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
	file, err := os.Stat(filename)
	if err != nil || !roomSecretPattern.MatchString(identity) || (runtime.GOOS != "windows" && file.Mode().Perm() != 0600) {
		t.Fatal("invalid stored workstation identity", err)
	}
	files := roomProofFiles{proof: filepath.Join(dir, "proof"), marker: filepath.Join(dir, "owner"), tid: "one"}
	if err := files.save(strings.Repeat("a", 64)); err != nil {
		t.Fatal(err)
	}
	other := strings.Repeat("d", 64)
	if err := os.WriteFile(files.proof, []byte(other), 0600); err != nil {
		t.Fatal(err)
	}
	files.clear()
	if raw, _ := os.ReadFile(files.proof); string(raw) != other {
		t.Fatal("cleanup removed another authorization")
	}
	replacement := roomProofFiles{proof: files.proof, marker: files.marker, tid: files.tid}
	if err := replacement.save(strings.Repeat("e", 64)); err != nil {
		t.Fatal(err)
	}
	files.clearOwn()
	waiting := roomProofFiles{proof: files.proof, marker: files.marker, tid: files.tid}
	waiting.clearOwn()
	if files.current() != "" || replacement.current() == "" {
		t.Fatal("old controller accessed or removed a replacement grant")
	}
	replacement.clearOwn()
	for _, path := range []string{files.proof, files.marker} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatal("controller left an owned grant or marker on disk")
		}
	}
}

type portalFixture struct {
	bound, entered bool
}

func (f *portalFixture) view() roomView {
	return roomView{State: "waiting", Title: "Fixture", Online: true}
}
func (f *portalFixture) bind(_ context.Context, seat, _ string) (roomView, error) {
	f.bound = seat == "A-01"
	return f.view(), nil
}
func (f *portalFixture) enter(context.Context) error {
	f.entered = true
	return nil
}
func (_ *portalFixture) logo(context.Context, string) ([]byte, string) {
	return []byte{137, 80, 78, 71, 13, 10, 26, 10}, "image/png"
}

func TestRoomPortalUsesOneTimeBootstrapAndSameOrigin(t *testing.T) {
	fixture := new(portalFixture)
	srv := httptest.NewUnstartedServer(nil)
	portal, err := newRoomPortal(srv.Listener.Addr().String(), fixture)
	if err != nil {
		t.Fatal(err)
	}
	srv.Config.Handler = portal
	srv.Start()
	defer srv.Close()
	dest, err := portal.browserURL()
	if err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(dest)
	jar, _ := cookiejar.New(nil)
	cli := &http.Client{Jar: jar}
	do := func(method, path, body, origin, host string) (*http.Response, string) {
		t.Helper()
		req, err := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		if host != "" {
			req.Host = host
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", origin)
		res, err := cli.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		return res, string(raw)
	}
	body := `{"token":"` + u.Fragment + `"}`
	for _, tc := range []struct{ method, path, body, origin, host string }{
		{"GET", "/status", "", "", ""},
		{"GET", "/", "", "", "fixture.invalid"},
		{"POST", "/init", body, "http://fixture.invalid", ""},
		{"POST", "/init", body, "", ""},
	} {
		if res, _ := do(tc.method, tc.path, tc.body, tc.origin, tc.host); res.StatusCode != 403 {
			t.Fatal("accepted untrusted local request", tc.path, res.StatusCode)
		}
	}
	res, page := do("GET", "/", "", "", "")
	if res.StatusCode != 200 || !strings.Contains(res.Header.Get("Content-Security-Policy"), "frame-ancestors 'none'") ||
		strings.Contains(page, "__HCB_ROOM_CSP__") || strings.Contains(page, u.Fragment) {
		t.Fatal("unexpected candidate page response")
	}
	res, _ = do("POST", "/init", body, srv.URL, "")
	if res.StatusCode != 204 || len(res.Cookies()) != 1 || !res.Cookies()[0].HttpOnly || res.Cookies()[0].SameSite != http.SameSiteStrictMode {
		t.Fatal("local session cookie was not secured")
	}
	if res, _ := do("POST", "/init", body, srv.URL, ""); res.StatusCode != 403 {
		t.Fatal("reused consumed bootstrap token")
	}
	if res, _ := do("POST", "/bind", `{"seat":"A-1"}`, srv.URL, ""); res.StatusCode != 400 {
		t.Fatal("accepted incomplete seat")
	}
	if res, _ := do("POST", "/bind", `{"seat":"A-01"}`, srv.URL, ""); res.StatusCode != 200 || !fixture.bound {
		t.Fatal("valid local binding failed")
	}
	if res, _ := do("POST", "/enter", `{}`, srv.URL, ""); res.StatusCode != 204 || !fixture.entered {
		t.Fatal("local entry failed")
	}
	if res, content := do("GET", "/status", "", "", ""); res.StatusCode != 200 || !strings.Contains(content, `"online":true`) {
		t.Fatal("valid local session did not get status")
	}
	if _, err := portal.browserURL(); err != nil {
		t.Fatal(err)
	}
	if res, _ := do("GET", "/status", "", "", ""); res.StatusCode != 403 {
		t.Fatal("previous local session was not invalidated")
	}
}

func TestManualRoomEntryAndLogoURLs(t *testing.T) {
	const tid = "68ea00000000000000000000"
	base := "https://fixture.example/d/arena"
	args, err := parseArgs([]string{"room", "--tid", tid, "--server", base, "--browser", "fixture-browser"})
	if err != nil || args.action != "room" || args.tid != tid || args.server != base || args.browser != "fixture-browser" {
		t.Fatal("room command arguments were lost", err)
	}
	remote := roomRemote{api: newClient(base), tid: tid}
	ticket := strings.Repeat("f", 64)
	reply := roomReply{roomView: roomView{ManualLogin: true}, Ticket: ticket}
	if target, err := remote.contestURL(reply); err != nil || target != base+"/hcb-agent/room/entry#"+ticket {
		t.Fatal("manual entry must consume a workstation ticket before Hydro login", err)
	}
	if _, err := remote.contestURL(roomReply{roomView: roomView{ManualLogin: true}}); err == nil {
		t.Fatal("manual entry bypassed the workstation ticket")
	}
	if _, err := remote.contestURL(roomReply{Ticket: ticket}); err == nil {
		t.Fatal("automatic entry without an Agent grant")
	}
	for _, value := range []string{"//other.example/logo", "https://other.example/logo", "javascript:alert(1)", "/image.png#fragment"} {
		if parsed := sameSiteRoomLogo(base, value); parsed != "" {
			t.Fatal("unsafe logo path accepted", value)
		}
	}
	if got := sameSiteRoomLogo(base, "/hydro-logos/name.png"); got != "https://fixture.example/hydro-logos/name.png" {
		t.Fatal("valid site-relative logo not accepted")
	}
}
