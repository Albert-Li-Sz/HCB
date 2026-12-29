package clone

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

const swapHeader = "Filename\tType\tSize\tUsed\tPriority\n"
const mountFixture = `27 1 0:1 / / rw relatime - tmpfs tmpfs rw
28 27 8:2 / /mnt/space\040root ro,relatime - ext4 /dev/disk/by-uuid/uuid ro,errors=remount-ro
29 27 8:1 / /mnt/efi ro,nosuid,noexec shared:6 - vfat /dev/sda1 ro
`

func TestMountAndSwapIdentity(t *testing.T) {
	const active = swapHeader + `/dev/disk/by-id/swap partition 1024 0 -2
/mnt/extra\040disk/swapfile file 1024 0 -3
`
	resolve := func(path string) (string, error) {
		switch path {
		case "/dev/disk/by-id/swap":
			return "8:3", nil
		case "/mnt/extra disk/swapfile":
			return "8:4", nil
		}
		return "", errors.New("unknown")
	}
	s, err := parseState(strings.NewReader(mountFixture), strings.NewReader(active), resolve)
	if err != nil {
		t.Fatal(err)
	}
	if !s.swap["8:3"] || !s.swap["8:4"] || s.swap["8:1"] {
		t.Fatal(s.swap)
	}
	d := hardware{dev: "8:0", parts: []block{{dev: "8:1", number: 1}, {dev: "8:2", number: 2}}}
	if d.idle(s) {
		t.Fatal("mounted child considered inactive")
	}
	root, esp, err := sourceMounts(d, s, "/mnt/space root", "/mnt/efi")
	if err != nil || root.number != 2 || esp.number != 1 {
		t.Fatalf("%#v %#v %v", root, esp, err)
	}
	for _, bad := range []string{
		mountFixture + "31 28 0:12 / /mnt/space\\040root/proc ro - proc proc ro\n",
		mountFixture + "31 28 8:2 / /other ro - ext4 /dev/sda2 ro\n",
		strings.Replace(mountFixture, "ro,nosuid", "rw,nosuid", 1),
		strings.Replace(mountFixture, "/dev/sda1 ro", "/dev/sda1 rw", 1),
		strings.Replace(mountFixture, "8:2 / ", "8:2 /dir ", 1),
		strings.Replace(mountFixture, "8:2 / ", "8:7 / ", 1),
		strings.Replace(mountFixture, "8:1 / ", "8:2 / ", 1),
		strings.Replace(mountFixture, " - vfat ", " - btrfs ", 1),
	} {
		s, err := parseState(strings.NewReader(bad), strings.NewReader(swapHeader), resolve)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := sourceMounts(d, s, "/mnt/space root", "/mnt/efi"); err == nil {
			t.Fatal("mounted source admitted", bad)
		}
	}
	for _, v := range [][2]string{{"bad", swapHeader}, {"", swapHeader}, {mountFixture, ""}, {mountFixture, swapHeader + "bad"}, {mountFixture, swapHeader + "/unresolved file 0 0 0"}} {
		if _, err := parseState(strings.NewReader(v[0]), strings.NewReader(v[1]), resolve); err == nil {
			t.Fatal("bad mount/swap information")
		}
	}
}

func fakeDisk(t *testing.T, sys, name, dev, serial string) {
	t.Helper()
	dir := filepath.Join(sys, name)
	for path, value := range map[string]string{
		"dev": dev, "device/serial": serial, "device/model": "Virtual test", "size": "2097152", "queue/logical_block_size": "512", "ro": "0", "removable": "0",
	} {
		putFile(t, dir, path, []byte(value+"\n"))
	}
	if err := os.Mkdir(filepath.Join(dir, "holders"), 0700); err != nil {
		t.Fatal(err)
	}
}

func TestSysfsGuard(t *testing.T) {
	sys, udev := t.TempDir(), t.TempDir()
	fakeDisk(t, sys, "sda", "8:0", "serial-fallback")
	fakeDisk(t, sys, "loop0", "7:0", "not a target")
	fakeDisk(t, sys, "nvme0n1", "259:0", "NVM")
	dev := "259:1"
	for path, value := range map[string]string{
		"partition": "1", "dev": dev, "start": "2048", "size": "131072",
	} {
		putFile(t, sys, "nvme0n1/nvme0n1p1/"+path, []byte(value))
	}
	if err := os.Mkdir(filepath.Join(sys, "nvme0n1/nvme0n1p1/holders"), 0700); err != nil {
		t.Fatal(err)
	}
	putFile(t, udev, "b8:0", []byte("E:ID_SERIAL=HCB_001\nE:ID_SERIAL_SHORT=001\n"))
	devices, err := inventory(sys, udev, state{})
	if err != nil || len(devices) != 2 {
		t.Fatalf("%+v %v", devices, err)
	}
	nvme, sda := devices[0], devices[1]
	if nvme.Serial != "NVM" || len(nvme.parts) != 1 || nvme.parts[0].start != 1<<20 || nvme.parts[0].size != 64<<20 || nvme.parts[0].path != "/dev/nvme0n1p1" ||
		sda.Serial != "HCB_001" || sda.Sector != 512 || sda.Size != 1<<30 || sda.Model != "Virtual test" {
		t.Fatal(devices)
	}
	if nvme.idle(state{mounts: []mount{{dev: dev}}}) || !sda.idle(state{mounts: []mount{{dev: dev}}}) {
		t.Fatal("ownership check")
	}
	expect := func(n int, s state) {
		t.Helper()
		list, err := inventory(sys, udev, s)
		if err != nil || len(list) != n {
			t.Fatalf("wanted %d devices, got %+v %v", n, list, err)
		}
	}
	expect(1, state{swap: map[string]bool{dev: true}})
	expect(1, state{swap: map[string]bool{"8:0": true}})
	fakeDisk(t, sys, "vda", "254:0", "HCB_001")
	expect(1, state{})
	putFile(t, sys, "vda/device/serial", nil)
	putFile(t, sys, "vda/serial", []byte("virtio-serial"))
	expect(3, state{})
	putFile(t, sys, "vda/removable", []byte("1"))
	expect(2, state{})
	putFile(t, sys, "sda/ro", []byte("1"))
	expect(1, state{})
	putFile(t, sys, "nvme0n1/nvme0n1p1/holders/dm-0", nil)
	expect(0, state{})
}

func TestLinuxNodeValidation(t *testing.T) {
	if number(0x801) != "8:1" || number(0x10301) != "259:1" || number(0x100801) != "8:257" {
		t.Fatal("Linux dev_t decoding")
	}
	path := filepath.Join(t.TempDir(), "regular")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		t.Fatal(err)
	}
	if checkBlock(info, "0:0") == nil {
		t.Fatal("accepted regular disk")
	}
	if dev, err := deviceNumber(path); err != nil || dev != number(uint64(info.Sys().(*syscall.Stat_t).Dev)) {
		t.Fatal(dev, err)
	}
	if _, err := io.WriteString(f, "abcdef"); err != nil {
		t.Fatal(err)
	}
	if _, err := makeSparse(path, 1<<30); err == nil {
		t.Fatal("overwrote regular file")
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "abcdef" {
		t.Fatal("changed existing file")
	}
}
