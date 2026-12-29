package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"hcb/deploy/internal/clone"
	"hcb/deploy/internal/model"
)

// Subiquity copies the seed to /autoinstall.yaml and reads it again after
// early-commands. The initial selector cannot match a disk. Only a successful
// one-shot claim replaces it with the exact path and udev serial. Installer
// logs can contain this YAML, so never put a bearer, token or plan in it.
func autoinstall(disk *model.Disk) ([]byte, error) {
	d := model.Disk{Name: "/dev/hcb-awaiting-authorization", Serial: "NOT-AUTHORIZED"}
	if disk != nil {
		if err := matchDisk(*disk, []model.Disk{*disk}); err != nil {
			return nil, err
		}
		d = *disk
	}
	// JSON-quoted strings are valid scalar values in YAML.
	path, _ := json.Marshal(d.Name)
	serial, _ := json.Marshal(d.Serial)
	return []byte(fmt.Sprintf(`version: 1
source:
  id: icpc-ubuntu-desktop
  search_drivers: false
refresh-installer:
  update: false
apt:
  # Keep the controller link up, but never elect an online package mirror.
  mirror-selection:
    primary: []
  fallback: offline-install
  geoip: false
locale: en_US.UTF-8
keyboard:
  layout: us
timezone: Asia/Shanghai
early-commands:
  - [/opt/hcb-boot/hcb-boot, claim]
storage:
  swap:
    size: 0
  layout:
    name: direct
    sizing-policy: all
    match:
      path: %s
      serial: %s
user-data:
  preserve_hostname: true
  users: []
late-commands:
  - |
    curtin in-target --target=/target -- bash -ec '
      useradd -m -s /bin/bash -G audio,video,plugdev contestant
      password="$(openssl rand -hex 32)"
      printf "contestant:%%s\n" "$password" | chpasswd
    '
  - [/opt/hcb-boot/hcb-boot, finish]
error-commands:
  - [/opt/hcb-boot/hcb-boot, failed]
shutdown: reboot
`, path, serial)), nil
}

const (
	planFile   = runDir + "/plan.json"
	imageFile  = runDir + "/cache/image"
	liveConfig = "/autoinstall.yaml"
)

func provision(ctx context.Context, isClone bool, target string) error {
	args := []string{"stage", "--plan", planFile, "--package", runDir + "/package"}
	if _, err := os.Lstat(runDir + "/ca.pem"); err == nil {
		args = append(args, "--ca", runDir+"/ca.pem")
	} else if !os.IsNotExist(err) {
		return err
	}
	if isClone {
		args = append(args, "--clone")
	}
	if target == "" {
		args = append(args, "--check")
	} else {
		args = append(args, "--target", target)
	}
	cmd := exec.CommandContext(ctx, toolDir+"/hcb-provision", args...)
	// hcb-provision returns local diagnostics independent of confidential
	// plan values. Keep the reason on the machine. The controller receives
	// only the fixed, phase-specific error below.
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		if target == "" {
			return errors.New("Agent, enrollment or network preflight failed")
		}
		return errors.New("offline provisioning failed")
	}
	return nil
}

func (c *controller) claim(ctx context.Context, p model.Plan, disks []model.Disk) (model.Plan, error) {
	var result model.Plan
	if p.State != "approved" || p.MachineID != c.machine() || p.MAC != c.mac ||
		p.DeployURL != c.origin || p.BatchID == "" || p.Claim == "" {
		return result, errChanged
	}
	if err := matchDisk(p.Disk, disks); err != nil {
		return result, err
	}
	req := model.Claim{BatchID: p.BatchID, Claim: p.Claim, Disk: p.Disk, SHA256: p.Image.SHA256}
	if err := c.call(ctx, "claim", req, &result); err != nil {
		return model.Plan{}, err
	}
	if result.State != "installing" || result.Claim != "" || result.Credential == "" || !sameAssignment(result, p) {
		return model.Plan{}, errors.New("claim response does not match the approved installation")
	}
	return result, nil
}

// Both paths take exactly one step from a verified image to a one-time
// claim. No destructive command is exposed through a CLI flag or HTTP key.
func (c *controller) authorize(ctx context.Context, p model.Plan) error {
	if err := provision(ctx, p.Image.Kind == "clone", ""); err != nil {
		return err
	}
	if err := c.checkApproval(ctx, p); err != nil {
		return err
	}
	// A lost response or a restarted installer must fail closed locally too.
	if err := create(runDir+"/claim-started", []byte("1\n")); err != nil {
		return errors.New("refusing repeat claim")
	}
	inv, err := inventory(c.mac)
	if err != nil {
		return err
	}
	accepted, err := c.claim(ctx, p, inv.Disks)
	if err != nil {
		return err
	}
	if err := savePlan(accepted); err != nil {
		return err
	}
	return provision(ctx, p.Image.Kind == "clone", "")
}

func (c *controller) claimISO(ctx context.Context, p model.Plan) error {
	seed, _ := autoinstall(nil)
	if p.Image.Kind != "iso" || read(liveConfig) != strings.TrimSpace(string(seed)) {
		return errors.New("unexpected installer seed")
	}
	// Match the ISO loop mount from this RAM cache, never local USB media.
	device := mountDevice("/cdrom")
	if device == "" || read(filepath.Join(device, "loop/backing_file")) != imageFile {
		return errors.New("unexpected live installation media")
	}
	data, err := autoinstall(&p.Disk)
	if err != nil {
		return err
	}
	if err := c.authorize(ctx, p); err != nil {
		return err
	}
	if err := replace(liveConfig, data); err != nil {
		return err
	}
	return nil
}

// Use the kernel mount's major:minor number rather than a display name or
// a /dev/disk/by-... symlink chosen by the installer.
func mountDevice(target string) string {
	for _, row := range strings.Split(read("/proc/self/mountinfo"), "\n") {
		fields := strings.Fields(row)
		if len(fields) > 5 && fields[3] == "/" && fields[4] == target {
			device, err := filepath.EvalSymlinks("/sys/dev/block/" + fields[2])
			if err == nil {
				return device
			}
		}
	}
	return ""
}

func finishISO(ctx context.Context, p model.Plan) error {
	if p.State != "installing" || p.Image.Kind != "iso" || p.Credential == "" {
		return errChanged
	}
	root := mountDevice("/target")
	if root == "" || read(filepath.Join(root, "partition")) == "" ||
		"/dev/"+filepath.Base(filepath.Dir(root)) != p.Disk.Name {
		return errors.New("installer target is not a partition of the approved disk")
	}
	return provision(ctx, false, "/target")
}

func (c *controller) restore(ctx context.Context, p model.Plan) error {
	progress, stopProgress := c.installProgress(ctx, p.BatchID)
	defer stopProgress()
	req := clone.RestoreRequest{
		Image: imageFile, SHA256: p.Image.SHA256, Device: p.Disk.Name, Serial: p.Disk.Serial,
		Size: p.Disk.Size, Confirm: clone.ConfirmRestore(p.Disk.Serial),
		Progress: progress,
		Authorize: func(m clone.Manifest) error {
			if m.Size != p.Disk.Size || m.Sector != p.Disk.Sector || m.Bytes != p.Image.Size || m.SHA256 != p.Image.SHA256 {
				return errors.New("clone integrity, capacity or logical sector size mismatch")
			}
			return c.authorize(ctx, p)
		},
	}
	if err := clone.Run(ctx, req, func(root string) error { return provision(ctx, true, root) }); err != nil {
		return fmt.Errorf("clone restoration failed: %w", err)
	}
	return create(runDir+"/clone-complete", []byte("1\n"))
}

// A clone is already verified in RAM and authorized when the first block is
// written. A disconnected console must not add an HTTP timeout to each block
// of the restore. Keep at most one pending status and drain the worker before
// the terminal "failed" or "rebooting" event.
func (c *controller) installProgress(parent context.Context, batch string) (func(int64, int64), func()) {
	type status struct{ done, total int64 }
	ctx, cancel := context.WithCancel(parent)
	pending := make(chan status, 1)
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		for {
			select {
			case <-ctx.Done():
				return
			case x := <-pending:
				_ = c.report(ctx, batch, "installing", "", x.done, x.total)
			}
		}
	}()
	var last time.Time
	return func(n, total int64) {
			if total <= 0 || time.Since(last) < 4*time.Second {
				return
			}
			last = time.Now()
			fmt.Printf("HCB Deploy: restoring %d%%\n", 100*n/total)
			select {
			case pending <- status{n, total}:
			default:
			}
		}, func() {
			cancel()
			<-stopped
		}
}
