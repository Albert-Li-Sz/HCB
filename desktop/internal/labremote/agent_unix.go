//go:build !windows

package labremote

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
)

func dialAgent(ctx context.Context) (net.Conn, error) {
	socket := os.Getenv("SSH_AUTH_SOCK")
	if !filepath.IsAbs(socket) {
		return nil, errors.New("SSH_AUTH_SOCK does not identify a local socket")
	}
	return (&net.Dialer{}).DialContext(ctx, "unix", socket)
}
