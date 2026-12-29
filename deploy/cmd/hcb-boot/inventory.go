package main

import (
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"

	"hcb/deploy/internal/clone"
	"hcb/deploy/internal/model"
	"hcb/deploy/internal/pxe"
	"hcb/deploy/internal/transfer"
)

func memory(data string) (total, available int64) {
	for _, line := range strings.Split(data, "\n") {
		fields := strings.Fields(line)
		if len(fields) != 3 || fields[2] != "kB" {
			continue
		}
		n, err := strconv.ParseInt(fields[1], 10, 50)
		if err != nil || n < 0 {
			continue
		}
		switch fields[0] {
		case "MemTotal:":
			total = n << 10
		case "MemAvailable:":
			available = n << 10
		}
	}
	return total, available
}

func read(name string) string {
	b, _ := os.ReadFile(name)
	return strings.TrimSpace(string(b))
}

func inventory(mac string) (model.Inventory, error) {
	inv := model.Inventory{MAC: mac, Firmware: "BIOS", Disks: []model.Disk{}}
	ifaces, err := net.Interfaces()
	if err != nil {
		return inv, err
	}
	for _, nic := range ifaces {
		if nic.HardwareAddr.String() == mac && nic.Flags&net.FlagUp != 0 && nic.Flags&net.FlagLoopback == 0 {
			if inv.NIC != "" {
				return inv, errors.New("ambiguous network adapter")
			}
			inv.NIC = nic.Name
		}
	}
	if inv.NIC == "" {
		return inv, errors.New("PXE adapter not active")
	}
	inv.UUID = read("/sys/class/dmi/id/product_uuid")
	inv.Serial = read("/sys/class/dmi/id/product_serial")
	total, available := memory(read("/proc/meminfo"))
	inv.RAM, inv.AvailableRAM = total, &available
	if _, err := os.Stat("/sys/firmware/efi"); err == nil {
		inv.Firmware = "UEFI"
	}
	for _, line := range strings.Split(read("/proc/cpuinfo"), "\n") {
		k, v, ok := strings.Cut(line, ":")
		if ok && strings.TrimSpace(k) == "model name" {
			inv.CPU = strings.TrimSpace(v)
			break
		}
	}
	disks, err := clone.Disks()
	if err != nil {
		return inv, fmt.Errorf("disks: %w", err)
	}
	if len(disks) > 16 {
		return inv, errors.New("too many disks for a workstation")
	}
	inv.Disks = append(inv.Disks, disks...)
	return inv, nil
}

// Match both identity and capacity, never an index or a "largest disk" rule.
// Subiquity interprets * ? [] as glob patterns, so reject them even in a
// serial observed locally. The second probe happens just before claiming.
func matchDisk(d model.Disk, disks []model.Disk) error {
	if clone.ValidateDisk(d) != nil || d.Sector == 0 || strings.ContainsAny(d.Serial, "*?[]") {
		return errors.New("invalid disk identity")
	}
	found := 0
	for _, seen := range disks {
		if seen.Name != d.Name && seen.Serial != d.Serial {
			continue
		}
		if seen.Name != d.Name || seen.Serial != d.Serial || seen.Size != d.Size || seen.Sector != d.Sector {
			return errors.New("disk identity or capacity changed")
		}
		found++
	}
	if found != 1 {
		return errors.New("approved disk missing, in use or ambiguous")
	}
	return nil
}

func stream(img model.Image) transfer.Stream {
	return transfer.Stream{ID: img.StreamID, Size: img.Size, SHA256: img.SHA256, Group: img.Group}
}

func (c *controller) preflight(p model.Plan, inv model.Inventory, source pxe.Metadata, available int64) error {
	if p.State != "approved" || p.MAC != inv.MAC || p.MachineID != c.machine() || p.BatchID == "" || p.DeployURL != c.origin ||
		p.Claim == "" || p.Credential != "" || p.Token != "" {
		return errors.New("missing or invalid approval")
	}
	if err := matchDisk(p.Disk, inv.Disks); err != nil {
		return err
	}
	img := p.Image
	if !c.imageURL(img.URL) || img.JoinSeconds < 0 || img.JoinSeconds > 600 || img.BytesPerSecond < 0 || transfer.Validate(stream(img)) != nil {
		return errors.New("invalid image source")
	}
	switch img.Kind {
	case "iso":
		if p.Disk.Size < 32<<30 {
			return errors.New("ISO installation requires a disk of at least 32 GiB")
		}
		if img.SHA256 != source.SHA256 || img.Size != source.Size {
			return errors.New("ISO differs from this boot environment")
		}
	case "clone":
		if inv.Firmware != "UEFI" {
			return errors.New("clone installation requires UEFI")
		}
	default:
		return errors.New("unsupported installation image")
	}
	inv.AvailableRAM = &available // recheck the local value, not the registration snapshot
	if need, gap := inv.MemoryRequirements(img); gap > 0 {
		return fmt.Errorf("insufficient RAM: need %d MiB available, have %d MiB, short %d MiB including physical limit", (need+(1<<20)-1)>>20, available>>20, (gap+(1<<20)-1)>>20)
	}
	return nil
}
