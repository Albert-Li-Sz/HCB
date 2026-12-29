package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func isolatedAgent(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	for _, name := range []string{"HOME", "XDG_CONFIG_HOME", "AppData", "APPDATA"} {
		t.Setenv(name, dir)
	}
}

func TestRoomProofScopeAfterReconfiguration(t *testing.T) {
	t.Setenv("HCB_SITE_ID", "")
	const base = "https://hcb/d/main"
	proof := strings.Repeat("a", 64)
	marker := deployTestTid + "/east:" + roomDigest(proof)
	cfg := config{Server: base, Tid: deployTestTid, SiteID: "east"}
	if !roomProofInScope(base, proof, marker, cfg) {
		t.Fatal("rejected a matching workstation")
	}
	for _, other := range []config{
		{Server: base, Tid: cfg.Tid, SiteID: "west"},
		{Server: base, Tid: strings.Repeat("b", 24), SiteID: cfg.SiteID},
		{Server: "https://hcb/d/another", Tid: cfg.Tid, SiteID: cfg.SiteID},
	} {
		if roomProofInScope(base, proof, marker, other) {
			t.Fatal("reused a stale room proof")
		}
	}
	t.Setenv("HCB_SITE_ID", "west")
	if roomProofInScope(base, proof, marker, cfg) || !roomProofInScope(base, strings.Repeat("c", 64), marker, cfg) {
		t.Fatal("site override or personal login did not isolate the previous room proof")
	}
}

func TestAgentProofScopeAndLogout(t *testing.T) {
	isolatedAgent(t)
	const tid = "1234567890abcdef12345678"
	proof := strings.Repeat("aa", 32)
	var calls atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-HCB-Agent") != proof || r.Header.Get("Cookie") != "" || r.Header.Get("Referer") == "" || strings.Contains(r.URL.String(), proof) {
			t.Error("unexpected agent credentials")
		}
		if r.URL.Path != "/d/domain/hcb-agent" || r.Method != "POST" {
			t.Error("wrong route")
		}
		var data map[string]string
		if err := json.NewDecoder(r.Body).Decode(&data); err != nil {
			t.Error(err)
		}
		calls.Add(1)
		switch data["action"] {
		case "poll":
			if data["tid"] != tid {
				t.Error("contest missing")
			}
			http.SetCookie(w, &http.Cookie{Name: "sid", Value: "other"})
			fmt.Fprintf(w, "{\"active\":true,\"account\":42,\"team\":9,\"tid\":%q}", tid)
		case "logout":
			fmt.Fprint(w, "{}")
		default:
			t.Error("unexpected agent action")
		}
	}))
	defer api.Close()
	c := newClient(api.URL + "/d/domain")
	key, err := agentFile(c.base)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(filepath.Dir(key), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(key, []byte(strings.Repeat("!", 64)), 0600); err != nil {
		t.Fatal(err)
	}
	if deviceKey(c.base) != "" {
		t.Fatal("corrupt proof accepted")
	}
	if err = atomicCopy(key, strings.NewReader(proof), 0600); err != nil {
		t.Fatal(err)
	}
	if deviceKey(c.base) != proof || deviceKey(api.URL+"/d/other") != "" {
		t.Fatal("wrong site scope")
	}
	state, err := c.handshake(deviceKey(c.base), "poll", tid)
	if err != nil || !state.Active || state.Tid != tid || state.Account != 42 || state.Team != 9 {
		t.Fatal("bad handshake", err)
	}
	var output strings.Builder
	if err = runAgent(c, options{action: "logout"}, &output); err != nil {
		t.Fatal(err)
	}
	if deviceKey(c.base) != "" || strings.Contains(output.String(), proof) {
		t.Error("failed to remove agent proof")
	}
	if err = runAgent(c, options{action: "logout"}, io.Discard); err != nil || calls.Load() != 2 {
		t.Error("logout should be idempotent")
	}
}

func TestAgentRejectsRedirectAndInvalidContest(t *testing.T) {
	isolatedAgent(t)
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("proof left the Hydro origin") }))
	defer target.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer redirect.Close()
	c := newClient(redirect.URL)
	proof := strings.Repeat("cd", 32)
	if _, err := c.handshake(proof, "start", ""); err == nil || strings.Contains(err.Error(), proof) {
		t.Fatal("redirect should be rejected without leaking proof")
	}
	if err := runAgent(c, options{action: "start", tid: "../unsafe"}, io.Discard); err == nil || !strings.Contains(err.Error(), "--tid") {
		t.Fatal("invalid contest accepted")
	}
}
