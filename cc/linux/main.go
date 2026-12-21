// Built next to desktop/linux_update.go with the CC configuration embedded.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"
)

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--install-verified" {
		ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer cancel()
		if installVerified(ctx) != nil {
			os.Exit(1)
		}
		return
	}
	if updates(context.Background(), os.Stdin, os.Stdout) != nil {
		os.Exit(1)
	}
}
