package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"sync"
	"syscall"

	"github.com/Albert-Li-Sz/HCB/desktop/internal/agent"
	"github.com/Albert-Li-Sz/HCB/desktop/internal/station"
	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/mac"
	wr "github.com/wailsapp/wails/v2/pkg/runtime"
)

//go:embed all:frontend/dist
var assets embed.FS

type App struct {
	dir     string
	ctx     context.Context
	mu      sync.Mutex
	started bool
}

func (a *App) Snapshot() (station.View, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.started {
		if err := agent.Ensure(a.ctx, a.dir); err != nil {
			return station.View{}, err
		}
		a.started = true
	}
	return agent.Request(a.ctx, a.dir, "snapshot", "")
}
func (a *App) Command(action, arg string) (station.View, error) {
	if action == "restart" {
		a.mu.Lock()
		a.started = false
		a.mu.Unlock()
		return a.Snapshot()
	}
	v, err := agent.Request(a.ctx, a.dir, action, arg)
	if err == nil && action == "stop" {
		wr.Quit(a.ctx)
	}
	return v, err
}

func run() error {
	dir, err := agent.Profile()
	if err != nil {
		return err
	}
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "--service":
			ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
			defer cancel()
			return agent.Serve(ctx, dir, station.Keyring{}, station.Native{})
		case "--status", "--stop-service":
			cmd := "snapshot"
			if os.Args[1] == "--stop-service" {
				cmd = "stop"
			}
			v, e := agent.Request(context.Background(), dir, cmd, "")
			if e != nil {
				return e
			}
			return json.NewEncoder(os.Stdout).Encode(v)
		case "--version":
			fmt.Println("HCB Desktop 0.1.0")
			return nil
		}
	}
	app := &App{dir: dir}
	return wails.Run(&options.App{
		Title: "HCB Desktop", Width: 1180, Height: 786, MinWidth: 820, MinHeight: 620,
		BackgroundColour: &options.RGBA{R: 246, G: 248, B: 250, A: 255},
		AssetServer:      &assetserver.Options{Assets: assets},
		Mac:              &mac.Options{About: &mac.AboutInfo{Title: "HCB Desktop", Message: "Hydro Contest Better · 现场工作台"}},
		OnStartup:        func(ctx context.Context) { app.ctx = ctx },
		Bind:             []interface{}{app},
	})
}
func main() {
	if err := run(); err != nil && !errors.Is(err, context.Canceled) {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
