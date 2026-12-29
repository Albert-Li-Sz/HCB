package provision

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type runner func(context.Context, string, ...string) (string, error)

// Only invoke fixed system utilities. Discard stderr and never expose output
// from failed commands in the deployment event log.
func run(ctx context.Context, bin string, args ...string) (string, error) {
	return runInput(ctx, nil, bin, args...)
}

func runInput(ctx context.Context, input []byte, bin string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = []string{"PATH=" + safePath, "LC_ALL=C", "HOME=/root", "DEBIAN_FRONTEND=noninteractive"}
	cmd.Stdin = bytes.NewReader(input)
	cmd.WaitDelay = 2 * time.Second
	b, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("%s failed", filepath.Base(bin))
	}
	return strings.TrimSpace(string(b)), nil
}
