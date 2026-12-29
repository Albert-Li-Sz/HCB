package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"hcb/deploy/internal/model"
)

func queueServer(t *testing.T) *Server {
	t.Helper()
	s := newServer(context.Background(), Config{})
	t.Cleanup(func() { _ = s.Close() })
	s.now = func() int64 { return 1000 }
	s.db.httpBytesPerSecond = 1 << 20
	for _, id := range []string{"a", "b"} {
		s.db.batches[id] = model.Batch{ID: id, State: "active", ExpiresAt: 1_000_000}
		for _, suffix := range []string{"1", "2"} {
			machine := id + suffix
			s.db.stations[machine] = station{Machine: model.Machine{MachineID: machine, BatchID: id, State: "approved"}, Challenge: "grant"}
		}
	}
	return s
}

func (s *Server) queueTurn(id string) chan error {
	t := &httpTurn{imageLease: imageLease{id, id[:1], "grant"}, n: httpQuantum, ready: make(chan error, 1)}
	s.downloads.enqueue(t)
	return t.ready
}

func TestHTTPBudgetRoundRobin(t *testing.T) {
	s := queueServer(t)
	a1, a2 := s.queueTurn("a1"), s.queueTurn("a2")
	b1, b2 := s.queueTurn("b1"), s.queueTurn("b2")
	now := time.Unix(20, 0)
	interval := time.Second / 32 // a single 32 KiB turn at 1 MiB/s
	for i, ready := range []chan error{a1, b1, a2, b2} {
		delay := s.dispatchHTTP(now)
		if len(ready) != 1 || <-ready != nil {
			t.Fatalf("round robin / FIFO failed at turn %d", i)
		}
		if i < 3 && (delay < interval || delay > interval+1 || s.dispatchHTTP(now) < interval) {
			t.Fatalf("venue rate exceeded, delay = %s", delay)
		}
		now = now.Add(interval)
	}
	if s.downloads.order.Len() != 0 {
		t.Fatal("empty queue retained active batches")
	}
	last := s.queueTurn("a1")
	s.dispatchHTTP(now.Add(-interval))
	if len(last) > 0 {
		t.Fatal("new range reset venue budget")
	}
}

func TestHTTPBatchBudgetPauseAndRevocation(t *testing.T) {
	s := queueServer(t)
	b := s.db.batches["a"]
	b.HTTPBytesPerSecond = 1 << 20
	s.db.batches["a"] = b
	s.db.httpBytesPerSecond = 100 << 20
	now := time.Unix(20, 0)
	first, waiting := s.queueTurn("a1"), s.queueTurn("a2")
	s.dispatchHTTP(now)
	if len(first) != 1 || len(waiting) > 0 {
		t.Fatal("batch budget did not cap the second turn")
	}
	other := s.queueTurn("b1")
	s.dispatchHTTP(now.Add(time.Millisecond))
	if len(other) != 1 || len(waiting) != 0 {
		t.Fatal("a capped batch blocked another batch")
	}
	b.State = "paused"
	s.db.batches["a"] = b
	if s.dispatchHTTP(now.Add(time.Second)) <= 0 || len(waiting) > 0 {
		t.Fatal("pause granted or aborted an in-flight download")
	}
	b.State = "active"
	s.db.batches["a"] = b
	s.dispatchHTTP(now.Add(2 * time.Second))
	if len(waiting) != 1 || <-waiting != nil {
		t.Fatal("resume did not continue the queued turn")
	}
	for _, reason := range []string{"cancelled", "changed", "expired"} {
		ready := s.queueTurn("a1")
		m := s.db.stations["a1"]
		switch reason {
		case "cancelled":
			b.State = "cancelled"
		case "changed":
			b.State, m.Challenge = "active", "new-grant"
		case "expired":
			m.Challenge, b.ExpiresAt = "grant", 1000
		}
		s.db.batches["a"], s.db.stations["a1"] = b, m
		s.dispatchHTTP(now.Add(3 * time.Second))
		if len(ready) != 1 || !errors.Is(<-ready, errHTTPWithdrawn) {
			t.Fatalf("%s: obsolete download not stopped", reason)
		}
	}
}

func TestHTTPWriterPacingAndDisconnect(t *testing.T) {
	s := queueServer(t)
	rec := httptest.NewRecorder()
	w := &pacedImageWriter{ResponseWriter: rec, ctx: context.Background(), server: s, lease: imageLease{"a1", "a", "grant"}}
	w.WriteHeader(http.StatusPartialContent)
	if !rec.Flushed {
		t.Fatal("headers blocked behind the download queue")
	}
	now := time.Now()
	n, err := w.Write(make([]byte, 3*httpQuantum))
	if err != nil || n != 3*httpQuantum || time.Since(now) < 60*time.Millisecond {
		t.Fatalf("unpaced payload: %d bytes in %s: %v", n, time.Since(now), err)
	}
	s.mu.Lock()
	b := s.db.batches["a"]
	b.State = "paused"
	s.db.batches["a"] = b
	s.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	if err = s.waitHTTP(ctx, w.lease, 1); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("queued request ignored cancellation: %v", err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.downloads.order.Len() != 0 {
		t.Fatal("disconnected receiver left a pending turn")
	}
}

func TestHTTPNewBatchDoesNotInheritWait(t *testing.T) {
	s := queueServer(t)
	b := s.db.batches["a"]
	b.State = "paused"
	s.db.batches["a"] = b
	s.queueTurn("a1")
	// Stand in for the pending timer of an unrelated, paused batch.
	s.downloads.timer = time.AfterFunc(time.Hour, func() {})
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := s.waitHTTP(ctx, imageLease{"b1", "b", "grant"}, httpQuantum); err != nil {
		t.Fatalf("unrelated batch inherited pause backoff: %v", err)
	}
}
