package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Albert-Li-Sz/HCB/desktop/internal/station"
	"github.com/Albert-Li-Sz/HCB/print-client/engine"
)

// Never use the development machine's keychain or installed printers.
type isolated struct{}

func (isolated) Load() (engine.Connection, error)   { return engine.Connection{}, nil }
func (isolated) Delete() error                      { return fmt.Errorf("unexpected credential deletion") }
func (isolated) Save(engine.Connection) error       { return fmt.Errorf("unexpected credential write") }
func (isolated) List() ([]engine.SysPrinter, error) { return []engine.SysPrinter{}, nil }
func (isolated) Submit(string, engine.Job) error    { panic("demo must not print") }

type previewDevice struct {
	isolated
	docs, tickets atomic.Int32
}

func (p *previewDevice) Save(c engine.Connection) error {
	if c.URL != os.Getenv("HCB_TEST_PREVIEW") {
		return fmt.Errorf("unexpected site")
	}
	return nil
}
func (p *previewDevice) Delete() error { return nil }
func (p *previewDevice) List() ([]engine.SysPrinter, error) {
	return []engine.SysPrinter{{Name: "QA-Laser", Status: "idle"}, {Name: "QA-Ticket", Status: "idle"}}, nil
}
func (p *previewDevice) Submit(name string, j engine.Job) error {
	if j.Kind == "receipt" && name == "QA-Ticket" && j.Receipt != nil && j.Receipt.Raw != "" {
		p.tickets.Add(1)
		return nil
	}
	if j.Kind != "receipt" && name == "QA-Laser" && len(j.Lines) > 0 {
		p.docs.Add(1)
		return nil
	}
	return fmt.Errorf("unexpected print destination or data")
}

type testDevice interface {
	station.Vault
	station.Drivers
}

func start(t *testing.T, device testDevice) (string, endpoint) {
	t.Helper()
	dir := t.TempDir()
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- Serve(ctx, dir, device, device) }()
	t.Cleanup(func() {
		stop()
		select {
		case err := <-done:
			if err != nil {
				t.Error(err)
			}
		case <-time.After(5 * time.Second):
			t.Error("worker did not exit")
		}
	})
	var ep endpoint
	for limit := time.Now().Add(5 * time.Second); time.Now().Before(limit); {
		if data, err := os.ReadFile(filepath.Join(dir, descriptor)); err == nil && json.Unmarshal(data, &ep) == nil {
			return dir, ep
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatal("worker did not start")
	return dir, ep
}

func TestLocalWorker(t *testing.T) {
	dir, ep := start(t, isolated{})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := Serve(ctx, dir, isolated{}, isolated{}); err != nil || ctx.Err() != nil {
		t.Fatal("second worker started", err)
	}
	for _, bad := range []string{"secret", "origin", "host"} {
		req, _ := http.NewRequestWithContext(ctx, "POST", "http://"+ep.address()+"/station", strings.NewReader(`{"Action":"stop"}`))
		if bad != "secret" {
			req.Header.Set("Authorization", "Bearer "+ep.Secret)
		}
		if bad == "origin" {
			req.Header.Set("Origin", "https://example.org")
		}
		if bad == "host" {
			req.Host = "example.org"
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 404 {
			t.Errorf("%s accepted", bad)
		}
	}
	v, err := Request(ctx, dir, "demo", "")
	if err != nil || !v.Demo || len(v.Jobs) != 3 {
		t.Fatal(err, v)
	}
	if _, err = Request(ctx, dir, "pause", ""); err != nil {
		t.Fatal(err)
	}
	if v, err = Request(ctx, dir, "snapshot", ""); err != nil || !v.Paused {
		t.Fatal(err, v)
	}
	if _, err = Request(ctx, dir, "stop", ""); err != nil {
		t.Fatal(err)
	}
	for ctx.Err() == nil {
		if _, err := os.Stat(filepath.Join(dir, descriptor)); os.IsNotExist(err) {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("worker did not clean up endpoint")
}

func TestWorkbench(t *testing.T) {
	if os.Getenv("HCB_UI_SMOKE") != "1" {
		t.Skip("set HCB_UI_SMOKE=1 after building the frontend")
	}
	var hw testDevice = isolated{}
	if os.Getenv("HCB_TEST_PREVIEW") != "" {
		hw = &previewDevice{}
	}
	dir, _ := start(t, hw)
	ctx, cancel := context.WithTimeout(context.Background(), 75*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", "tests/smoke.mjs", dir)
	cmd.Dir = "../../frontend"
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	if p, ok := hw.(*previewDevice); ok && (p.docs.Load() == 0 || p.tickets.Load() != 1) {
		t.Fatalf("expected A4 and one test ticket, received %d and %d", p.docs.Load(), p.tickets.Load())
	}
}
