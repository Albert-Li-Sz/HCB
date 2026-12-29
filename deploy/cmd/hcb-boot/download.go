package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"reflect"
	"sync/atomic"
	"time"

	"hcb/deploy/internal/model"
	"hcb/deploy/internal/transfer"
)

// A sender that has finished or failed can switch a receiver to HTTP.
// Everything identifying the payload, disk, machine or assigned seat must
// stay pinned between approval, the last poll and the claim response.
func sameAssignment(a, b model.Plan) bool {
	for _, p := range []*model.Plan{&a, &b} {
		p.State, p.Claim, p.Credential, p.Token, p.ExpiresAt = "", "", "", "", 0
		p.Image.Group, p.Image.StreamID, p.Image.JoinSeconds, p.Image.BytesPerSecond = "", "", 0, 0
		p.Image.URL = ""
	}
	return reflect.DeepEqual(a, b)
}

func stillApproved(p, expected model.Plan) bool {
	return p.State == "approved" && expected.Claim != "" && p.Claim == expected.Claim &&
		p.Token == "" && p.Credential == "" && sameAssignment(p, expected)
}

var errChanged = errors.New("approval withdrawn or changed")

func (c *controller) checkApproval(ctx context.Context, p model.Plan) error {
	for {
		current, err := c.get(ctx)
		if err != nil {
			return err
		}
		if stillApproved(current, p) {
			return nil
		}
		if current.State != "paused" {
			return errChanged
		}
		if err := delay(ctx, 3*time.Second); err != nil {
			return err
		}
	}
}

// A pause can race with the next Range request before the polling worker
// sees it. The controller returns 409 until resumed. Keep the existing RAM
// file and retry that exact range only after verifying the same assignment.
type imageTransport struct {
	control  *controller
	approved model.Plan
	cancel   context.CancelCauseFunc
}

func (t imageTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	base := t.control.http.Transport
	resp, err := base.RoundTrip(r)
	if err != nil || resp.StatusCode != http.StatusConflict {
		return resp, err
	}
	resp.Body.Close()
	if err := t.control.checkApproval(r.Context(), t.approved); err != nil {
		if r.Context().Err() == nil {
			t.cancel(err)
		}
		return nil, err
	}
	return base.RoundTrip(r.Clone(r.Context()))
}

// Keep HTTP reporting and pause/cancel polling off the UDP packet loop. A
// slow dashboard must not cause the receiver to miss multicast frames.
func (c *controller) receive(parent context.Context, p model.Plan, nic string, f *os.File) error {
	ctx, cancel := context.WithCancelCause(parent)
	defer cancel(nil)
	progress := make(chan transfer.Progress, 8)
	finished := make(chan struct{})
	var paused atomic.Bool
	go func() {
		defer close(finished)
		tick := time.NewTicker(4 * time.Second)
		defer tick.Stop()
		last := ""
		var sent time.Time
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				current, err := c.get(ctx)
				if err != nil {
					cancel(err)
					return
				}
				if current.State == "paused" {
					if !paused.Swap(true) {
						fmt.Println("HCB Deploy: transfer paused by operator")
					}
					continue
				}
				if !stillApproved(current, p) {
					cancel(errChanged)
					return
				}
				paused.Store(false)
			case x := <-progress:
				if x.Phase == "done" || paused.Load() || (last == x.Phase && time.Since(sent) < 3*time.Second) {
					continue
				}
				n := x.Bytes
				if x.Phase == "verify" {
					n = x.Verified
				}
				fmt.Printf("HCB Deploy: %s %d%%\n", x.Phase, n*100/x.Total)
				_ = c.report(ctx, p.BatchID, x.Phase, "", n, x.Total)
				last, sent = x.Phase, time.Now()
			}
		}
	}()
	i := p.Image
	images := *c.http
	images.Transport = imageTransport{control: c, approved: p, cancel: cancel}
	cfg := transfer.Receiver{
		Stream: stream(i), Interface: nic, URL: i.URL, Header: c.header(), Client: &images,
		BytesPerSecond: i.BytesPerSecond, JoinTimeout: time.Duration(i.JoinSeconds+10) * time.Second,
		OnJoin: func() error { return c.report(ctx, p.BatchID, "joined", "", 0, i.Size) },
		Progress: func(x transfer.Progress) {
			select {
			case progress <- x:
			default:
			}
		},
		Wait: func(ctx context.Context) error {
			for paused.Load() {
				if err := delay(ctx, 250*time.Millisecond); err != nil {
					return err
				}
			}
			return ctx.Err()
		},
	}
	err := transfer.Receive(ctx, f, cfg)
	cancel(err)
	<-finished
	if err != nil {
		return context.Cause(ctx)
	}
	// A final synchronous poll also covers very short HTTP-only images.
	return c.checkApproval(parent, p)
}
