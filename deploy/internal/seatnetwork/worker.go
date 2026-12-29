package seatnetwork

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"net"
	"sync"
	"time"
)

// One serialized transaction per workstation, independent of caller lifetime.
// NetworkManager can take a minute to switch or roll back. Never make the
// unprivileged Agent hold a socket open while this happens.
type worker struct {
	service
	mu      sync.Mutex
	jobs    sync.WaitGroup
	running bool
	last    [32]byte
	status  result
	at      time.Time
}

func (w *worker) poll(ctx context.Context, r request) result {
	if !r.valid(w.config) {
		return denied
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if ctx.Err() != nil {
		return failed
	}
	if w.running {
		return pending
	}
	data, _ := json.Marshal(r)
	key := sha256.Sum256(data)
	age := time.Since(w.at)
	if key == w.last && age < 10*time.Second {
		if w.status == ready {
			rec, err := w.current(r.Seat)
			if err != nil || !rec.Confirmed {
				return failed
			}
		}
		return w.status
	}
	if age < time.Second {
		return pending
	}
	w.running = true
	w.jobs.Add(1)
	go func() {
		defer w.jobs.Done()
		run, cancel := context.WithTimeout(ctx, 120*time.Second)
		defer cancel()
		status := w.activate(run, r)
		w.mu.Lock()
		w.running, w.last, w.status, w.at = false, key, status, time.Now()
		w.mu.Unlock()
	}()
	return pending
}

// The caller has already authenticated the kernel-supplied peer UID. Bound
// each connection to one small line and return only a fixed state code.
func (w *worker) handle(ctx context.Context, conn net.Conn) {
	defer conn.Close()
	if conn.SetDeadline(time.Now().Add(time.Second)) != nil {
		return
	}
	line, err := bufio.NewReaderSize(conn, 1024).ReadSlice('\n')
	var r request
	status := denied
	if err == nil && decodeStrict(line, &r) == nil {
		status = w.poll(ctx, r)
	}
	_ = json.NewEncoder(conn).Encode(struct {
		State result `json:"state"`
	}{status})
}
