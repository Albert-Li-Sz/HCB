package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestPanelStreamEncoding(t *testing.T) {
	// Exercise escaping, omitted labels, huge counter values, viewers and
	// publication ordering against the previous encoding/json response shape.
	type entry struct {
		Contest   string `json:"contest"`
		Device    string `json:"device"`
		Title     string `json:"title,omitempty"`
		Label     string `json:"label,omitempty"`
		Stream    string `json:"stream"`
		Listeners int64  `json:"viewers"`
		RX        uint64 `json:"rx"`
		TX        uint64 `json:"tx"`
	}
	a := &peer{contest: "甲", device: "A01", title: "</script> & \"\u2028\n", label: "一号机", stream: "screen"}
	b := &peer{contest: "甲", device: "A01", stream: "webcam"}
	c := &peer{contest: "B", device: "C01", stream: "screen"}
	viewer := &peer{parent: a}
	a.listeners.Store(1)
	a.rx.Store(^uint64(0))
	b.tx.Store(1 << 55)
	r := &router{peers: map[string]*peer{"c": c, "a": a, "b": b, "v": viewer}, viewers: 1}
	m := sampler{}
	check := func(want ...*peer) {
		t.Helper()
		rows := make([]entry, 0, len(want))
		for _, p := range want {
			rows = append(rows, entry{p.contest, p.device, p.title, p.label, p.stream, p.listeners.Load(), p.rx.Load(), p.tx.Load()})
		}
		expected, err := json.Marshal(map[string]any{"at": 42, "streams": rows})
		if err != nil {
			t.Fatal(err)
		}
		data, err := m.encode(map[string]any{"at": 42}, r.streams())
		if err != nil || !bytes.Equal(bytes.TrimSpace(data), expected) {
			t.Fatalf("unexpected panel JSON: %s, want %s, err %v", data, expected, err)
		}
	}
	check(c, a, b)
	a.tx.Add(4096)
	b.rx.Add(512)
	check(c, a, b)
	r.detachLocked("v", viewer, nil)
	check(c, a, b)
	r.detachLocked("a", a, nil)
	check(c, b)
	r.detachLocked("b", b, nil)
	r.detachLocked("c", c, nil)
	check()
}

func TestPanelRefreshPreservesPreviousSample(t *testing.T) {
	store, err := newStorage(t.TempDir(), "", 1)
	if err != nil {
		t.Fatal(err)
	}
	p := &peer{contest: "contest", device: "A01", stream: "webcam"}
	s := &server{storage: store, router: &router{peers: map[string]*peer{"p": p}}}
	data, err := s.snapshot()
	if err != nil {
		t.Fatal(err)
	}
	original := bytes.Clone(data)
	p.rx.Add(12345)
	if same, err := s.snapshot(); err != nil || !bytes.Equal(same, original) {
		t.Fatal("one-second sample window changed")
	}
	s.panel.metrics.last = time.Time{}
	fresh, err := s.snapshot()
	if err != nil || !bytes.Contains(fresh, []byte(`"rx":12345`)) || !bytes.Equal(data, original) {
		t.Fatal("stale sample or previous response mutated")
	}
}

func TestPanelReadersDuringPublisherDisconnect(t *testing.T) {
	r, publishers := venueRouter()
	start := make(chan struct{})
	done := make(chan struct{}, 2)
	for range 2 {
		go func() {
			defer func() { done <- struct{}{} }()
			var m sampler
			<-start
			for i := range 5 {
				rows := r.streams()
				if len(rows) < 800 || len(rows) > 1600 {
					t.Errorf("invalid roster size: %d", len(rows))
				}
				if _, err := m.encode(map[string]any{"at": i}, rows); err != nil {
					t.Error(err)
				}
			}
		}()
	}
	close(start)
	for i, p := range publishers {
		if i%2 == 0 {
			p.rx.Add(1200)
			continue
		}
		r.mu.Lock()
		r.detachLocked(fmt.Sprintf("%032x", i), p, nil)
		r.mu.Unlock()
	}
	<-done
	<-done
	rows := r.streams()
	if len(rows) != 800 {
		t.Fatalf("stale roster retained: %d", len(rows))
	}
	for _, row := range rows {
		if row.publisher.stream != "screen" {
			t.Fatal("a detached camera stream remained in the roster")
		}
	}
}

func TestPanelHandshake(t *testing.T) {
	store, err := newStorage(t.TempDir(), "", 1)
	if err != nil {
		t.Fatal(err)
	}
	origin := "https://oj.example.org"
	base := origin + "/relay"
	s := &server{origin: origin, key: []byte(strings.Repeat("k", 64)), storage: store, router: &router{peers: map[string]*peer{}}}
	if err = s.initPanel(base); err != nil {
		t.Fatal(err)
	}
	call := func(path, body, source string, cookie *http.Cookie) *httptest.ResponseRecorder {
		method := "GET"
		if body != "" {
			method = "POST"
		}
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if strings.HasPrefix(path, "/v1/") {
			req.Header.Set("Authorization", "Bearer "+string(s.key))
		}
		if cookie != nil {
			req.AddCookie(cookie)
		}
		if source != "" {
			req.Header.Set("Origin", source)
			req.Header.Set("X-HCB-Admin", "1")
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, req)
		if strings.Contains(w.Body.String(), string(s.key)) {
			t.Fatal("key leaked")
		}
		return w
	}
	for _, path := range []string{"/", "/admin/", "/admin/login", "/admin/admin.js"} {
		if w := call(path, "", "", nil); w.Code != 404 {
			t.Fatal(path, w.Code)
		}
	}
	if w := call("/v1/status", "{}", "", nil); w.Code != 200 {
		t.Fatal(w.Code)
	}
	if w := call("/admin/api", `{"action":"metrics"}`, origin, nil); w.Code != 401 {
		t.Fatal("unauthenticated access")
	}
	w := call("/admin/login", "", "", nil)
	challenge := w.Result().Cookies()[0]
	if !challenge.HttpOnly || !challenge.Secure || challenge.Path != "/relay/admin/" {
		t.Fatal("insecure challenge cookie")
	}
	loc, err := url.Parse(w.Header().Get("Location"))
	if err != nil || loc.Host != "oj.example.org" || len(loc.Query().Get("authorize")) != 24 {
		t.Fatal("bad redirect")
	}
	payload := fmt.Sprintf(`{"state":"%s","grant":"%s"}`, loc.Query().Get("state"), secret())
	w = call("/v1/authorize", payload, "", nil)
	var data struct{ Code string }
	if json.Unmarshal(w.Body.Bytes(), &data) != nil || !hexSecret.MatchString(data.Code) {
		t.Fatal("authorization not issued")
	}
	if call("/v1/authorize", payload, "", nil).Code != 403 {
		t.Fatal("state replay")
	}
	cb := "/admin/callback?code=" + data.Code
	if call(cb, "", "", nil).Code != 403 {
		t.Fatal("missing challenge")
	}
	w = call(cb, "", "", challenge)
	if w.Header().Get("Location") != base+"/admin/" || call(cb, "", "", challenge).Code != 403 {
		t.Fatal("bad one-time redirect")
	}
	session := w.Result().Cookies()[1]
	if call("/admin/", "", "", session).Code != 200 {
		t.Fatal("missing panel")
	}
	metrics := `{"action":"metrics"}`
	if call("/admin/api", metrics, "https://wrong.example", session).Code != 403 {
		t.Fatal("origin mismatch")
	}
	var revoked, loggedOut atomic.Bool
	hydro := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req panelRequest
		if r.URL.Path != "/hcb-relay/session" || !hexSecret.MatchString(r.Header.Get("X-HCB-Relay-Grant")) ||
			json.NewDecoder(r.Body).Decode(&req) != nil || revoked.Load() {
			bad(w, 403, "revoked")
			return
		}
		if req.Action == "logout" {
			loggedOut.Store(true)
		}
		respond(w, 200, map[string]bool{"ok": true})
	}))
	defer hydro.Close()
	s.origin = hydro.URL
	if call("/admin/api", metrics, origin, session).Code != 200 {
		t.Fatal("missing metrics")
	}
	revoked.Store(true)
	if call("/admin/api", metrics, origin, session).Code != 403 || call("/admin/api", `{"action":"token"}`, origin, session).Code != 403 {
		t.Fatal("revoked administrator still has access")
	}
	revoked.Store(false)
	if call("/admin/api", `{"action":"logout"}`, origin, session).Code != 200 || call("/admin/api", metrics, origin, session).Code != 401 {
		t.Fatal("logout")
	}
	if !loggedOut.Load() {
		t.Fatal("logout did not revoke Hydro grant")
	}
	s.origin = origin
	if err = s.initPanel(base); err != nil || !s.panel.enabled.Load() {
		t.Fatal("pair lost after restart")
	}
	s.key = []byte(strings.Repeat("j", 64))
	if err = s.initPanel(base); err != nil || s.panel.enabled.Load() {
		t.Fatal("key rotation retained session")
	}
}
func TestDestinationState(t *testing.T) {
	root := t.TempDir()
	tool := filepath.Join(root, "fixture")
	if err := os.WriteFile(tool, []byte("#!/bin/sh\nif [ \"$1\" = obscure ]; then cat >/dev/null; echo obscured; else test \"$1\" = --config && test -r \"$2\"; fi\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HCB_RELAY_RCLONE", tool)
	for _, kind := range []string{"ftp", "ftps", "smb", "s3"} {
		s, err := newStorage(t.TempDir(), "", 1)
		if err != nil {
			t.Fatal(err)
		}
		d := destination{Kind: kind, User: "alice", Password: "secret-key", Root: "bucket/relay", Host: "store.example", Port: 21}
		if kind == "s3" {
			d.Host = "https://s3.example"
			d.Port = 0
		}
		if err = s.configure(context.Background(), d, false); err != nil || s.target() != "" {
			t.Fatal("test changed config", err)
		}
		if err = s.configure(context.Background(), d, true); err != nil {
			t.Fatal(err)
		}
		if st, err := os.Stat(s.managedFile()); err != nil || st.Mode().Perm() != 0600 {
			t.Fatal("config must be private")
		}
		restored, err := newStorage(s.dir, "", 1)
		if err != nil || restored.target() != "hcb:bucket/relay" || restored.publicDestination().Password != "" {
			t.Fatal("unsafe persisted profile")
		}
		d.Root = "other"
		if s.configure(context.Background(), d, true) == nil {
			t.Fatal("backup retargeted")
		}
		for _, invalid := range []string{"../user", "bucket//test", "bucket\n[remote]", "/absolute", "x:remote"} {
			d.Root = invalid
			if d.validate() == nil {
				t.Fatal("unsafe root")
			}
		}
	}
}
func TestSameHostPairing(t *testing.T) {
	t.Setenv("HCB_RELAY_URL", "https://oj.example.org/relay")
	t.Setenv("HCB_RELAY_ORIGIN", "https://oj.example.org")
	t.Setenv("HCB_RELAY_INTERNAL_URL", "http://127.0.0.1:8189")
	token, err := newPairing(time.Now())
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(pairFile(token))
	t.Setenv("HCB_RELAY_URL", "https://other.example.org")
	if _, err = newPairing(time.Now()); err == nil {
		t.Fatal("accepted loopback outside same-host installation")
	}
}
