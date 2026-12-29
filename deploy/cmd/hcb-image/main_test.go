package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHelp(t *testing.T) {
	for _, args := range [][]string{nil, {"--help"}, {"help"}, {"capture", "-h"}, {"inspect", "--help"}} {
		var stdout, stderr bytes.Buffer
		err := execute(context.Background(), args, &stdout, &stderr)
		if err != nil && !errors.Is(err, flag.ErrHelp) {
			t.Fatal(err)
		}
		if !strings.Contains(stdout.String()+stderr.String(), "hcb-image") {
			t.Fatal("missing help")
		}
	}
}

func TestInvalidCommands(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.hcbimg")
	if err := os.WriteFile(path, []byte("invalid"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"restore", "--device", "/dev/vda"},
		{"disks", "unexpected"},
		{"inspect"},
		{"inspect", "--image", path},
		{"capture", "--out", path},
		{"capture", "--out", path, "--device", "/dev/vda", "--serial", "ABC", "--size", "1073741824", "--root", "/mnt/root", "--esp", "/mnt/efi", "--confirm", "CAPTURE DEF"},
	} {
		var stdout, stderr bytes.Buffer
		if err := execute(context.Background(), args, &stdout, &stderr); err == nil || stdout.Len() != 0 {
			t.Fatal("accepted incomplete or unsafe arguments", args)
		}
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "invalid" {
		t.Fatal("changed input")
	}
}
