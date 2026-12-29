package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestSeatNetworkProtocol(t *testing.T) {
	request := seatNetworkRequest{RoomKey: strings.Repeat("a", 64), DeviceID: deployTestDevice, Guard: "ubuntu",
		BindingRevision: strings.Repeat("d", 64), Seat: "A-01"}
	for _, test := range []struct{ line, want string }{
		{"{\"state\":\"ready\"}\n", "ready"}, {"{\"state\":\"pending\"}\n", "pending"},
		{"{\"state\":\"denied\"}\n", "denied"}, {"{\"state\":\"unknown\"}\n", "failed"},
		{"{\"state\":\"ready\"}", "failed"}, {strings.Repeat(" ", 128) + "{\"state\":\"ready\"}\n", "failed"},
	} {
		var output bytes.Buffer
		rw := struct {
			io.Reader
			io.Writer
		}{strings.NewReader(test.line), &output}
		if got := exchangeSeatNetwork(rw, request); got != test.want {
			t.Errorf("unexpected seat service response %q", got)
		}
		var sent seatNetworkRequest
		if !bytes.HasSuffix(output.Bytes(), []byte("\n")) || json.Unmarshal(output.Bytes(), &sent) != nil || sent != request {
			t.Fatal("did not send the confirmed assignment")
		}
	}
}

func TestSeatNetworkVerifiesFreshConnectionBeforeEntry(t *testing.T) {
	ctx := context.Background()
	const seat = "A-01"
	key, binding := strings.Repeat("b", 64), strings.Repeat("d", 64)
	var mu sync.Mutex
	var peers []string
	var actions []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		if json.NewDecoder(r.Body).Decode(&body) != nil || r.Header.Get("X-HCB-Room") != key {
			t.Error("missing room authorization")
		}
		mu.Lock()
		peers, actions = append(peers, r.RemoteAddr), append(actions, body["action"])
		mu.Unlock()
		reply := roomReply{roomView: roomView{ID: deployTestDevice, SiteID: "east", State: "released", Seat: seat,
			CanCorrect: true, Network: "ready"}, BindingRevision: binding}
		if body["action"] == "enter" {
			reply.Ticket, reply.Proof = strings.Repeat("e", 64), strings.Repeat("f", 64)
		}
		_ = json.NewEncoder(w).Encode(reply)
	}))
	defer server.Close()
	count := 0
	dir := t.TempDir()
	c := &roomController{
		remote: roomRemote{api: newClient(server.URL), tid: deployTestTid, siteID: "east", guard: "ubuntu", key: key},
		proofs: roomProofFiles{proof: filepath.Join(dir, "key"), marker: filepath.Join(dir, "owner"), tid: deployTestTid + "/east"},
		out:    io.Discard, waiting: fakeWindow(), launch: func(string, bool) (roomWindow, error) { return fakeWindow(), nil },
		network: &roomSeatNetwork{apply: func(_ context.Context, target seatNetworkRequest) string {
			if target.RoomKey != key || target.DeviceID != deployTestDevice || target.Seat != seat ||
				target.BindingRevision != binding || target.Guard != "ubuntu" {
				t.Fatal("network request did not match the authorized binding")
			}
			count++
			if count == 1 {
				return "pending"
			}
			return "ready"
		}},
	}
	for _, want := range []string{"pending", "checking"} {
		c.poll(ctx)
		if view := c.view(); view.Network != want || view.CanCorrect || c.enter(ctx) == nil || c.proofs.current() != "" {
			t.Fatalf("entry or corrections not held while %s", want)
		}
	}
	c.poll(ctx)
	if c.view().Network != "ready" || c.enter(ctx) != nil || !windowRunning(c.contest) || count != 2 {
		t.Fatal("did not enter after address and binding verification")
	}
	mu.Lock()
	defer mu.Unlock()
	if strings.Join(actions, ",") != "register,status,status,enter" || peers[1] == peers[2] {
		t.Fatal("entry did not wait for a fresh Hydro connection")
	}
}

func TestSeatNetworkFailureAndReassignment(t *testing.T) {
	ctx := context.Background()
	calls := 0
	c := roomController{remote: roomRemote{key: strings.Repeat("a", 64)}, network: &roomSeatNetwork{
		apply: func(context.Context, seatNetworkRequest) string { calls++; return "failed" },
	}}
	reply := roomReply{roomView: roomView{State: "waiting", Online: true, ID: deployTestDevice, Seat: "A-01", CanCorrect: true},
		BindingRevision: strings.Repeat("d", 64)}
	for i := 0; i < 2; i++ {
		c.syncSeatNetwork(ctx, reply)
		if c.seatNetworkStatus(reply) != "failed" || calls != 1 {
			t.Fatal("failed request was not held or rate limited")
		}
	}
	c.network.retryAt = time.Now().Add(-time.Second)
	c.syncSeatNetwork(ctx, reply)
	if calls != 2 {
		t.Fatal("failed request not retried")
	}
	c.network.state = "checking"
	reply.BindingRevision = strings.Repeat("e", 64)
	if c.seatNetworkStatus(reply) != "pending" {
		t.Fatal("same seat reused prior verification")
	}
	c.syncSeatNetwork(ctx, reply)
	if calls != 3 || c.seatNetworkStatus(reply) != "failed" {
		t.Fatal("replacement did not get a new verification")
	}
	reply.BindingRevision = ""
	c.syncSeatNetwork(ctx, reply)
	if calls != 3 || c.seatNetworkStatus(reply) != "denied" {
		t.Fatal("unverified binding reached the helper")
	}
	reply.State = "revoked"
	c.syncSeatNetwork(ctx, reply)
	if calls != 3 || c.network.target != (seatNetworkRequest{}) || c.seatNetworkStatus(reply) != "" {
		t.Fatal("revoked assignment retained a pending network change")
	}
}
