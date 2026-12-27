package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestRoomHandoffReceipt(t *testing.T) {
	scope := roomHandoffScope{Site: "https://oj.example.edu/d/lab", Contest: "68ea00000000000000000000",
		Device: "WKS-12", Seat: "A-01", BindingRevision: strings.Repeat("a", 64)}
	request, err := scope.request("https://oj.example.edu/d/lab/hcb-agent/room/entry#fixture")
	if err != nil {
		t.Fatal(err)
	}
	retry, err := scope.request(request.EntryURL)
	if err != nil || request.Operation != retry.Operation || request.Attempt == retry.Attempt {
		t.Fatal("retry must share the operation and require a fresh receipt")
	}
	scope.BindingRevision = strings.Repeat("b", 64)
	reassigned, err := scope.request(request.EntryURL)
	if err != nil || request.Operation == reassigned.Operation {
		t.Fatal("a new binding must get a different operation")
	}
	receipt, err := json.Marshal(roomHandoffReceipt{Version: 1, Operation: request.Operation, Attempt: request.Attempt,
		State: "contest-session-opened", WaitingSession: "session-1", ContestSession: "session-2"})
	if err != nil || !validRoomHandoffReceipt(receipt, request) || validRoomHandoffReceipt(receipt, retry) {
		t.Fatal("wrong attempt accepted or valid session receipt rejected")
	}
	for _, invalid := range []string{
		"", `{}`, `null`, string(receipt) + `{}`,
		strings.Replace(string(receipt), `"version":1`, `"version":1,"version":1`, 1),
		strings.Replace(string(receipt), `"version":1`, `"version":1,"extra":true`, 1),
		strings.Replace(string(receipt), "contest-session-opened", "accepted", 1),
		strings.Replace(string(receipt), "session-2", "SESSION-1", 1),
	} {
		if validRoomHandoffReceipt([]byte(invalid), request) {
			t.Fatalf("invalid receipt accepted: %q", invalid)
		}
	}
}

func TestRoomHandoffRequiresExplicitConfiguration(t *testing.T) {
	t.Setenv(roomHandoffEnv, "relative-program")
	const site = "https://oj.example.edu/d/lab"
	const tid = "68ea00000000000000000000"
	for _, test := range []struct{ flagSite, flagContest, normalized string }{
		{"", tid, site}, {site, "", site}, {"http://oj.example.edu", tid, "http://oj.example.edu"}, {site, tid, site},
	} {
		if helper, err := configuredRoomHandoff(test.flagSite, test.flagContest, test.normalized); helper != nil || err == nil {
			t.Fatal("invalid handoff configuration must fail closed")
		}
	}
	if err := os.Unsetenv(roomHandoffEnv); err != nil {
		t.Fatal(err)
	}
	if helper, err := configuredRoomHandoff(site, tid, site); helper != nil || err != nil {
		t.Fatal("a normal room must never enable the managed helper")
	}
}

func TestRoomHandoffRunsFixedLocalProtocol(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("local fake adapter uses a POSIX shell")
	}
	scope := roomHandoffScope{Site: "https://oj.example.edu/d/lab", Contest: "68ea00000000000000000000",
		Device: "WKS-12", Seat: "A-01", BindingRevision: strings.Repeat("a", 64)}
	request, err := scope.request(scope.Site + "/hcb-agent/room/entry#one-time-ticket-fixture")
	if err != nil {
		t.Fatal(err)
	}
	receipt, err := json.Marshal(roomHandoffReceipt{Version: 1, Operation: request.Operation, Attempt: request.Attempt,
		State: "contest-session-opened", WaitingSession: "waiting-1", ContestSession: "contest-2"})
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	helper := filepath.Join(dir, "school helper")
	installFake := func(script string) {
		t.Helper()
		if err := os.WriteFile(helper, []byte("#!/bin/sh\n"+script), 0700); err != nil {
			t.Fatal(err)
		}
	}
	installFake("[ \"$#\" -eq 0 ] || exit 3\n/bin/cat > request.json\nprintf '%s\\n' '" + string(receipt) + "'\n")
	if err := runRoomHandoff(context.Background(), helper, request); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "request.json"))
	var input roomHandoffRequest
	if err != nil || json.Unmarshal(raw, &input) != nil || input.EntryURL != request.EntryURL ||
		input.roomHandoffScope != scope || input.Action != "open-contest-session" || input.ExpiresAt <= time.Now().UnixMilli() {
		t.Fatal("the fixed request was not passed via stdin")
	}
	for _, script := range []string{
		"exit 0\n", "printf '%s\\n' '" + string(receipt) + "'\nexit 7\n",
		"printf '%s\\n' '" + strings.Repeat("a", roomHandoffMaxReceipt+1) + "'\n",
		"exec /bin/sleep 10\n",
	} {
		installFake(script)
		ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
		err := runRoomHandoff(ctx, helper, request)
		cancel()
		if err == nil {
			t.Fatal("a missing, failed, oversized or delayed receipt was accepted")
		}
	}
}

func TestRoomManagedHandoffNeverFallsBackToLocalLaunch(t *testing.T) {
	tid, id, seat := "68ea00000000000000000000", "WKS-12", "A-01"
	revision, proof, ticket := strings.Repeat("a", 64), strings.Repeat("b", 64), strings.Repeat("c", 64)
	ctx := context.Background()
	for _, outcome := range []string{"revision-missing", "helper-failure", "confirmed"} {
		t.Run(outcome, func(t *testing.T) {
			var binding atomic.Value
			binding.Store(revision)
			if outcome == "revision-missing" {
				binding.Store("")
			}
			srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body map[string]string
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body["tid"] != tid {
					t.Error("invalid room request", err)
				}
				_ = json.NewEncoder(w).Encode(roomReply{roomView: roomView{ID: id, Seat: seat, State: "released"},
					BindingRevision: binding.Load().(string), Ticket: ticket, Proof: proof})
			}))
			defer srv.Close()
			waiting := fakeWindow()
			dir := t.TempDir()
			helperCalls := 0
			allowWaiting := false
			c := &roomController{
				remote: roomRemote{api: &apiClient{base: srv.URL, http: srv.Client()}, tid: tid},
				proofs: roomProofFiles{proof: filepath.Join(dir, "proof"), marker: filepath.Join(dir, "marker"), tid: tid},
				out:    io.Discard, waiting: waiting, binding: revision, snapshot: roomView{ID: id, Seat: seat, State: "released", Online: true},
				launch: func(_ string, waiting bool) (roomWindow, error) {
					if !waiting || !allowWaiting {
						t.Fatal("unexpected local launch")
					}
					return fakeWindow(), nil
				},
				handoff: func(_ context.Context, request roomHandoffRequest) error {
					helperCalls++
					if request.Site != srv.URL || request.Device != id || request.Seat != seat || request.BindingRevision != revision ||
						request.EntryURL != fmt.Sprintf("%s/hcb-agent/room/entry#%s", srv.URL, ticket) {
						t.Fatal("handoff escaped the current site/device/seat binding")
					}
					if outcome == "helper-failure" {
						return errors.New("invalid adapter receipt")
					}
					return nil
				},
			}
			c.snapshot.State = "waiting"
			if err := c.enter(ctx); err == nil || helperCalls != 0 {
				t.Fatal("handoff attempted without a release")
			}
			c.snapshot.State = "released"
			err := c.enter(ctx)
			if outcome == "confirmed" {
				if err != nil || c.enter(ctx) != nil || helperCalls != 1 {
					t.Fatal("valid handoff not accepted idempotently", err)
				}
				c.poll(ctx)
				if windowRunning(waiting) || c.managed.BindingRevision != revision {
					t.Fatal("confirmed handoff was not retained and waiting window released")
				}
				c.portal, err = newRoomPortal("127.0.0.1:31234", c)
				if err != nil {
					t.Fatal(err)
				}
				allowWaiting = true
				binding.Store(strings.Repeat("d", 64))
				c.poll(ctx)
				if c.managed.BindingRevision != "" || !windowRunning(c.waiting) {
					t.Fatal("same-seat rebinding must discard the old handoff receipt")
				}
			} else if err == nil || !windowRunning(waiting) || c.managed.BindingRevision != "" ||
				(outcome == "revision-missing" && helperCalls != 0) || (outcome == "helper-failure" && helperCalls != 1) {
				t.Fatal("invalid handoff did not remain on the waiting screen", err)
			}
			if c.proofs.current() != "" || c.contest != nil {
				t.Fatal("managed handoff stored local contest proof or opened a local contest window")
			}
		})
	}
}
