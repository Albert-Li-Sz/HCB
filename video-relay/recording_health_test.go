package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type recordingReport struct {
	Free, Reserve, Reserved int64
	Recordable              bool
	RecordingIssue          string
}

func reportRecording(t *testing.T, s *server, issue string) recordingReport {
	t.Helper()
	w := s.send("/v1/status", nil, string(s.key))
	var report recordingReport
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &report) != nil ||
		report.RecordingIssue != issue || report.Recordable != (issue == "") {
		t.Fatalf("expected online with issue %q, got %d %s", issue, w.Code, w.Body.String())
	}
	return report
}

func TestRecordingStatusReserve(t *testing.T) {
	s := fixture(t)
	s.router = &router{}
	r := reportRecording(t, s, "")
	// Reservations are live even when two concurrent polls use one disk check.
	s.reserved.Store(r.Free - r.Reserve - maxSegmentBytes + 1)
	if reportRecording(t, s, "space").Reserved != s.reserved.Load() {
		t.Fatal("missing outstanding reservations")
	}
	s.reserved.Store(0)
	reportRecording(t, s, "")
	s.reserve = 1 << 60
	reportRecording(t, s, "space")
	data, g := sample()
	if s.send("/v1/upload", data, s.token(g)).Code != 507 {
		t.Fatal("insufficient capacity must still reject actual writes")
	}
}

func TestRecordingStatusUnwritable(t *testing.T) {
	for _, dir := range []string{"stage", "data", "queue"} {
		t.Run(dir, func(t *testing.T) {
			s := fixture(t)
			s.router = &router{}
			if dir == "queue" {
				s.remote = "backup:recordings"
			}
			path := filepath.Join(s.dir, dir)
			// Unlike chmod this also fails under privileged CI users.
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, nil, 0600); err != nil {
				t.Fatal(err)
			}
			reportRecording(t, s, "write")
			if _, err := s.probe(); err == nil {
				t.Fatal("admitted a probe on a broken volume")
			}
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(path, 0700); err != nil {
				t.Fatal(err)
			}
			s.readiness.sample.at = time.Now().Add(-3 * time.Second)
			reportRecording(t, s, "")
			if files, err := os.ReadDir(path); err != nil || len(files) != 0 {
				t.Fatal("probe left temporary files", err)
			}
		})
	}
}

func TestRecordingStatusMissingVolume(t *testing.T) {
	s := fixture(t)
	s.router = &router{}
	s.dir = filepath.Join(s.dir, "missing")
	reportRecording(t, s, "disk")
}

func TestRecordingStatusStalledVolume(t *testing.T) {
	s := fixture(t)
	s.router = &router{}
	// Simulate a stuck fsync without leaving a goroutine blocked on real IO.
	sample := &diskSample{done: make(chan struct{}), at: time.Now().Add(-3 * time.Second)}
	s.readiness.sample = sample
	reportRecording(t, s, "disk")
	if s.readiness.sample != sample {
		t.Fatal("a second probe was started while the first was still pending")
	}
	close(sample.done)
	reportRecording(t, s, "")
}
