package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"hcb/deploy/internal/model"
	"hcb/deploy/internal/pxe"
)

func TestBootArgs(t *testing.T) {
	cmd := "initrd=initrd boot=hcb netboot=hcb ip=dhcp BOOTIF=01-52-54-00-AA-BB-CC hcb_url=http://10.0.2.2:8090 autoinstall subiquity.autoinstallpath=/run/hcb/autoinstall.yaml ---"
	origin, mac, err := bootArgs(cmd)
	if err != nil || origin != "http://10.0.2.2:8090" || mac != "52:54:00:aa:bb:cc" {
		t.Fatal(origin, mac, err)
	}
	for _, bad := range []string{cmd + " boot=hcb", strings.Replace(cmd, "BOOTIF=01-", "BOOTIF=00-", 1),
		strings.Replace(cmd, "autoinstall ", "", 1), strings.Replace(cmd, "boot=hcb", "boot=casper", 1), strings.Replace(cmd, "/run/hcb", "/cdrom", 1),
		strings.Replace(cmd, "10.0.2.2", "8.8.8.8", 1)} {
		if _, _, err := bootArgs(bad); err == nil {
			t.Errorf("unsafe boot command %q", bad)
		}
	}
}

func TestNoDefaultDisk(t *testing.T) {
	seed, err := autoinstall(nil)
	if err != nil {
		t.Fatal(err)
	}
	text := string(seed)
	for _, s := range []string{"path: \"/dev/hcb-awaiting-authorization\"", "hcb-boot, claim", "hcb-boot, finish", "hcb-boot, failed",
		"icpc-ubuntu-desktop", "search_drivers: false", "refresh-installer:\n  update: false", "primary: []",
		"fallback: offline-install", "geoip: false", "preserve_hostname: true", "users: []",
		"openssl rand -hex 32", "chpasswd", "shutdown: reboot"} {
		if !strings.Contains(text, s) {
			t.Errorf("missing %s", s)
		}
	}
	for _, forbidden := range []string{"largest", "credential", "/dev/sda", "packages:", "sudo", "hydro-machine-tools", "password:"} {
		if strings.Contains(strings.ToLower(text), forbidden) {
			t.Fatalf("unexpected %q in the initial configuration", forbidden)
		}
	}
	d := model.Disk{Name: "/dev/nvme0n1", Serial: "ABC: 55\"yes\"", Size: 64 << 30, Sector: 512}
	got, err := autoinstall(&d)
	if err != nil || !strings.Contains(string(got), `serial: "ABC: 55\"yes\""`) || !strings.Contains(string(got), `path: "/dev/nvme0n1"`) {
		t.Fatal(string(got), err)
	}
	for _, bad := range []model.Disk{{Name: "/dev/sda", Serial: "*", Size: 1}, {Name: "/dev/disk/by-id/other", Serial: "a", Size: 100},
		{Name: "/dev/sda", Serial: "A?1", Size: 1}, {Name: "/dev/vda", Serial: "[0]", Size: 1}, {Name: "/dev/sda1", Serial: "1", Size: 1},
		{Name: "/dev/sda", Serial: "A\nformat", Size: 1}, {Name: "/dev/sda", Size: 1}} {
		if _, err := autoinstall(&bad); err == nil {
			t.Fatal("accepted wildcard or invalid path")
		}
	}
	for _, actual := range [][]model.Disk{nil, {d, d}, {{Name: d.Name, Serial: d.Serial, Size: d.Size + 1}}, {{Name: "/dev/vda", Serial: d.Serial, Size: d.Size}}} {
		if matchDisk(d, actual) == nil {
			t.Fatal("matched an ambiguous or changed disk")
		}
	}
}

func TestPreflight(t *testing.T) {
	c, p := approved(t, "http://10.20.0.2:8090", []byte("abc"))
	p.Image.Size = 7605452800
	source := pxe.Metadata{Size: p.Image.Size, SHA256: p.Image.SHA256}
	inv := model.Inventory{MAC: c.mac, Disks: []model.Disk{p.Disk}, RAM: 12 << 30, Firmware: "BIOS"}
	if err := c.preflight(p, inv, source, 11<<30); err != nil {
		t.Fatal(err)
	}
	if c.preflight(p, inv, source, 8<<30) == nil {
		t.Fatal("would overcommit RAM")
	}
	if c.preflight(p, inv, pxe.Metadata{}, 11<<30) == nil {
		t.Fatal("wrong base ISO")
	}
	p.Image.Kind = "clone"
	if c.preflight(p, inv, source, 11<<30) == nil {
		t.Fatal("legacy BIOS clone accepted")
	}
	inv.Firmware = "UEFI"
	if err := c.preflight(p, inv, source, 9<<30); err != nil {
		t.Fatal(err)
	}
	p.Image.Size = 11 << 30
	if c.preflight(p, inv, source, 12<<30) == nil {
		t.Fatal("exceeds tmpfs capacity")
	}
	p.State = "pending"
	if c.preflight(p, inv, source, 12<<30) == nil {
		t.Fatal("pending session accepted")
	}
	total, free := memory("MemTotal: 12000 kB\nMemFree: 500 kB\nMemAvailable: 10101 kB\n")
	if total != 12000<<10 || free != 10101<<10 {
		t.Fatal("incorrect memory accounting")
	}
}

func TestPrivateFiles(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "session")
	if err := create(path, []byte("start")); err != nil {
		t.Fatal(err)
	}
	if err := create(path, []byte("again")); err == nil {
		t.Fatal("repeat one-time operation accepted")
	}
	if err := replace(path, []byte("end")); err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || read(path) != "end" {
		t.Fatal("private file not replaced safely", err)
	}
}
