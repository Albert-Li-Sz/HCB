package pxe

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

func TestNewcAlignment(t *testing.T) {
	var out bytes.Buffer
	a := newc{w: &out}
	for i := 0; i < 16; i++ {
		name := fmt.Sprintf("opt/hcb/%s", bytes.Repeat([]byte("x"), i/4))
		data := bytes.Repeat([]byte("z"), i)
		start := out.Len()
		if err := a.data(name, 0100755, data); err != nil {
			t.Fatal(err)
		}
		buf := out.Bytes()[start:]
		field := func(offset int) int {
			x, err := strconv.ParseInt(string(buf[offset:offset+8]), 16, 64)
			if err != nil {
				t.Fatal(err)
			}
			return int(x)
		}
		if len(buf)%4 != 0 || string(buf[:6]) != "070701" || field(6) != i+1 || field(14) != 0100755 ||
			field(54) != i || field(94) != len(name)+1 || string(buf[110:110+len(name)+1]) != name+"\x00" {
			t.Fatalf("invalid cpio record %q", buf)
		}
		base := (110 + len(name) + 1 + 3) &^ 3
		if !bytes.Equal(buf[base:base+i], data) || len(buf)-base-i > 3 {
			t.Fatal("bad payload alignment")
		}
	}
	if err := a.add("TRAILER!!!", 0, 0, nil); err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(out.Bytes(), []byte("TRAILER!!!\x00")) || out.Len()%4 != 0 {
		t.Fatal("missing cpio trailer")
	}
}

func TestPreparationRefusesOverwrite(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "usb.iso")
	if err := os.WriteFile(path, []byte("preserved"), 0600); err != nil {
		t.Fatal(err)
	}
	o := PrepareOptions{Dir: dir, ISO: path, Boot: path, Provision: path, Agent: path, Installer: path}
	if _, err := Prepare(context.Background(), o); err == nil {
		t.Fatal("would overwrite existing assets")
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != "preserved" {
		t.Fatal("source changed")
	}
	if err := checkCatalog(path); err == nil {
		t.Fatal("accepted stock desktop ISO")
	}
	if err := validateKernel(path); err == nil {
		t.Fatal("accepted invalid kernel")
	}
	if err := os.WriteFile(path, []byte("- id: icpc-ubuntu-desktop-minimal\n  id: icpc-ubuntu-desktop\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := checkCatalog(path); err != nil {
		t.Fatal(err)
	}
}

func TestOverlayRejectsUntrustedInputs(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "input")
	if err := os.WriteFile(path, []byte("ordinary text"), 0600); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	a := newc{w: &out}
	if a.file("opt/hcb-boot/hcb-boot", path, "hcb/deploy/cmd/hcb-boot") == nil {
		t.Fatal("accepted a non-executable boot client")
	}
	if a.file("opt/hcb-boot/package/install-contest-agent.py", path, "") == nil {
		t.Fatal("accepted an unrelated installer")
	}
	if out.Len() != 0 {
		t.Fatal("wrote invalid input to the archive")
	}
	if err := a.add("oversized", 0100755, 1<<30+1, nil); err == nil {
		t.Fatal("accepted an oversized archive member")
	}
	if err := a.add("truncated", 0100755, 2, bytes.NewReader([]byte("x"))); err == nil {
		t.Fatal("accepted a truncated archive member")
	}
	link := filepath.Join(dir, "initrd")
	if err := os.Symlink(path, link); err != nil {
		t.Skip("symlinks unavailable")
	}
	if err := overlay(link, Metadata{}, PrepareOptions{}); err == nil {
		t.Fatal("appended to a symlink")
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != "ordinary text" {
		t.Fatal("modified source via a symlink")
	}
}

func TestInitrdDisablesAutoSwapBeforeAuthorizing(t *testing.T) {
	// Stop before injecting binaries. Inspect only the production early
	// hooks appended to a temporary, deliberately unaligned sample.
	name := filepath.Join(t.TempDir(), "initrd")
	original := []byte("Ubuntu base")
	if err := os.WriteFile(name, original, 0600); err != nil {
		t.Fatal(err)
	}
	if err := overlay(name, Metadata{Size: 1234}, PrepareOptions{}); err == nil {
		t.Fatal("accepted missing boot tools")
	}
	got, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(got, append(original, 0)) || !bytes.HasPrefix(got[12:], []byte("070701")) {
		t.Fatal("changed Ubuntu's base initrd or failed to align the overlay")
	}
	for _, want := range []string{"scripts/hcb\x00", "scripts/casper-bottom/13swap\x00", "#!/bin/sh\nexit 0\n",
		"mount -t tmpfs", "hcb-boot fetch", "opt/hcb-boot/iso.json\x00", `"size":1234`} {
		if !bytes.Contains(got, []byte(want)) {
			t.Errorf("missing early boot guard %q", want)
		}
	}
}
