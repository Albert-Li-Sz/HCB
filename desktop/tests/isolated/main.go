// A one-process substitute for hcb-worker, only used by the native UI tests.
// It uses the production pipe, service and journal with no access to a vault or printer.
package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/Albert-Li-Sz/HCB/desktop/internal/agent"
	"github.com/Albert-Li-Sz/HCB/print-client/engine"
)

type fake struct{}

func (fake) Load() (engine.Connection, error)   { return engine.Connection{}, nil }
func (fake) Save(engine.Connection) error       { return errors.New("test worker") }
func (fake) Delete() error                      { return errors.New("test worker") }
func (fake) List() ([]engine.SysPrinter, error) { return nil, nil }
func (fake) Submit(string, engine.Job) error    { panic("unexpected print") }

func main() {
	if len(os.Args) != 2 || os.Args[1] != "--bridge" {
		os.Exit(2)
	}
	dir, err := os.MkdirTemp("", "hcb-dev-")
	if err != nil {
		panic(err)
	}
	defer os.RemoveAll(dir)
	ctx, stop := context.WithTimeout(context.Background(), 2*time.Minute)
	defer stop()
	done := make(chan error, 1)
	go func() { done <- agent.Serve(ctx, dir, fake{}, fake{}) }()
	for {
		if _, err = os.Stat(filepath.Join(dir, "worker.json")); err == nil {
			break
		}
		select {
		case <-ctx.Done():
			return
		case <-done:
			return
		case <-time.After(20 * time.Millisecond):
		}
	}
	_ = agent.Bridge(ctx, dir, os.Stdin, os.Stdout)
	stop()
	<-done
}
