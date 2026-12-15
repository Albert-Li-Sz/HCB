package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPublicWebBoundary(t *testing.T) {
	s := &server{origin: "https://oj.example.org", key: []byte("private-test-key")}
	for _, tc := range []struct {
		method, path string
		code         int
		contains     string
	}{
		{"GET", "/", 200, "https://oj.example.org/manage/hcb-relay"},
		{"HEAD", "/", 200, ""},
		{"GET", "/relay-status.js", 200, "./healthz"},
		{"GET", "/healthz", 200, "true"},
		{"GET", "/v1/status", 403, "denied"},
		{"POST", "/v1/status", 403, "denied"},
		{"GET", "/other", 403, "denied"},
	} {
		w := httptest.NewRecorder()
		s.ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, nil))
		body := w.Body.String()
		if w.Code != tc.code || !strings.Contains(body, tc.contains) || strings.Contains(body, string(s.key)) ||
			strings.Contains(body, "/v1/status") || (tc.method == "HEAD" && body != "") {
			t.Errorf("%s %s returned %d or unexpected content", tc.method, tc.path, w.Code)
		}
		if tc.path == "/" && !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
			t.Error("missing Web policy")
		}
	}
	for _, raw := range []string{"javascript:alert(1)", "https://user:pw@oj.example.org", "https://example.org/?key=private", "http://local.server"} {
		if adminLink(raw) != "" {
			t.Errorf("unsafe link for %s", raw)
		}
	}
}
