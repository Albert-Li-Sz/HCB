package server

import (
	"container/list"
	"context"
	"errors"
	"net/http"
	"time"
)

// Use one controller-wide queue for both unicast and repair. Every boot
// downloads a single Range at a time. Each write goes to the back of its
// batch's FIFO, and each eligible batch gets one turn before rotating.
// A paused or throttled batch cannot block a different one.
const httpQuantum = 32 << 10

type byteBucket struct {
	at     time.Time
	credit float64
}

// Buckets survive Range boundaries and idle periods. Allow a short burst
// for timer granularity, never one burst per request or per machine.
func (b *byteBucket) wait(now time.Time, rate int64, n int) time.Duration {
	if b.at.IsZero() {
		b.credit = httpQuantum
	} else {
		b.credit += now.Sub(b.at).Seconds() * float64(rate)
		b.credit = min(b.credit, float64(max(httpQuantum, rate/200)))
	}
	b.at = now
	if missing := float64(n) - b.credit; missing > 0 {
		return time.Duration(missing*float64(time.Second)/float64(rate)) + 1
	}
	return 0
}

type imageLease struct {
	machine, batch, challenge string
}

type httpTurn struct {
	imageLease
	n     int
	ready chan error
}

type batchQueue struct {
	id       string
	bucket   byteBucket
	requests list.List
	position *list.Element
}

type httpQueue struct {
	venue   byteBucket
	batches map[string]*batchQueue
	order   list.List
	timer   *time.Timer
}

func (q *httpQueue) enqueue(t *httpTurn) (*batchQueue, *list.Element) {
	if q.batches == nil {
		q.batches = map[string]*batchQueue{}
	}
	b := q.batches[t.batch]
	if b == nil {
		b = &batchQueue{id: t.batch}
		q.batches[t.batch] = b
	}
	if b.position == nil {
		b.position = q.order.PushBack(b)
	}
	return b, b.requests.PushBack(t)
}

func (q *httpQueue) remove(b *batchQueue, e *list.Element) {
	b.requests.Remove(e)
	if b.requests.Len() == 0 && b.position != nil {
		q.order.Remove(b.position)
		b.position = nil
	}
}

var errHTTPWithdrawn = errors.New("HTTP 下载授权已撤销或过期")

// Only admission runs under s.mu. No sleep, file read or network write may
// hold the controller lock. Revalidate the original one-use challenge before
// each grant, including after a pause, cancellation or a retry generation.
func (s *Server) dispatchHTTP(now time.Time) time.Duration {
	q := &s.downloads
	wait := 100 * time.Millisecond
	for blocked := 0; blocked < q.order.Len(); {
		line := q.order.Front().Value.(*batchQueue)
		e := line.requests.Front()
		t := e.Value.(*httpTurn)
		m := s.db.stations[t.machine]
		b := s.db.batches[line.id]
		if m.BatchID != t.batch || m.Challenge != t.challenge || !s.validGrant(m, b) || b.State != "paused" && b.State != "active" {
			q.remove(line, e)
			t.ready <- errHTTPWithdrawn
			continue
		}
		if b.State == "paused" {
			q.order.MoveToBack(line.position)
			blocked++
			continue
		}
		if b.HTTPBytesPerSecond > 0 {
			if d := line.bucket.wait(now, b.HTTPBytesPerSecond, t.n); d > 0 {
				wait = min(wait, d)
				q.order.MoveToBack(line.position)
				blocked++
				continue
			}
		}
		if d := q.venue.wait(now, s.db.httpBytesPerSecond, t.n); d > 0 {
			return min(wait, d)
		}
		q.venue.credit -= float64(t.n)
		if b.HTTPBytesPerSecond > 0 {
			line.bucket.credit -= float64(t.n)
		}
		// If several requests are ready, the next one starts in the
		// following batch even when this batch still has credit.
		q.order.MoveToBack(line.position)
		q.remove(line, e)
		t.ready <- nil
		blocked = 0
	}
	if q.order.Len() == 0 {
		return 0
	}
	return wait
}

func (s *Server) scheduleHTTP() {
	d := s.dispatchHTTP(time.Now())
	s.downloads.timer = nil
	if d > 0 {
		s.downloads.timer = time.AfterFunc(d, func() {
			s.mu.Lock()
			s.scheduleHTTP()
			s.mu.Unlock()
		})
	}
}

func (s *Server) waitHTTP(ctx context.Context, lease imageLease, n int) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	t := &httpTurn{imageLease: lease, n: n, ready: make(chan error, 1)}
	s.mu.Lock()
	line, e := s.downloads.enqueue(t)
	// A newly eligible batch must not inherit a slower batch's wait or
	// a paused batch's polling interval. If Stop fails the timer callback
	// has already started and will pick up this turn under the same lock.
	if timer := s.downloads.timer; timer == nil || line.requests.Len() == 1 && timer.Stop() {
		s.scheduleHTTP()
	}
	s.mu.Unlock()
	select {
	case err := <-t.ready:
		if err == nil {
			return ctx.Err()
		}
		return err
	case <-ctx.Done():
	case <-s.ctx.Done():
	}
	s.mu.Lock()
	s.downloads.remove(line, e)
	s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	return context.Canceled
}

type pacedImageWriter struct {
	http.ResponseWriter
	ctx    context.Context
	server *Server
	lease  imageLease
	body   bool
}

func (w *pacedImageWriter) WriteHeader(code int) {
	w.body = code == http.StatusOK || code == http.StatusPartialContent
	w.ResponseWriter.WriteHeader(code)
	if w.body {
		// Even the last machine in a large queue must receive headers
		// before the boot client's response-header timeout.
		_ = http.NewResponseController(w.ResponseWriter).Flush()
	}
}

func (w *pacedImageWriter) Write(p []byte) (int, error) {
	if !w.body {
		return w.ResponseWriter.Write(p)
	}
	n := 0
	for n < len(p) {
		size := min(len(p)-n, httpQuantum)
		if err := w.server.waitHTTP(w.ctx, w.lease, size); err != nil {
			return n, err
		}
		written, err := w.ResponseWriter.Write(p[n : n+size])
		n += written
		if err != nil || written != size {
			return n, err
		}
	}
	return n, nil
}
