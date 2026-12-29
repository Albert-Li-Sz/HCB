// A disposable test-only live root, never included in production boot assets.
// Reproduce Subiquity's seed-copy + early-command contract without installing
// Ubuntu. The full ISO test instead runs the unmodified Ubuntu desktop stack.
package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

func read(name string) string {
	b, _ := os.ReadFile(name)
	return string(b)
}

func stop(message string) {
	fmt.Println(message)
	for {
		time.Sleep(time.Minute)
	}
}

func main() {
	// Stock Casper prepares a temporary debconf database before it invokes
	// the casper-bottom hooks. The tiny root needs only the pipe endpoints.
	switch filepath.Base(os.Args[0]) {
	case "mktemp":
		dir, err := os.MkdirTemp("/tmp", "debconf.")
		if err != nil {
			os.Exit(1)
		}
		fmt.Println(dir)
	case "debconf-communicate":
		_, _ = io.Copy(io.Discard, os.Stdin)
	case "debconf-copydb":
		return
	case "init":
		if os.Getpid() != 1 || !strings.Contains(read("/proc/cmdline"), " hcb_probe=1 ") {
			os.Exit(2)
		}
		seed := read("/run/hcb/autoinstall.yaml")
		if !strings.Contains(seed, "hcb-awaiting-authorization") || strings.Contains(seed, "/dev/vda") {
			stop("HCB_PROBE_FAILED unsafe seed")
		}
		if err := os.WriteFile("/autoinstall.yaml", []byte(seed), 0600); err != nil {
			stop("HCB_PROBE_FAILED copying seed")
		}
		cmd := exec.Command("/opt/hcb-boot/hcb-boot", "claim")
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		if err := cmd.Run(); err != nil {
			stop("HCB_PROBE_FAILED installer claim")
		}
		active := read("/autoinstall.yaml")
		if !strings.Contains(active, `path: "/dev/vda"`) || !strings.Contains(active, `serial: "HCBVM001"`) || strings.Contains(active, "credential") {
			stop("HCB_PROBE_FAILED unexpected disk selector")
		}
		stop("HCB_PROBE_SEED_MATCH")
	default:
		os.Exit(2)
	}
}
