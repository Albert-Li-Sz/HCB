package server

import (
	"context"
	"fmt"
	"time"

	"hcb/deploy/internal/model"
	"hcb/deploy/internal/transfer"
)

func streamFor(b model.Batch, r resource) transfer.Stream {
	return transfer.Stream{ID: b.ID, SHA256: r.SHA256, Size: r.Size, Group: b.Group}
}
func (s *Server) launch(b model.Batch) error {
	img, err := s.checkResource(b)
	if err != nil {
		return err
	}
	b.Stream = "sending"
	if err = s.commit(change{Batches: []model.Batch{b}, Log: []model.Activity{s.event("send", b.Name, b.ID)}}); err != nil {
		return err
	}
	delete(s.firstJoin, b.ID)
	if s.demo {
		return nil
	}
	s.workers.Add(1)
	go func() {
		defer s.workers.Done()
		err := transfer.Send(s.ctx, img.file, transfer.Sender{Stream: streamFor(b, img), Interface: s.cfg.Interface, BytesPerSecond: b.BytesPerSecond,
			Progress: func(info transfer.Progress) {
				s.mu.Lock()
				defer s.mu.Unlock()
				current := s.db.batches[b.ID]
				if current.Stream == "sending" && info.Bytes > current.StreamBytes {
					current.StreamBytes = info.Bytes
					s.db.batches[b.ID] = current
					s.db.revision++
				}
			},
			Wait: func(ctx context.Context) error { return s.waitStream(ctx, b.ID) },
		})
		s.mu.Lock()
		defer s.mu.Unlock()
		current := s.db.batches[b.ID]
		if s.closed || current.Stream != "sending" {
			return
		}
		if err == nil {
			current.Stream = "sent"
			current.StreamBytes = img.Size
		} else {
			s.log.Printf("批次 %s 多播未完成: %v", b.ID, err)
			current.Stream = "fallback"
			current.StreamError = "多播中断，接收端将通过 HTTP 补传"
		}
		_ = s.commit(change{Batches: []model.Batch{current}, Log: []model.Activity{s.event(current.Stream, current.Name, b.ID)}})
	}()
	return nil
}
func (s *Server) waitStream(ctx context.Context, id string) error {
	for {
		s.mu.Lock()
		b := s.db.batches[id]
		stopped := s.closed || b.Stream != "sending" || s.now() >= b.ExpiresAt || s.storage != nil && s.storage.broken
		s.mu.Unlock()
		if stopped {
			return context.Canceled
		}
		if b.State == "active" {
			return nil
		}
		if b.State != "paused" {
			return context.Canceled
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(200 * time.Millisecond):
		}
	}
}

type tally struct{ approved, joined, working, failed int }

func (s *Server) tick() {
	if s.storage != nil && s.storage.broken {
		return
	}
	now := s.now()
	if s.demo {
		s.simulate(now)
	}
	counts := map[string]tally{}
	for _, m := range s.db.stations {
		if m.BatchID == "" {
			continue
		}
		t := counts[m.BatchID]
		switch m.State {
		case "approved":
			t.approved++
			if m.Report.Phase != "" {
				t.joined++
			}
			if s.firstJoin[m.BatchID] == 0 && m.Report.Phase == "joined" {
				s.firstJoin[m.BatchID] = now
			}
		case "installing":
			t.working++
		case "failed":
			if m.ClaimedAt == 0 && m.Report.Retryable && m.RetryUntil > now {
				t.failed++
			}
		}
		counts[m.BatchID] = t
	}
	for _, b := range s.db.batches {
		if b.State != "active" && b.State != "paused" {
			continue
		}
		t := counts[b.ID]
		switch {
		case t.working+t.approved+t.failed == 0:
			b.State = "completed"
			if b.Stream == "sending" || b.Stream == "waiting" {
				b.Stream = ""
			}
			delete(s.firstJoin, b.ID)
			_ = s.commit(change{Batches: []model.Batch{b}, Log: []model.Activity{s.event("completed", b.Name, b.ID)}})
		case b.ExpiresAt <= now:
			changed := s.cancelled(&b)
			delete(s.firstJoin, b.ID)
			_ = s.commit(change{Stations: changed, Batches: []model.Batch{b}, Log: []model.Activity{s.event("cancel", fmt.Sprintf("%s · 授权已过期", b.Name), b.ID)}})
		case b.State == "active" && b.Stream == "waiting" && s.firstJoin[b.ID] != 0 && t.approved > 0:
			if t.joined == t.approved || now-s.firstJoin[b.ID] >= int64(b.JoinSeconds)*1000 {
				if err := s.launch(b); err != nil {
					b.Stream = "fallback"
					b.StreamError = "无法开始多播，请核对镜像"
					_ = s.commit(change{Batches: []model.Batch{b}, Log: []model.Activity{s.event("fallback", b.Name, b.ID)}})
				}
			}
		}
	}
}
