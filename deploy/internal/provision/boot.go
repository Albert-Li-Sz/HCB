package provision

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"time"

	"hcb/deploy/internal/model"
)

const reportFile = private + "/report.json"

// ErrPending is the only condition that causes systemd to retry, and only
// the saved report is replayed. It never reapplies a disk or network plan.
var ErrPending = errors.New("等待装机服务确认，稍后将仅重试上报")

func cloneIdentity(ctx context.Context, t tree) error {
	var password [32]byte
	if _, err := rand.Read(password[:]); err != nil {
		return err
	}
	input := append([]byte(account+":"), hex.EncodeToString(password[:])...)
	input = append(input, '\n')
	if _, err := runInput(ctx, input, "/usr/sbin/chpasswd"); err != nil {
		return err
	}
	if t.installed("usr/bin/ssh-keygen") {
		if _, err := run(ctx, "/usr/bin/ssh-keygen", "-A"); err != nil {
			return err
		}
	}
	return nil
}

func (trust deployTrust) postReport(ctx context.Context, p model.Plan, report model.Report) error {
	raw, err := json.Marshal(report)
	if err != nil {
		return err
	}
	url := p.DeployURL + "/v1/boot/" + p.MachineID + "/report"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(raw))
	if err != nil {
		return errors.New("invalid report endpoint")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+p.Credential)
	// A failed activation restores the old link. Bind only successful reports
	// to the actual IPv4 that was confirmed on the approved Ethernet adapter.
	ip := ""
	if report.Phase == "ready" {
		ip = report.IP
		if p.Network.Mode != "static" {
			// A delayed acknowledgement can cross a DHCP renewal. Keep the
			// original measurement but use the current address of that NIC.
			name, err := device(p.MAC)
			if err != nil {
				return ErrPending
			}
			ip = currentIP(name, "")
			if ip == "" {
				return ErrPending
			}
		}
	}
	resp, err := trust.client(p.DeployURL, ip).Do(req)
	if err != nil {
		return ErrPending
	}
	resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusNoContent:
		return nil
	case resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500:
		return ErrPending
	default:
		return fmt.Errorf("装机服务拒绝上报 (HTTP %d)", resp.StatusCode)
	}
}

type boot struct {
	network
	initialize func(context.Context, tree) error
	send       func(context.Context, model.Plan, model.Report) error
}

func (b boot) check(ctx context.Context, p model.Plan) model.Report {
	r := model.Report{BatchID: p.BatchID, Phase: "failed"}
	if p.Image.Kind == "clone" {
		if err := b.initialize(ctx, b.tree); err != nil {
			r.Message = "无法生成本机凭据，请检查本机身份初始化"
			r.Checks = []model.Check{{Name: "本机身份", OK: false, Detail: brief(err.Error(), 256)}}
			return r
		}
	}
	l, err := b.apply(ctx, p)
	if err != nil {
		r.Message = "网络配置失败，请检查地址冲突、网卡和连通性"
		r.Checks = []model.Check{{Name: "网络配置", OK: false, Detail: brief(err.Error(), 256)}}
		return r
	}
	r.IP = l.IP
	var healthy bool
	r.Checks, healthy = b.health(ctx, p, l, b.run)
	if !healthy {
		r.Message = "必要组件检查失败，请核对本机检查明细"
		return r
	}
	r.Phase = "ready"
	r.Message = "安装完成，网络与 Agent 已就绪"
	for _, c := range r.Checks {
		if !c.OK {
			r.Message = "安装完成，部分检查需要复核"
			break
		}
	}
	if !l.Hydro {
		r.Message = "安装完成，比赛网站暂不可达，待现场核对"
	}
	return r
}

func (b boot) start(ctx context.Context) error {
	path, err := b.path(planFile)
	if err != nil {
		return err
	}
	if _, err = os.Lstat(path); errors.Is(err, fs.ErrNotExist) {
		// A power failure during a later seat change can leave a checkpoint
		// after the original first-boot credential has already been retired.
		stamp, err := b.read(marker, 128)
		if err != nil {
			return errors.New("no installed workstation profile")
		}
		return b.recover(ctx, string(stamp))
	}
	p, err := loadPrivate(path)
	if err != nil {
		return err
	}
	if validProfile(p) != nil || p.State != "installing" || !hex64.MatchString(p.Credential) ||
		p.Token != "" || p.Claim != "" || p.ExpiresAt != 0 || p.Image.Kind != "iso" && p.Image.Kind != "clone" {
		return errors.New("invalid local first-boot profile")
	}
	var report model.Report
	saved, err := b.read(reportFile, 65536)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		report = b.check(ctx, p)
		if err = b.json(reportFile, report); err != nil {
			return err
		}
	case err != nil:
		return err
	default:
		if json.Unmarshal(saved, &report) != nil || report.BatchID != p.BatchID || report.Phase != "ready" && report.Phase != "failed" {
			return errors.New("invalid local first-boot report")
		}
	}
	if report.Phase == "ready" {
		// Local health allows the fixed-site Agent to start even if Deploy
		// temporarily cannot acknowledge. Dynamic mode still needs marker.
		if err = b.write(localState, []byte("ready\n"), 0644); err != nil {
			return err
		}
	}
	if err = b.send(ctx, p, report); err != nil {
		return err
	}
	if report.Phase == "ready" {
		if err = b.write(marker, []byte(p.MAC), 0600); err != nil {
			return err
		}
	}
	if report.Phase == "failed" {
		// The controller can be reachable over another link even when the
		// old profile could not be brought up. Keep recovery authorized.
		if err = b.recover(ctx, p.MAC); err != nil {
			return ErrPending
		}
	}
	if err = b.unlink(planFile); err != nil {
		return err
	}
	if report.Phase != "ready" {
		return errors.New(report.Message)
	}
	if p.SeatNetwork {
		// Also start the optional unit after a delayed report acknowledgement.
		_, err = b.run(ctx, "/usr/bin/systemctl", "--no-block", "start", "hcb-seatnetwork.service")
	}
	return err
}

// FirstBoot is deliberately parameterless except for cancellation. It only
// accepts the root-owned plan staged on this HCB machine, never a URL or
// command supplied on the local command line or over the network.
func FirstBoot(ctx context.Context) error {
	t, err := live()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 135*time.Second)
	defer cancel()
	trust, err := t.trust()
	if err != nil {
		return err
	}
	b := boot{network{t, run, device, trust.verifyLink}, cloneIdentity, trust.postReport}
	return b.start(ctx)
}
