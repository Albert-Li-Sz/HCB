package labremote

import (
	"bytes"
	"context"
	"errors"
	"io"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func testAssets() []Asset {
	return []Asset{
		{ID: "LAB-A", Host: "lab-a.example", User: "technician", OS: "linux"},
		{ID: "LAB-B", Host: "lab-b.example", User: "technician", OS: "linux"},
		{ID: "LAB-C", Host: "lab-c.example", User: "technician", OS: "windows"},
	}
}

type testConn struct {
	session session
}

func (c testConn) Session() (session, error) { return c.session, nil }
func (testConn) Filesystem() (remoteFS, error) {
	return nil, errors.New("unexpected SFTP")
}
func (testConn) Close() error { return nil }

func TestInventoryAndCommandValidation(t *testing.T) {
	var calls atomic.Int32
	assets := testAssets()
	client, err := newClient(assets, func(_ context.Context, asset Asset) (connection, error) {
		calls.Add(1)
		if asset.Host != "lab-a.example" || asset.Port != 22 {
			t.Errorf("unexpected endpoint: %+v", asset)
		}
		return testConn{}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	assets[0].Host = "different.example"
	for _, targets := range [][]string{nil, {"LAB-A", "unlisted"}, {"LAB-A", "LAB-A"}} {
		if _, err := client.Connect(t.Context(), Batch{Targets: targets}); err == nil {
			t.Fatalf("accepted targets %q", targets)
		}
	}
	req := CommandRequest{Batch: Batch{Targets: []string{"LAB-A", "LAB-C"}}, OS: "linux", Command: "printf ok"}
	if _, err := client.Run(t.Context(), req); err == nil || calls.Load() != 0 {
		t.Fatal("mixed operating systems must be rejected before any connection")
	}
	results, err := client.Connect(t.Context(), Batch{Targets: []string{"LAB-A"}})
	if err != nil || len(results) != 1 || results[0].Status != "ok" || calls.Load() != 1 {
		t.Fatalf("results %+v, error %v, calls %d", results, err, calls.Load())
	}
	assets[1].ID = "lab-a"
	if _, err := newClient(assets, nil); err == nil {
		t.Fatal("accepted case-insensitive ID collision")
	}
}

func TestBatchCancellationAndOrder(t *testing.T) {
	started := make(chan string, 3)
	client, err := newClient(testAssets(), func(ctx context.Context, asset Asset) (connection, error) {
		started <- asset.ID
		<-ctx.Done()
		return nil, ctx.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	completed := make(chan []Result, 1)
	go func() {
		rows, err := client.Connect(t.Context(), Batch{Targets: []string{"LAB-B", "LAB-A", "LAB-C"}, Concurrency: 2})
		if err != nil {
			t.Error(err)
		}
		completed <- rows
	}()
	active := map[string]bool{}
	for range 2 {
		select {
		case id := <-started:
			active[id] = true
		case <-time.After(5 * time.Second):
			t.Fatal("expected two active connections")
		}
	}
	if !active["LAB-A"] || !active["LAB-B"] {
		t.Fatalf("unexpected active connections: %v", active)
	}
	if err := client.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case rows := <-completed:
		if len(rows) != 3 || rows[0].AssetID != "LAB-B" || rows[1].AssetID != "LAB-A" || rows[2].AssetID != "LAB-C" ||
			rows[0].Status != "canceled" || rows[1].Status != "canceled" || rows[2].Status != "not_started" {
			t.Fatalf("unexpected results: %+v", rows)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("batch did not cancel")
	}
}

func TestConnectionTimeoutIsReportedPerAsset(t *testing.T) {
	client, err := newClient(testAssets(), func(ctx context.Context, _ Asset) (connection, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	result := client.execute(t.Context(), testAssets()[0], time.Millisecond, func(context.Context, connection, Asset) Result {
		t.Fatal("timed-out connection must not run an operation")
		return Result{}
	})
	if result.AssetID != "LAB-A" || result.Status != "timeout" || result.Code != "timeout" {
		t.Fatalf("unexpected timeout result: %+v", result)
	}
}

type bufferInput struct{ bytes.Buffer }

func (*bufferInput) Close() error { return nil }

type testSession struct {
	ctx            context.Context
	stdout, stderr io.Writer
	command        string
	input          bufferInput
	initial, last  Size
	opened         bool
}

func (s *testSession) Output(stdout, stderr io.Writer) { s.stdout, s.stderr = stdout, stderr }
func (s *testSession) Start(command string) error {
	s.command = command
	_, _ = io.WriteString(s.stdout, strings.Repeat("x", outputLimit+1))
	_, _ = io.WriteString(s.stderr, "stderr")
	return nil
}
func (s *testSession) RequestPty(_ string, rows, cols int, _ ssh.TerminalModes) error {
	s.initial = Size{Cols: cols, Rows: rows}
	return nil
}
func (s *testSession) StdinPipe() (io.WriteCloser, error) { return &s.input, nil }
func (s *testSession) Shell() error {
	s.opened = true
	_, _ = s.stdout.Write([]byte{0x1b, '[', 'm'})
	return nil
}
func (s *testSession) Wait() error {
	if s.opened {
		<-s.ctx.Done()
		return s.ctx.Err()
	}
	return nil
}
func (s *testSession) WindowChange(rows, cols int) error {
	s.last = Size{Cols: cols, Rows: rows}
	return nil
}
func (s *testSession) Close() error { return nil }

func TestRunPreservesRemoteCommandAndBoundsOutput(t *testing.T) {
	s := &testSession{}
	client, err := newClient(testAssets(), func(_ context.Context, _ Asset) (connection, error) { return testConn{s}, nil })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	command := "printf '%s' 'hello; world'"
	rows, err := client.Run(t.Context(), CommandRequest{Batch: Batch{Targets: []string{"LAB-A"}}, OS: "linux", Command: command})
	if err != nil || len(rows) != 1 {
		t.Fatalf("results %+v, error %v", rows, err)
	}
	result := rows[0]
	if s.command != command || result.Status != "ok" || result.ExitCode == nil || *result.ExitCode != 0 ||
		len(result.Stdout) != outputLimit || !result.Truncated || result.Stderr != "stderr" {
		t.Fatal("command or bounded output did not round trip")
	}
}

func TestTerminalIsSingleTargetAndPreservesBytes(t *testing.T) {
	s := &testSession{}
	client, err := newClient(testAssets(), func(ctx context.Context, asset Asset) (connection, error) {
		if asset.ID != "LAB-B" {
			t.Fatalf("unexpected terminal target %q", asset.ID)
		}
		s.ctx = ctx
		return testConn{s}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	var output bytes.Buffer
	if _, err := client.OpenTerminal(t.Context(), "unlisted", Size{Cols: 80, Rows: 24}, &output); err == nil {
		t.Fatal("terminal accepted unlisted asset")
	}
	terminal, err := client.OpenTerminal(t.Context(), "LAB-B", Size{Cols: 80, Rows: 24}, &output)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = terminal.Close() })
	input := []byte{0, 0x1b, 0xff}
	if _, err := terminal.Write(input); err != nil || !bytes.Equal(s.input.Bytes(), input) {
		t.Fatal("terminal input was altered")
	}
	size := Size{Cols: 110, Rows: 33}
	if err := terminal.Resize(size); err != nil || s.last != size || s.initial.Cols != 80 || s.initial.Rows != 24 {
		t.Fatalf("resize %v, initial %+v, resized %+v", err, s.initial, s.last)
	}
	if got := output.String(); got != "\x1b[m" {
		t.Fatalf("terminal output %q", got)
	}
	_ = client.Close()
	if result := terminal.Wait(); result.AssetID != "LAB-B" || result.Status != "outcome_unknown" || result.Code != "canceled" {
		t.Fatalf("terminal did not report cancellation: %+v", result)
	}
}
