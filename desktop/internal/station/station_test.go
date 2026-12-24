package station

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/Albert-Li-Sz/HCB/print-client/engine"
)

type memoryVault struct{ saved engine.Connection }

func (m *memoryVault) Load() (engine.Connection, error) { return m.saved, nil }
func (m *memoryVault) Save(c engine.Connection) error   { m.saved = c; return nil }
func (m *memoryVault) Delete() error                    { m.saved = engine.Connection{}; return nil }

type fakeSpooler struct {
	mu              sync.Mutex
	failed, missing bool
	calls           map[string][]engine.Job
}

func (f *fakeSpooler) List() ([]engine.SysPrinter, error) {
	if f.missing {
		return nil, errors.New("no driver")
	}
	return []engine.SysPrinter{{Name: "laser", Status: "idle", IsDefault: true}, {Name: "thermal", Status: "idle"}}, nil
}
func (f *fakeSpooler) Submit(p string, j engine.Job) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls[p] = append(f.calls[p], j)
	if f.failed {
		return errors.New("unknown result")
	}
	return nil
}

const documentID = "0123456789abcdef01234567.123456789abcdef012345678"
const ticketID = "balloon-0123456789abcdef01234567.222222222222222222222222"

type site struct {
	t                           *testing.T
	lock                        sync.Mutex
	counts                      map[string]int
	jobs                        []engine.Job
	fail                        string
	guarded, legacy, onlyTicket bool
	thermalOverride             *engine.Preference
}

func (h *site) count(path string) int { h.lock.Lock(); defer h.lock.Unlock(); return h.counts[path] }
func (h *site) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	h.lock.Lock()
	defer h.lock.Unlock()
	action := strings.TrimPrefix(req.URL.Path, "/xcpcio-print/abc/")
	token := "saved_token_private"
	if action == "pair" {
		token = "single_use_private"
	}
	if req.Header.Get("Authorization") != "Bearer "+token || req.Method != "POST" {
		h.t.Errorf("bad auth for %s", action)
		w.WriteHeader(401)
		return
	}
	var b struct {
		ID, Status, Printer string
		Printers            []engine.SysPrinter
		Slots               int
		Receipts            bool
	}
	if err := json.NewDecoder(req.Body).Decode(&b); err != nil {
		h.t.Error(err)
	}
	h.counts[action]++
	if h.fail == action && h.counts[action] == 1 {
		w.WriteHeader(503)
		return
	}
	encoder := json.NewEncoder(w)
	switch action {
	case "pair":
		encoder.Encode(map[string]string{"token": "saved_token_private"})
	case "heartbeat":
		if h.counts[action] == 1 && len(b.Printers) > 0 && b.Printers[0].Status != "paused" {
			h.t.Error("new station began accepting before operator approval")
		}
		receipt := engine.Preference{Enabled: true, Kind: "receipt"}
		receipt.Receipt.Width = 80
		receipt.Receipt.Mode = "escpos"
		if h.thermalOverride != nil {
			receipt = *h.thermalOverride
		}
		guard := 1
		if h.legacy {
			guard = 0
		}
		encoder.Encode(heart{Name: "A", Enabled: true, Guard: guard, PollMS: 3000, Preferences: map[string]engine.Preference{"laser": {Enabled: !h.onlyTicket}, "thermal": receipt}, Prefixes: []string{"A-"}, Contests: []string{"d/t"}})
	case "next":
		if !b.Receipts || h.onlyTicket && b.Slots != 0 {
			h.t.Error("invalid capacity", b)
		}
		// Intentionally redeliver identical claims on every poll.
		encoder.Encode(map[string]any{"jobs": h.jobs})
	case "start", "report":
		if b.ID != documentID && b.ID != ticketID {
			h.t.Errorf("truncated claim %s", b.ID)
		}
		if action == "start" && (b.ID == ticketID) != (b.Printer == "thermal") {
			h.t.Error("printer routing mismatch")
		}
		if action == "report" && b.Status != "printed" {
			h.t.Error("uncertain jobs must not be released")
		}
		encoder.Encode(map[string]bool{"ok": true})
	case "check":
		encoder.Encode(map[string]bool{"guarded": h.guarded})
	default:
		h.t.Errorf("unknown path %s", action)
		w.WriteHeader(404)
	}
}

type fixture struct {
	station  *Station
	vault    *memoryVault
	hw       *fakeSpooler
	db, code string
	t        *testing.T
}

func setup(t *testing.T, h *site) *fixture {
	t.Helper()
	h.t = t
	h.counts = map[string]int{}
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	raw, _ := json.Marshal(engine.Connection{URL: srv.URL, ID: "abc", Token: "single_use_private"})
	f := &fixture{t: t, vault: &memoryVault{}, hw: &fakeSpooler{calls: map[string][]engine.Job{}}, db: filepath.Join(t.TempDir(), "station.db"), code: "hcb-pair:" + base64.RawURLEncoding.EncodeToString(raw)}
	f.open()
	t.Cleanup(func() {
		if f.station != nil {
			f.station.Close()
		}
	})
	f.command("pair", f.code)
	if v := f.station.Snapshot(); !v.Paused || !v.Connected || v.StationID != "abc" || v.Revoked || h.count("next") != 0 || f.vault.saved.Token != "saved_token_private" {
		t.Fatal("invalid pairing state", v)
	}
	return f
}
func (f *fixture) open() {
	f.t.Helper()
	if f.station != nil {
		if err := f.station.Close(); err != nil {
			f.t.Fatal(err)
		}
	}
	var err error
	f.station, err = Open(f.db, f.vault, f.hw)
	if err != nil {
		f.t.Fatal(err)
	}
}
func (f *fixture) command(action, arg string) {
	f.t.Helper()
	if err := f.station.Command(context.Background(), action, arg); err != nil {
		f.t.Fatal(action, err)
	}
}
func (f *fixture) expect(state string, submits int) {
	f.t.Helper()
	v := f.station.Snapshot()
	if len(v.Jobs) != 1 || v.Jobs[0].State != state || len(f.hw.calls["laser"]) != submits {
		f.t.Fatalf("expected %s, %d calls, got %+v / %d", state, submits, v, len(f.hw.calls["laser"]))
	}
}
func TestScannerIndependentOfContest(t *testing.T) {
	hw := &fakeSpooler{}
	s, err := Open(filepath.Join(t.TempDir(), "scanner.db"), &memoryVault{}, hw)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	scan := func() View {
		if err := s.Command(context.Background(), "refresh", ""); err != nil {
			t.Fatal(err)
		}
		return s.Snapshot()
	}
	if v := scan(); v.Connected || len(v.Devices) != 2 || !v.Devices[0].IsDefault || v.Devices[0].Enabled {
		t.Fatalf("unpaired: %+v", v)
	}
	hw.missing = true
	if v := scan(); v.ScanError == "" || len(v.Devices) != 2 || v.Devices[0].Status != "offline" {
		t.Fatalf("scan failure: %+v", v)
	}
	hw.missing = false
	if v := scan(); v.ScanError != "" || v.Devices[0].Status != "idle" {
		t.Fatalf("recovery: %+v", v)
	}
}

func TestSystemPrinterDiscovery(t *testing.T) {
	expected := os.Getenv("HCB_EXPECT_PRINTER")
	if expected == "" {
		t.Skip("set HCB_EXPECT_PRINTER to check installed OS queues without printing")
	}
	s, err := Open(filepath.Join(t.TempDir(), "scanner.db"), &memoryVault{}, Native{})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err := s.Command(context.Background(), "refresh", ""); err != nil {
		t.Fatal(err)
	}
	v := s.Snapshot()
	if v.ScanError != "" || v.Connected {
		t.Fatal(v.ScanError, v.Connected)
	}
	got := map[string]bool{}
	for _, p := range v.Devices {
		t.Logf("%s %s default=%v jobs=%d", p.Name, p.Status, p.IsDefault, p.Queue)
		got[p.Name] = true
	}
	for _, name := range strings.Split(expected, ",") {
		if !got[name] {
			t.Errorf("missing OS queue %q", name)
		}
	}
}

func TestRescanNeverPullsANewJob(t *testing.T) {
	h := &site{}
	f := setup(t, h)
	f.command("resume", "")
	count := h.count("next")
	f.command("refresh", "")
	if count == 0 || h.count("next") != count {
		t.Fatal("manual refresh must only update printer information")
	}
	beats := h.count("heartbeat")
	f.station.handleError(revoked)
	f.command("refresh", "")
	if h.count("heartbeat") != beats || len(f.station.Snapshot().Devices) != 2 {
		t.Fatal("revoked worker must only scan the local queues")
	}
}

func TestConcurrentDocumentAndTicket(t *testing.T) {
	h := &site{jobs: []engine.Job{{ID: documentID, Title: "A-023", Lines: [][][2]string{{{"", "source_private"}}}}, {ID: ticketID, Kind: "receipt", Printer: "thermal", Receipt: &engine.Receipt{Width: 80, Mode: "driver"}}}}
	f := setup(t, h)
	f.command("resume", "")
	f.station.Poll(context.Background())
	if len(f.hw.calls["laser"]) != 1 || len(f.hw.calls["thermal"]) != 1 || len(f.station.Snapshot().Jobs) != 2 || h.count("start") != 2 || h.count("report") != 2 {
		t.Fatal("duplicate or lost job", f.station.Snapshot())
	}
	f.command("pause", "")
	f.open()
	f.station.Poll(context.Background())
	if !f.station.Snapshot().Paused || h.count("next") != 2 {
		t.Fatal("pause did not survive restart")
	}
	v, _ := json.Marshal(f.station.Snapshot())
	for _, suffix := range []string{"", "-shm", "-wal"} {
		data, err := os.ReadFile(f.db + suffix)
		if err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
		if bytes.Contains(data, []byte("_private")) || bytes.Contains(v, []byte("_private")) {
			t.Error("sensitive material in snapshot/journal")
		}
	}
	f.command("disconnect", "")
	if v := f.station.Snapshot(); v.Connected || len(v.Jobs) != 0 || f.vault.saved.Token != "" {
		t.Error("disconnect leaked data")
	}
}
func TestLostReportOnlyRetriesAcknowledgment(t *testing.T) {
	h := &site{jobs: []engine.Job{{ID: documentID}}, fail: "report"}
	f := setup(t, h)
	f.command("resume", "")
	f.expect("report", 1)
	f.open()
	f.hw.missing = true
	f.station.Poll(context.Background())
	f.expect("done", 1)
	if h.count("report") != 2 || h.count("start") != 1 || f.station.Snapshot().Notice == "" {
		t.Fatal("resubmitted instead of recovering")
	}
}
func TestAmbiguousStartAndDriverFailure(t *testing.T) {
	for _, failure := range []string{"start", "driver", "power"} {
		t.Run(failure, func(t *testing.T) {
			h := &site{jobs: []engine.Job{{ID: documentID}}, guarded: true, fail: failure}
			f := setup(t, h)
			submits := 0
			if failure == "driver" {
				f.hw.failed = true
				submits = 1
			}
			if failure == "power" {
				_, err := f.station.db.reserve(f.station.scope(), Record{ID: documentID, State: "dispatching"})
				if err != nil {
					t.Fatal(err)
				}
			} else {
				f.command("resume", "")
			}
			f.open()
			f.station.Poll(context.Background())
			f.expect("review", submits)
			h.lock.Lock()
			h.guarded = false
			h.lock.Unlock()
			f.station.Poll(context.Background())
			f.expect("settled", submits)
			if h.count("report") != 0 || h.count("start") > 1 {
				t.Fatal("blind retry")
			}
		})
	}
}
func TestSampleUsesConfirmedStationAndPaper(t *testing.T) {
	h := &site{}
	f := setup(t, h)
	v := f.station.Snapshot()
	if !v.CheckedSample {
		t.Fatal("missing checked sample capability")
	}
	selected := sampleSelection{StationID: v.StationID, Host: v.Host, Name: "thermal", Receipt: true, Width: 80, Mode: "escpos"}
	try := func(p sampleSelection) error {
		raw, err := json.Marshal(p)
		if err != nil {
			t.Fatal(err)
		}
		return f.station.Command(context.Background(), "sampleChecked", string(raw))
	}
	for _, field := range []string{"station", "host", "paper", "mode", "purpose"} {
		stale := selected
		switch field {
		case "station":
			stale.StationID = "old"
		case "host":
			stale.Host = "old.invalid"
		case "paper":
			stale.Width = 58
		case "mode":
			stale.Mode = "driver"
		case "purpose":
			stale.Receipt = false
		}
		if err := try(stale); err == nil || len(f.hw.calls) != 0 {
			t.Fatalf("accepted stale %s", field)
		}
	}
	// An administrator changes the same queue *after* the window showed
	// the confirmation. Check both before and after the next worker poll.
	changed := engine.Preference{Enabled: true, Kind: "receipt"}
	changed.Receipt.Width, changed.Receipt.Mode = 58, "driver"
	h.lock.Lock()
	h.thermalOverride = &changed
	h.lock.Unlock()
	if err := try(selected); err == nil || len(f.hw.calls) != 0 {
		t.Fatal("missed change at heartbeat")
	}
	f.station.Poll(context.Background())
	if err := try(selected); err == nil || len(f.hw.calls) != 0 {
		t.Fatal("used a stale confirmation after a poll")
	}
	selected.Width, selected.Mode = 58, "driver"
	if err := try(selected); err != nil {
		t.Fatal(err)
	}
	calls := f.hw.calls["thermal"]
	if len(calls) != 1 || calls[0].Receipt == nil || calls[0].Receipt.Width != 58 || calls[0].Receipt.Mode != "driver" || h.count("next") != 0 {
		t.Fatal("expected one confirmed test receipt without starting intake")
	}
}

func TestReceiptOnlyAndLocalTestPage(t *testing.T) {
	h := &site{onlyTicket: true, jobs: []engine.Job{{ID: ticketID, Kind: "receipt", Printer: "thermal", Receipt: &engine.Receipt{Mode: "escpos"}}}}
	f := setup(t, h)
	f.command("sample", "thermal")
	if f.hw.calls["thermal"][0].Receipt.Raw == "" || h.count("next") != 0 {
		t.Fatal("expected raw test ticket without new work")
	}
	f.command("resume", "")
	if len(f.hw.calls["thermal"]) != 2 || h.count("start") != 1 || h.count("report") != 1 {
		t.Fatal("ticket-only site")
	}
}
func TestPairTarget(t *testing.T) {
	for _, scheme := range []string{"http", "https"} {
		payload := []byte(`{"url":"` + scheme + `://[fd00::8]:8888/d/demo","token":"sensitive","id":"abc"}`)
		v, err := PairTarget("hcb-pair:" + base64.RawURLEncoding.EncodeToString(payload))
		if err != nil || v.Host != "[fd00::8]:8888" || v.PlainHTTP != (scheme == "http") {
			t.Fatalf("invalid pairing preview: %v", err)
		}
		view, _ := json.Marshal(v)
		if bytes.Contains(view, []byte("sensitive")) || bytes.Contains(view, []byte("/d/demo")) {
			t.Fatal("pairing preview exposed the token or path")
		}
	}
}

func TestRequiredGuardAndSecureExchange(t *testing.T) {
	h := &site{legacy: true}
	f := setup(t, h)
	if v := f.station.Snapshot(); v.Online || v.Notice == "" {
		t.Fatal("old site allowed")
	}
	if f.station.Command(context.Background(), "resume", "") == nil || h.count("next") != 0 {
		t.Fatal("unguarded resume")
	}
	if !f.station.Snapshot().PlainHTTP || !allowed(engine.Connection{URL: "http://192.168.2.3:8888/d/test", ID: "abc", Token: "test"}) {
		t.Fatal("HTTP pairing must retain the plaintext warning")
	}
	for _, raw := range []string{"hydro-print:xxx", "hcb-pair:xxx", "hcb-pair:" + base64.RawURLEncoding.EncodeToString([]byte(`{"url":"http://user@example.org","id":"abc","token":"test"}`))} {
		if _, err := exchange(context.Background(), raw); err == nil || errors.Is(err, offline) {
			t.Errorf("unsafe code reached network")
		}
	}
}

func TestSafeUpgrade(t *testing.T) {
	h := &site{jobs: []engine.Job{{ID: documentID}}, fail: "report"}
	f := setup(t, h)
	ctx := context.Background()
	f.command("resume", "")
	f.expect("report", 1)
	if err := f.station.Command(ctx, "stopForUpgrade", ""); err == nil {
		t.Fatal("service stopped while accepting jobs")
	}
	f.station.mu.Lock()
	f.station.view.Paused = true
	f.station.mu.Unlock()
	if err := f.station.Command(ctx, "stopForUpgrade", ""); err == nil {
		t.Fatal("service stopped with an outstanding print report")
	}
	f.station.Poll(ctx)
	f.expect("done", 1)
	f.command("stopForUpgrade", "")
	if err := f.station.Command(ctx, "resume", ""); err == nil {
		t.Fatal("service resumed during update")
	}
}
