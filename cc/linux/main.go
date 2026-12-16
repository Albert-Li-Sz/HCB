// Built next to desktop/linux_update.go with the CC configuration embedded.
package main

import (
	"context"
	"os"
)

func main() {
	if updates(context.Background(), os.Stdin, os.Stdout) != nil {
		os.Exit(1)
	}
}
