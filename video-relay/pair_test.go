package main

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestPairing(t *testing.T) {
	t.Setenv("TMPDIR", t.TempDir())
	t.Setenv("HCB_RELAY_URL", "https://relay.example.org")
	t.Setenv("HCB_RELAY_INTERNAL_URL", "https://private.example.org")
	t.Setenv("HCB_RELAY_ORIGIN", "https://hydro.example.org")
	s := server{origin: "https://hydro.example.org", key: []byte("private")}
	claim := func(token, origin string) int {
		recorder := httptest.NewRecorder()
		s.ServeHTTP(recorder, httptest.NewRequest("POST", "/v1/pair", strings.NewReader(`{"token":"`+token+`","origin":"`+origin+`"}`)))
		if recorder.Code != 200 && strings.Contains(recorder.Body.String(), "private") {
			t.Fatal("credential disclosed")
		}
		return recorder.Code
	}
	token, err := newPairing(time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if claim(token, "https://other.example.org") != 403 || claim(token+"x", s.origin) != 403 || claim(token, s.origin) != 200 || claim(token, s.origin) != 403 {
		t.Fatal("expected site bound, single use token")
	}
	old, err := newPairing(time.Now().Add(-time.Hour))
	if err != nil || claim(old, s.origin) != 403 {
		t.Fatal("expiry")
	}
}
