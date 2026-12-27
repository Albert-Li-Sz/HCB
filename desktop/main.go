// hcb-worker owns local OS integrations. The NSH application only exchanges
// structured requests and redacted views with this executable over a pipe.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/Albert-Li-Sz/HCB/desktop/internal/agent"
	"github.com/Albert-Li-Sz/HCB/desktop/internal/desk"
	"github.com/Albert-Li-Sz/HCB/desktop/internal/station"
)

func run() error {
	if len(os.Args) != 2 {
		return errors.New("usage: hcb-worker --service | --status | --stop-service | --version")
	}
	if os.Args[1] == "--version" {
		fmt.Println(station.Version)
		return nil
	}
	if os.Args[1] == "--install-verified" {
		ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer cancel()
		return installVerified(ctx)
	}
	dir, err := agent.Profile()
	if err != nil {
		return err
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	switch os.Args[1] {
	case "--updates":
		return updates(ctx, os.Stdin, os.Stdout)
	case "--service":
		return agent.Serve(ctx, dir, station.Keyring{}, station.Native{})
	case "--desk":
		return desk.Serve(ctx, os.Stdin, os.Stdout, dir)
	case "--bridge":
		return agent.Bridge(ctx, dir, os.Stdin, os.Stdout)
	case "--status", "--stop-service":
		action := "snapshot"
		if os.Args[1] == "--stop-service" {
			action = "stop"
		}
		v, err := agent.Request(ctx, dir, action, "")
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(v)
	}
	return errors.New("unknown worker operation")
}

func main() {
	if err := run(); err != nil && !errors.Is(err, context.Canceled) {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
