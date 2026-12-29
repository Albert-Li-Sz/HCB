package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCheckThenWrite(t *testing.T) {
	dir := t.TempDir()
	loader := filepath.Join(dir, "undionly.kpxe")
	dest := filepath.Join(dir, "bundle")
	data := make([]byte, 8192)
	copy(data, "\xea\x05\x00\xc0\x07!PXE\x00PXENV+")
	if err := os.WriteFile(loader, data, 0600); err != nil {
		t.Fatal(err)
	}
	args := []string{"--mode", "proxy", "--interface", "enp2s0", "--server", "10.20.0.2/22",
		"--deploy", "http://10.20.0.2:8090", "--out", dest, "--install-dir", "/srv/hcb/bootnet",
		"--bios", loader}
	var out, errOut bytes.Buffer
	if code := run(append(args, "--check"), &out, &errOut); code != 0 || !strings.Contains(out.String(), "tftp/undionly.kpxe") {
		t.Fatalf("check returned %d %s %s", code, &out, &errOut)
	}
	if _, err := os.Stat(dest); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("check must not create output")
	}
	out.Reset()
	if code := run(args, &out, &errOut); code != 0 || !strings.Contains(out.String(), "--conf-file=/srv/hcb/bootnet/dnsmasq.conf") {
		t.Fatalf("write returned %d %s %s", code, &out, &errOut)
	}
	conf, err := os.ReadFile(filepath.Join(dest, "dnsmasq.conf"))
	if err != nil || !bytes.Contains(conf, []byte("tftp-root=/srv/hcb/bootnet/tftp")) || bytes.Contains(conf, []byte(dir)) {
		t.Fatalf("wrong install path %q %v", conf, err)
	}
	if code := run(args, &out, &errOut); code == 0 {
		t.Fatal("replaced existing bundle")
	}
}

func TestUsage(t *testing.T) {
	for _, tc := range []struct {
		args []string
		code int
	}{
		{[]string{"--help"}, 0},
		{[]string{"--unexpected"}, 2},
		{[]string{"--check"}, 2},
		{[]string{"--out", "test", "unexpected"}, 2},
		{[]string{"--out", "test", "--mode", "unknown"}, 1},
	} {
		var out, errOut bytes.Buffer
		if code := run(tc.args, &out, &errOut); code != tc.code || errOut.Len() == 0 {
			t.Errorf("args %v got %d, stdout %s, stderr %s", tc.args, code, &out, &errOut)
		}
	}
}
