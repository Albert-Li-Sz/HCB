package main

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestOnlyOneUploadReservation(t *testing.T) {
	s := fixture(t)
	d, g := sample()
	r, w := io.Pipe()
	defer r.Close()
	defer w.Close()
	req := httptest.NewRequest("POST", "/v1/upload", r)
	req.ContentLength = g.Size
	req.Header.Set("Authorization", "Bearer "+s.token(g))
	done := make(chan int, 1)
	go func() { res := httptest.NewRecorder(); s.ServeHTTP(res, req); done <- res.Code }()
	if _, err := w.Write(d[:1]); err != nil {
		t.Fatal(err)
	}
	duplicate := s.send("/v1/upload", d, s.token(g)).Code
	if duplicate != 409 || s.reserved.Load() != g.Size {
		t.Error("duplicate allowed while reserved", duplicate)
	}
	w.Close()
	if code := <-done; code == 200 || s.reserved.Load() != 0 {
		t.Fatal(code)
	}
	if got := s.send("/v1/upload", d, s.token(g)).Code; got != 200 {
		t.Error("retry", got)
	}
}
func TestPanelLoginHasSourceLimit(t *testing.T) {
	s := fixture(t)
	if err := s.initPanel("https://relay.example"); err != nil {
		t.Fatal(err)
	}
	s.panel.enabled.Store(true)
	for n := 0; n < 15; n++ {
		req := httptest.NewRequest("GET", "/admin/login", nil)
		req.RemoteAddr = "192.0.2.3:1234"
		req.Header.Set("X-Forwarded-For", secret())
		res := httptest.NewRecorder()
		s.ServeHTTP(res, req)
		if n == 0 && res.Code != 303 {
			t.Fatal("legitimate login", res.Code)
		}
		if n == 14 && res.Code != 429 {
			t.Fatal("missing source quota", res.Code)
		}
	}
}

func TestUploadCapacityIsIsolated(t *testing.T) {
	for _, tc := range []struct {
		device  string
		size    int64
		allowed int
	}{{"desk", 1, 8}, {"desk", 16 << 20, 4}, {"", 1, 16}} {
		var u uploads
		var releases []func()
		for i := 0; i < tc.allowed; i++ {
			release, code := u.claim(grant{ID: fmt.Sprint(i), Device: tc.device, Size: tc.size}, "source")
			if code != 0 {
				t.Fatalf("claim %d: %d", i, code)
			}
			releases = append(releases, release)
		}
		if _, code := u.claim(grant{ID: "extra", Device: tc.device, Size: 1}, "source"); code != 429 {
			t.Fatal("limit", code)
		}
		release, code := u.claim(grant{ID: "extra", Device: "other", Size: 1}, "source")
		if code != 0 {
			t.Fatal("unrelated device", code)
		}
		release()
		for _, free := range releases {
			free()
		}
		if len(u.ids) != 0 || len(u.usage) != 0 {
			t.Fatal("leaked capacity")
		}
	}
}

func TestRelayTrustedSource(t *testing.T) {
	req := httptest.NewRequest("POST", "/v1/upload", nil)
	req.RemoteAddr = "10.1.2.3:80"
	req.Header.Set("X-Forwarded-For", "198.51.100.1, 192.0.2.3, 10.0.0.4")
	if sourceAddress(req, nil) != "10.1.2.3" {
		t.Fatal("forwarding enabled by default")
	}
	proxies, err := trustedProxies("10.0.0.0/8")
	if err != nil || sourceAddress(req, proxies) != "192.0.2.3" {
		t.Fatal("wrong hop", err)
	}
	if _, err = trustedProxies("0.0.0.0/0"); err == nil {
		t.Fatal("unrestricted proxy")
	}
}

func TestPanelQuotaKeepsAuthenticatedSession(t *testing.T) {
	s := fixture(t)
	if err := s.initPanel("https://relay.example"); err != nil {
		t.Fatal(err)
	}
	a := &s.panel
	a.enabled.Store(true)
	now := time.Now()
	live := secret()
	a.sessions[live] = authorization{until: now.Add(time.Minute)}
	a.consumed["expired"] = authorization{until: now.Add(-time.Minute)}
	state, _ := a.challenge(now)
	if _, ok := a.validState(state, now); !ok {
		t.Fatal("fresh state")
	}
	if _, ok := a.validState(state, now.Add(5*time.Minute)); ok {
		t.Fatal("expired state")
	}
	request := func(path string, n int, session bool) int {
		req := httptest.NewRequest("GET", "/admin/"+path, nil)
		req.RemoteAddr = fmt.Sprintf("192.0.2.%d:5000", n)
		if session {
			req.AddCookie(&http.Cookie{Name: "hcb_admin", Value: live})
		}
		res := httptest.NewRecorder()
		s.ServeHTTP(res, req)
		return res.Code
	}
	for i := 1; i <= 120; i++ {
		if request("login", i, false) != 303 {
			t.Fatal("admission", i)
		}
	}
	if request("login", 121, false) != 429 || len(a.returns) != 0 || len(a.consumed) != 0 || len(a.sessions) != 1 {
		t.Fatal("unauthenticated allocation")
	}
	if request("", 122, true) != 200 || request("login", 123, true) != 303 {
		t.Fatal("administrator locked out")
	}
	a.logins.until = now.Add(-time.Second)
	if request("login", 1, false) != 303 {
		t.Fatal("window not reset")
	}
}
