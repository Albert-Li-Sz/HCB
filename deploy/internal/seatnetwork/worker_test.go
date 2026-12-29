package seatnetwork

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"strings"
	"testing"
	"time"

	"hcb/deploy/internal/model"
)

func exchange(t *testing.T, w *worker, payload string) result {
	t.Helper()
	client, server := net.Pipe()
	defer client.Close()
	if err := client.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	go w.handle(context.Background(), server)
	go func() { _, _ = io.WriteString(client, payload+"\n") }()
	b, err := io.ReadAll(io.LimitReader(client, 128))
	if err != nil {
		t.Fatal(err)
	}
	var reply struct {
		State result `json:"state"`
	}
	if decodeStrict(b, &reply) != nil || !strings.HasSuffix(string(b), "\n") {
		t.Fatal("unexpected response format")
	}
	return reply.State
}

func TestWorkerBoundedProtocol(t *testing.T) {
	f := newFixture(t)
	w := &worker{service: f.service}
	b, _ := json.Marshal(f.req)
	valid := string(b)
	for _, invalid := range []string{
		"", "null", "[]", string(b) + "{}", strings.Repeat("a", 1300),
		strings.Replace(valid, "A2-07", "A2-7", 1), strings.Replace(valid, "A2-07", "A2-00", 1),
		strings.Replace(valid, "A2-07", "A2-9007199254740992", 1), strings.Replace(valid, "A2-07", "B-07", 1),
		strings.Replace(valid, f.req.RoomKey, "secret", 1), strings.Replace(valid, f.req.Revision, "id", 1),
		strings.Replace(valid, f.req.DeviceID, "bad", 1), strings.Replace(valid, "ubuntu", "other", 1),
		strings.TrimSuffix(valid, "}") + `,"address":"10.20.1.21/24"}`,
		strings.TrimSuffix(valid, "}") + `,"mac":"02:00:00:00:00:01"}`,
		strings.TrimSuffix(valid, "}") + `,"command":"invalid"}`,
	} {
		if exchange(t, w, invalid) != denied {
			t.Error("accepted malformed or out-of-scope request")
		}
	}
	w.jobs.Wait()
	if f.applies+f.reserves+f.verifyCalls+f.confirms != 0 {
		t.Fatal("contacted a service on invalid request")
	}
}

func TestWorkerCoalescesPollsAndRechecksActiveAddress(t *testing.T) {
	f := newFixture(t)
	w := &worker{service: f.service}
	b, _ := json.Marshal(f.req)
	begin, finish := make(chan struct{}), make(chan struct{})
	f.stage = func(f *fixture) {
		if f.verifyCalls == 1 {
			close(begin)
			<-finish
		}
	}
	if got := exchange(t, w, string(b)); got != pending {
		t.Fatalf("first poll %s", got)
	}
	select {
	case <-begin:
	case <-time.After(time.Second):
		t.Fatal("did not launch transaction")
	}
	for i := 0; i < 30; i++ {
		if got := exchange(t, w, string(b)); got != pending {
			t.Fatalf("busy poll %s", got)
		}
	}
	close(finish)
	w.jobs.Wait()
	if got := exchange(t, w, string(b)); got != ready {
		t.Fatalf("response %s", got)
	}
	other := f.req
	other.RoomKey = strings.Repeat("7", 64)
	if w.poll(context.Background(), other) == ready {
		t.Fatal("another caller reused confirmation")
	}
	f.activeAddress = ""
	if got := exchange(t, w, string(b)); got != failed {
		t.Fatalf("stale confirmation %s", got)
	}
	if f.applies != 1 || f.confirms != 1 || f.reserves != 1 {
		t.Fatal("parallel duplicate transaction")
	}
}

func TestWorkerCancellationWaitsForRollback(t *testing.T) {
	f := newFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	begin, rollback := make(chan struct{}), make(chan struct{})
	f.apply = func(ctx context.Context, p model.Plan) error {
		close(begin)
		<-ctx.Done()
		close(rollback)
		return ctx.Err()
	}
	w := &worker{service: f.service}
	if w.poll(ctx, f.req) != pending {
		t.Fatal("did not start")
	}
	select {
	case <-begin:
	case <-time.After(time.Second):
		t.Fatal("did not reach network step")
	}
	cancel()
	w.jobs.Wait()
	select {
	case <-rollback:
	default:
		t.Error("shutdown skipped rollback")
	}
	if f.confirms != 0 || w.poll(ctx, f.req) != failed {
		t.Fatal("reported success after cancellation")
	}
}

// Polling the same binding while NetworkManager applies a plan is the hot
// local path. Exclude IPC, disk and network operations from this benchmark.
func BenchmarkPendingPoll(b *testing.B) {
	w := worker{service: service{config: fromPlan(fixturePlan())}, running: true}
	r := request{RoomKey: strings.Repeat("a2", 32), DeviceID: strings.Repeat("c4", 12), Revision: strings.Repeat("5e", 32), Seat: "A2-07", Guard: "ubuntu"}
	ctx := context.Background()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if w.poll(ctx, r) != pending {
			b.Fatal("unexpected state")
		}
	}
}

func TestLowercaseHexWireFormat(t *testing.T) {
	for _, size := range []int{24, 64} {
		label := strings.Repeat("0", size-1)
		if lowerHex(label, size) || lowerHex(label+"00", size) {
			t.Error("accepted incorrect field length")
		}
		for i := 0; i < 256; i++ {
			want := strings.IndexByte("0123456789abcdef", byte(i)) != -1
			value := label + string([]byte{byte(i)})
			if lowerHex(value, size) != want {
				t.Fatalf("size %d, unexpected acceptance for byte %d", size, i)
			}
		}
	}
}
