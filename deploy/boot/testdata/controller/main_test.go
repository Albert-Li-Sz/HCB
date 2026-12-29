package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestGuestRoom(t *testing.T) {
	file := filepath.Join(t.TempDir(), "release-ready")
	room := fixture(file)
	ask := func(key, action, seat string, code int, state string) map[string]any {
		t.Helper()
		body, _ := json.Marshal(map[string]string{
			"tid": strings.Repeat("b", 24), "siteId": "lab", "action": action, "seat": seat,
		})
		req := httptest.NewRequest(http.MethodPost, "/hcb-agent/room", strings.NewReader(string(body)))
		req.Header.Set("X-HCB-Room", key)
		rr := httptest.NewRecorder()
		room.ServeHTTP(rr, req)
		if rr.Code != code {
			t.Fatalf("unexpected %s response: %d", action, rr.Code)
		}
		var reply map[string]any
		if code == 200 {
			if json.Unmarshal(rr.Body.Bytes(), &reply) != nil || reply["state"] != state {
				t.Fatalf("wanted %s after %s", state, action)
			}
			if action != "enter" && (reply["ticket"] != nil || reply["proof"] != nil) {
				t.Fatal("unexpected ticket outside entry")
			}
		}
		return reply
	}
	confirm := func(ticket string, code int) {
		t.Helper()
		rr := httptest.NewRecorder()
		room.ServeHTTP(rr, httptest.NewRequest(http.MethodPost, "/received", strings.NewReader(ticket)))
		if rr.Code != code {
			t.Fatalf("unexpected browser receipt code %d", rr.Code)
		}
	}
	ask("machine", "status", "", 403, "")
	ask("machine", "register", "", 200, "unbound")
	ask("another", "bind", "A-01", 403, "")
	ask("machine", "bind", "A-02", 409, "")
	wait := ask("machine", "bind", "A-01", 200, "waiting")
	if wait["canBind"] != false || wait["seat"] != "A-01" {
		t.Fatal("seat did not bind")
	}
	ask("machine", "enter", "", 403, "")
	if err := os.WriteFile(file, nil, 0600); err != nil {
		t.Fatal(err)
	}
	ask("machine", "status", "", 200, "released")
	confirm(strings.Repeat("d", 64), 403)
	entry := ask("machine", "enter", "", 200, "released")
	if entry["bindingRevision"] != wait["bindingRevision"] {
		t.Fatal("binding changed during entry")
	}
	confirm("wrong", 403)
	ticket := entry["ticket"].(string)
	confirm(ticket, 204)
	confirm(ticket, 403)
	ask("machine", "enter", "", 403, "")
	ask("machine", "status", "", 200, "opened")
}
