package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"hcb/deploy/internal/model"
	"hcb/deploy/internal/pxe"
	"hcb/deploy/internal/transfer"
)

const sessionFile = runDir + "/session"

func create(path string, b []byte) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	return errors.Join(err, f.Close())
}

func replace(path string, b []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".hcb-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func savePlan(p model.Plan) error {
	b, err := json.Marshal(p)
	if err != nil {
		return err
	}
	return replace(planFile, b)
}

func readJSON(path string, dst any) error {
	b, err := os.ReadFile(path)
	if err != nil || len(b) > 65536 || json.Unmarshal(b, dst) != nil {
		return errors.New("missing or invalid private boot metadata")
	}
	return nil
}

func execute(ctx context.Context, action, origin, mac string) error {
	if action == "fetch" {
		var key [32]byte
		if _, err := rand.Read(key[:]); err != nil {
			return err
		}
		if err := create(sessionFile, []byte(hex.EncodeToString(key[:]))); err != nil {
			return err
		}
	}
	token := read(sessionFile)
	if raw, err := hex.DecodeString(token); err != nil || len(raw) != 32 {
		return errors.New("missing boot credential")
	}
	c, err := newController(origin, mac, token)
	if err != nil {
		return err
	}
	defer c.http.CloseIdleConnections()
	if action == "fetch" {
		return c.fetch(ctx)
	}
	var p model.Plan
	if err := readJSON(planFile, &p); err != nil {
		return err
	}
	if p.MAC != mac || p.MachineID != c.machine() || p.DeployURL != origin {
		return errChanged
	}
	switch action {
	case "claim":
		err = c.claimISO(ctx, p)
	case "finish":
		err = finishISO(ctx, p)
		if err == nil {
			c.rebooting(ctx, p)
		}
	case "failed":
		err = errors.New("Ubuntu installation failed")
	default:
		return errors.New("unknown installer step")
	}
	if err != nil {
		_ = c.report(ctx, p.BatchID, "failed", "Ubuntu 安装未完成，请检查此机安装日志。", 0, 0)
	}
	return err
}

func (c *controller) rebooting(ctx context.Context, p model.Plan) {
	fmt.Println("HCB Deploy: installation complete. Reboot from local disk.")
	// The installed first-boot agent has its own credential. A temporary
	// network outage after staging must not strand a completed machine.
	if err := c.report(ctx, p.BatchID, "rebooting", "", 0, 0); err != nil {
		fmt.Println("HCB Deploy: controller offline, awaiting first-boot report")
	}
	_ = os.Remove(planFile)
	_ = os.Remove(sessionFile)
}

func (c *controller) fetch(ctx context.Context) error {
	var source pxe.Metadata
	if err := readJSON(runDir+"/iso.json", &source); err != nil {
		return err
	}
	inv, err := inventory(c.mac)
	if err != nil {
		return err
	}
	fmt.Printf("HCB Deploy: %s  %s  %s  %d MiB RAM  %d eligible disk(s)\n", c.machine(), inv.NIC, inv.Firmware, inv.RAM>>20, len(inv.Disks))
	var p model.Plan
	if err := c.call(ctx, "register", inv, &p); err != nil {
		return err
	}
	fmt.Println("HCB Deploy: waiting for operator approval. No disk changes.")
	var retryUntil time.Time
	for {
		switch p.State {
		case "pending", "paused":
		case "failed":
			if time.Now().After(retryUntil) {
				return errors.New("installation authorization ended")
			}
		case "approved":
			_, available := memory(read("/proc/meminfo"))
			if err := c.preflight(p, inv, source, available); err != nil {
				// Preflight errors describe only hardware and validation,
				// never a remote response, a credential or a file URL.
				_ = c.report(ctx, p.BatchID, "failed", err.Error(), 0, 0)
				return err
			}
			if err := savePlan(p); err != nil {
				return err
			}
			if err := provision(ctx, p.Image.Kind == "clone", ""); err != nil {
				_ = c.report(ctx, p.BatchID, "failed", "Agent、报名或网络设置预检失败。", 0, 0)
				return err
			}
			fmt.Printf("HCB Deploy: approved %s, receiving %s into RAM\n", p.Disk.Name, p.Image.Kind)
			err = c.download(ctx, p, inv.NIC)
			if err == nil {
				return c.startInstall(ctx, p)
			}
			if errors.Is(err, errChanged) {
				return err
			}
			fmt.Println("HCB Deploy:", err)
			message := "传输失败，尚未写盘。可在 15 分钟内重试。"
			if errors.Is(err, transfer.ErrDigest) {
				message = "镜像校验失败，已丢弃。可在 15 分钟内重试。"
			}
			report := model.Report{BatchID: p.BatchID, Phase: "failed", Message: message, Retryable: true}
			if reportErr := c.call(ctx, "report", report, nil); reportErr != nil {
				return err
			}
			fmt.Println("HCB Deploy: waiting up to 15 minutes for operator retry")
			retryUntil = time.Now().Add(15 * time.Minute)
		default:
			return errors.New("installation not authorized")
		}
		if err := delay(ctx, 3*time.Second); err != nil {
			return err
		}
		p, err = c.get(ctx)
		if err != nil {
			return err
		}
	}
}

func (c *controller) download(ctx context.Context, p model.Plan, nic string) error {
	f, err := os.OpenFile(imageFile, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	err = c.receive(ctx, p, nic, f)
	if err == nil {
		err = f.Chmod(0400)
	}
	if err = errors.Join(err, f.Close()); err != nil {
		_ = os.Remove(imageFile)
		return err
	}
	fmt.Println("HCB Deploy: image SHA-256 verified")
	// The asynchronous, rate-limited progress worker may have last sent
	// e.g. 97%. The desktop installer can take minutes to start. Mark the
	// verified transfer complete without implying any permission to write.
	_ = c.report(ctx, p.BatchID, "verify", "", p.Image.Size, p.Image.Size)
	return nil
}

func (c *controller) startInstall(ctx context.Context, p model.Plan) (err error) {
	defer func() {
		if err != nil {
			_ = c.report(ctx, p.BatchID, "failed", "安装预检或写盘失败，请现场核对目标盘与安装日志。", 0, 0)
		}
	}()
	switch p.Image.Kind {
	case "iso":
		seed, err := autoinstall(nil)
		if err != nil {
			return err
		}
		return create(runDir+"/autoinstall.yaml", seed)
	case "clone":
		if err := c.restore(ctx, p); err != nil {
			return err
		}
		c.rebooting(ctx, p)
		return nil
	default:
		return errors.New("unknown image kind")
	}
}
