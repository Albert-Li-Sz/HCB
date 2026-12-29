package bootnet

import (
	"bytes"
	"crypto/sha256"
	"debug/pe"
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func sampleLoaders(t *testing.T) (Config, []byte, []byte) {
	t.Helper()
	c := example()
	dir := t.TempDir()
	c.BIOS = filepath.Join(dir, "legacy.kpxe")
	c.UEFI = filepath.Join(dir, "snponly.efi")
	bios := make([]byte, 8192)
	copy(bios, "\xea\x05\x00\xc0\x07!PXE\x00PXENV+")
	// A minimal fixture, never executable. The headers describe a PE32+ EFI
	// application with one section and an iPXE identification string.
	efi := make([]byte, 8192)
	copy(efi, "MZ")
	efi[0x3c] = 64
	copy(efi[64:], "PE\x00\x00")
	binary.LittleEndian.PutUint16(efi[68:], pe.IMAGE_FILE_MACHINE_AMD64)
	efi[70], efi[84] = 1, 240
	h := efi[88:]
	binary.LittleEndian.PutUint16(h, 0x20b)
	h[68], h[108] = pe.IMAGE_SUBSYSTEM_EFI_APPLICATION, 16
	copy(h[240:], ".text")
	binary.LittleEndian.PutUint32(h[256:], 512)
	binary.LittleEndian.PutUint32(h[260:], 1024)
	copy(efi[1024:], "iPXE")
	for path, data := range map[string][]byte{c.BIOS: bios, c.UEFI: efi} {
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	return c, bios, efi
}

func TestBundle(t *testing.T) {
	c, bios, efi := sampleLoaders(t)
	c.BIOSHash = fmt.Sprintf("%X", sha256.Sum256(bios))
	c.UEFIHash = fmt.Sprintf("%x", sha256.Sum256(efi))
	b, err := Prepare(c)
	if err != nil {
		t.Fatal(err)
	}
	// After validation, replacing a source file must not alter the output.
	if err := os.WriteFile(c.BIOS, nil, 0600); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(t.TempDir(), "new")
	if err := b.Write(dir); err != nil {
		t.Fatal(err)
	}
	if err := b.Write(dir); err == nil {
		t.Fatal("overwrote existing directory")
	}
	want := map[string][]byte{
		"dnsmasq.conf":       []byte(rendered(t, c)),
		"tftp/undionly.kpxe": bios,
		"tftp/ipxe.efi":      efi,
		"tftp/autoexec.ipxe": []byte("#!ipxe\nisset ${netX/ip} || dhcp || exit\nchain --replace http://10.20.0.2:8090/pxe/boot.ipxe || exit\n"),
	}
	for name, data := range want {
		path := filepath.Join(dir, name)
		got, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(got, data) {
			t.Fatalf("%s wrong data or error %v", name, err)
		}
		if !strings.Contains(b.Checksums(), fmt.Sprintf("%x  %s\n", sha256.Sum256(got), name)) {
			t.Fatalf("missing checksum %s", name)
		}
	}
	manifest, err := os.ReadFile(filepath.Join(dir, "SHA256SUMS"))
	if err != nil || string(manifest) != b.Checksums() || strings.Count(string(manifest), "\n") != len(want) {
		t.Fatalf("unexpected manifest %s, %v", manifest, err)
	}
	files, err := os.ReadDir(filepath.Join(dir, "tftp"))
	if err != nil || len(files) != 3 {
		t.Fatalf("unexpected files in TFTP root %v, %v", files, err)
	}
}

func TestBadInputs(t *testing.T) {
	c, _, efi := sampleLoaders(t)
	for _, tc := range []struct {
		field string
		value string
	}{
		{"bios", c.UEFI},
		{"uefi", c.BIOS},
		{"bios", filepath.Dir(c.BIOS)},
		{"uefi", filepath.Join(t.TempDir(), "absent")},
		{"bios-pin", strings.Repeat("0", 64)},
		{"uefi-pin", "abc"},
	} {
		cfg := c
		switch tc.field {
		case "bios":
			cfg.BIOS = tc.value
		case "uefi":
			cfg.UEFI = tc.value
		case "bios-pin":
			cfg.BIOSHash = tc.value
		case "uefi-pin":
			cfg.UEFIHash = tc.value
		}
		if _, err := Prepare(cfg); err == nil {
			t.Errorf("accepted incorrect %s", tc.field)
		}
	}
	for name, mutate := range map[string]func([]byte){
		"ARM":             func(b []byte) { binary.LittleEndian.PutUint16(b[68:], pe.IMAGE_FILE_MACHINE_ARM64) },
		"not EFI":         func(b []byte) { b[88+68] = 3 },
		"missing section": func(b []byte) { b[70] = 0 },
		"truncated":       func(b []byte) { binary.LittleEndian.PutUint32(b[88+260:], uint32(len(b))) },
		"not iPXE":        func(b []byte) { b[1024] = 0 },
	} {
		damaged := bytes.Clone(efi)
		mutate(damaged)
		if efiAMD64(damaged) {
			t.Errorf("accepted invalid loader %s", name)
		}
	}
}
