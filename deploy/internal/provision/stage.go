package provision

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"hcb/deploy/internal/model"
	"hcb/deploy/internal/seatnetwork"
)

const firstUnit = `[Unit]
Description=Initialize and check this HCB contest workstation
ConditionPathExists=|/var/lib/hcb-deploy/plan.json
ConditionPathExists=|/var/lib/hcb-deploy/network.pending
Wants=NetworkManager.service
After=NetworkManager.service cloud-init-local.service ssl-cert.service
Before=display-manager.service ssh.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/hcb-provision first-boot
TimeoutStartSec=180
Restart=on-failure
RestartPreventExitStatus=1
RestartSec=30
UMask=0077
PrivateTmp=true
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
`

type publicConfig struct {
	model.Scope
	Room       bool `json:"room"`
	TrustedLAN bool `json:"trustedLAN,omitempty"`
}
type enrollment struct {
	model.Scope
	MachineID  string `json:"machineId"`
	Token      string `json:"token"`
	Seat       string `json:"seat,omitempty"`
	ExpiresAt  int64  `json:"expiresAt"`
	TrustedLAN bool   `json:"trustedLAN,omitempty"`
}

func scope(p model.Plan) model.Scope {
	return model.Scope{Server: p.Server, Tid: p.Tid, SiteID: p.SiteID}
}

func configJSON(p model.Plan) []byte {
	raw, _ := json.Marshal(publicConfig{scope(p), true, p.TrustedLAN})
	return append(raw, '\n')
}

func (t tree) writeEnrollment(p model.Plan, user owner) error {
	dir := filepath.Dir(enrollmentPath)
	path, err := t.path(dir)
	if err != nil {
		return err
	}
	if _, err := os.Lstat(path); !errors.Is(err, fs.ErrNotExist) {
		return errors.New("unexpected existing Agent profile, use a fresh contestant account")
	}
	if p.Token == "" {
		return nil
	}
	if err = t.mkdir(home+"/.config", 0700); err != nil {
		return err
	}
	if err = give(filepath.Dir(path), user); err != nil {
		return err
	}
	if err = t.mkdir(dir, 0700); err != nil {
		return err
	}
	if err = give(path, user); err != nil {
		return err
	}
	if err = t.json(enrollmentPath, enrollment{scope(p), p.MachineID, p.Token, p.Seat, p.ExpiresAt, p.TrustedLAN}); err != nil {
		return err
	}
	return give(filepath.Join(t.root, enrollmentPath), user)
}

// Keep the vendor's language, browser, and desktop settings intact. Replace
// only the HCB toolbar entry and its matching homepage, including on clones.
func (t tree) firefox(contest string) ([]byte, error) {
	raw, err := t.read(policies, 2<<20)
	if err != nil {
		return nil, err
	}
	var doc map[string]any
	if json.Unmarshal(raw, &doc) != nil {
		return nil, errors.New("invalid Firefox policies")
	}
	p, ok := doc["policies"].(map[string]any)
	if !ok {
		return nil, errors.New("invalid Firefox policies")
	}
	items, ok := p["Bookmarks"].([]any)
	if !ok {
		return nil, errors.New("expected an HCB Firefox bookmark")
	}
	const title = "HCB 比赛入口"
	list := make([]any, 0, len(items)+1)
	if contest != "" {
		list = append(list, map[string]any{"Title": title, "URL": contest, "Placement": "toolbar"})
	}
	prev := "about:blank"
	for _, entry := range items {
		b, ok := entry.(map[string]any)
		if !ok {
			return nil, errors.New("invalid Firefox bookmark")
		}
		if b["Title"] == title {
			prev, _ = b["URL"].(string)
			continue
		}
		list = append(list, entry)
	}
	p["Bookmarks"] = list
	p["DisplayBookmarksToolbar"] = "always"
	if homepage, ok := p["Homepage"].(map[string]any); ok && (homepage["URL"] == prev || homepage["URL"] == "https://domjudge/") {
		if contest == "" {
			contest = "about:blank"
		}
		homepage["URL"] = contest
	}
	data, err := json.MarshalIndent(doc, "", "  ")
	return append(data, '\n'), err
}

// copyFile streams the two executables rather than materializing another
// complete copy of either binary in the initramfs heap.
func copyFile(src, dst string) error {
	source, err := os.Open(src)
	if err != nil {
		return err
	}
	defer source.Close()
	f, err := os.CreateTemp(filepath.Dir(dst), ".hcb-bin-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	written, err := io.Copy(f, io.LimitReader(source, (128<<20)+1))
	if err == nil && written > 128<<20 {
		err = errors.New("unexpected executable size")
	}
	if err == nil {
		err = f.Chmod(0755)
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return publish(f.Name(), dst)
}

func (t tree) installBinary(src, rel string) error {
	dst, err := t.path(rel)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
		return err
	}
	return copyFile(src, dst)
}

func (t tree) installFresh(a Assets, p model.Plan) error {
	userHome, err := t.path(home)
	if err != nil {
		return err
	}
	if st, err := os.Lstat(userHome); err != nil || !st.IsDir() {
		return errors.New("contestant home is not ready")
	}
	// The tested media installer is reused verbatim. Its only input files
	// are a trusted executable and a freshly generated public configuration.
	dir, err := os.MkdirTemp(t.root, ".hcb-installer-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	if err = copyFile(filepath.Join(a.PackageDir, "hcb-agent"), filepath.Join(dir, "hcb-agent")); err != nil {
		return err
	}
	if err = writeAtomic(filepath.Join(dir, "submit-server.json"), configJSON(p), 0600); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/python3", "-I", "-B", filepath.Join(a.PackageDir, "install-contest-agent.py"), "--package", dir, "--target", t.root, "--user", account, "--autologin")
	cmd.Env = []string{"PATH=" + safePath, "LC_ALL=C.UTF-8"}
	if err = cmd.Run(); err != nil {
		return errors.New("trusted HCB installer failed: check stock submit, printfile, Firefox and GDM")
	}
	return t.checkLinks()
}

func (t tree) setSite(p model.Plan) error {
	fx, err := t.firefox(p.Server + "/contest/" + p.Tid)
	if err != nil {
		return err
	}
	if err := t.write(configPath, configJSON(p), 0644); err != nil {
		return err
	}
	return t.write(policies, fx, 0644)
}

// Stage is called only after a claimed installation. It never executes code
// found under the mounted target. A clone requires no Python or chroot.
func Stage(root string, p model.Plan, a Assets) error {
	if p.State != "installing" {
		return errors.New("staging requires a claimed installation")
	}
	if err := Check(p, a); err != nil {
		return err
	}
	t, err := offline(root)
	if err != nil {
		return err
	}
	for _, src := range []string{a.PackageDir, a.Binary, a.CA} {
		if src == "" {
			continue
		}
		canonical, err := filepath.EvalSymlinks(src)
		if err != nil {
			return err
		}
		path, err := filepath.Abs(canonical)
		if err != nil || path == t.root || strings.HasPrefix(path, t.root+string(filepath.Separator)) {
			return errors.New("installer inputs must be outside the mounted target")
		}
	}
	if err := t.checkWritablePaths(); err != nil {
		return err
	}
	user, err := t.contestant()
	if err != nil {
		return err
	}
	if a.Clone {
		if err = t.checkSealed(); err != nil {
			return err
		}
		if err = t.unlink(sealPath); err != nil {
			return err
		}
		if err = t.walkSkeleton(&user); err != nil {
			return err
		}
		if err = t.installBinary(filepath.Join(a.PackageDir, "hcb-agent"), agentPath); err != nil {
			return err
		}
	} else {
		if path, err := t.path(filepath.Dir(enrollmentPath)); err != nil {
			return err
		} else if _, err = os.Lstat(path); !errors.Is(err, fs.ErrNotExist) {
			return errors.New("unexpected existing Agent profile, use a fresh contestant account")
		}
		if items, err := t.list(private); err != nil || len(items) > 0 {
			return errors.New("refusing to stage over an existing installation")
		}
		for _, dir := range []string{"opt/hcb", "usr/local/bin", "etc/xdg/autostart", "etc/firefox/policies"} {
			if err = t.ensurePublic(dir); err != nil {
				return err
			}
		}
		if err = t.installFresh(a, p); err != nil {
			return err
		}
		if err = t.resetMachineIdentity(); err != nil {
			return err
		}
	}
	if err = t.setSite(p); err != nil {
		return err
	}
	if err = t.armRoom(); err != nil {
		return err
	}
	if err = t.writeEnrollment(p, user); err != nil {
		return err
	}
	if err = t.mkdir(private, 0700); err != nil {
		return err
	}
	if a.CA != "" {
		raw, err := readCA(a.CA)
		if err != nil {
			return err
		}
		if err = t.write(deployCAPath, raw, 0600); err != nil {
			return err
		}
	}
	if err = t.installBinary(a.Binary, binPath); err != nil {
		return err
	}
	if err = t.hostname(p.Hostname); err != nil {
		return err
	}
	if err = t.write(service, []byte(firstUnit), 0644); err != nil {
		return err
	}
	if err = t.link(serviceLink, "../hcb-provision.service"); err != nil {
		return err
	}
	if err = seatnetwork.Stage(t.root, p, account); err != nil {
		return err
	}
	// The authorization to boot or erase is never copied to the workstation.
	p.Token, p.ExpiresAt, p.Claim = "", 0, ""
	p.Image = model.Image{Kind: p.Image.Kind}
	p.Disk = model.Disk{}
	return t.json(planFile, p)
}

func (t tree) checkWritablePaths() error {
	// Protect parent directories even if a package's old, writable /opt tree
	// is accidentally used. The contestant profile is touched only offline.
	seen := make(map[string]bool)
	for _, rel := range []string{
		agentPath, configPath, binPath, localState, startRoom, "usr/local/bin/hcb-agent", policies, service,
		serviceLink, planFile, "etc/hostname", "etc/hosts", "etc/gdm3/custom.conf",
		"etc/cloud/cloud.cfg.d/99-hcb-provision.cfg", autostart, "etc/netplan/99-hcb-deploy.yaml",
	} {
		if rel != "usr/local/bin/hcb-agent" && rel != serviceLink {
			if _, err := t.path(rel); err != nil {
				return err
			}
		}
		dir := filepath.Dir(rel)
		for dir != "." && !seen[dir] {
			seen[dir] = true
			path, err := t.path(dir)
			if err != nil {
				return err
			}
			info, err := os.Lstat(path)
			if err == nil {
				if !info.IsDir() || !localOwner(info) {
					return fmt.Errorf("insecure parent directory /%s", dir)
				}
			} else if !errors.Is(err, fs.ErrNotExist) {
				return err
			}
			dir = filepath.Dir(dir)
		}
	}
	return nil
}

func (t tree) hostname(name string) error {
	raw, err := t.read("etc/hosts", 1<<20)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if len(raw) == 0 {
		raw = []byte("127.0.0.1 localhost\n::1 localhost ip6-localhost ip6-loopback\n")
	}
	var keep []string
	mapped := false
	for _, line := range strings.Split(strings.TrimRight(string(raw), "\n"), "\n") {
		data, comment, hasComment := strings.Cut(line, "#")
		f := strings.Fields(data)
		if !mapped && len(f) >= 2 && f[0] == "127.0.1.1" {
			f[1] = name
			line = strings.Join(f, " ")
			if hasComment {
				line += " #" + comment
			}
			mapped = true
		}
		keep = append(keep, line)
	}
	if !mapped {
		keep = append(keep, "127.0.1.1 "+name)
	}
	if err = t.write("etc/hostname", []byte(name+"\n"), 0644); err != nil {
		return err
	}
	if err = t.write("etc/hosts", []byte(strings.Join(keep, "\n")+"\n"), 0644); err != nil {
		return err
	}
	return t.write("etc/cloud/cloud.cfg.d/99-hcb-provision.cfg", []byte("preserve_hostname: true\n"), 0644)
}

func live() (tree, error) {
	if runtime.GOOS != "linux" || os.Geteuid() != 0 {
		return tree{}, errors.New("requires local Linux administrator privileges")
	}
	t := tree{"/"}
	if err := t.checkWritablePaths(); err != nil {
		return tree{}, err
	}
	if _, err := t.contestant(); err != nil {
		return tree{}, err
	}
	return t, nil
}

// Configure changes the contest scope on an already initialized machine.
// It does not reapply network settings or wipe a user profile. Agent keys
// are scoped to a contest and cannot be used by a different contest.
func Configure(ctx context.Context, site model.Scope, trustedLAN bool) error {
	p := model.Plan{Server: site.Server, Tid: site.Tid, SiteID: site.SiteID, TrustedLAN: trustedLAN}
	if err := validScope(p); err != nil {
		return err
	}
	t, err := live()
	if err != nil {
		return err
	}
	return t.configure(ctx, p, run, seatnetwork.Disable)
}

func (t tree) configure(ctx context.Context, p model.Plan, exec runner, disable func() error) error {
	if err := t.checkLinks(); err != nil {
		return err
	}
	if _, err := t.read(marker, 1024); err != nil {
		return errors.New("finish workstation initialization before reconfiguration")
	}
	old, err := t.read(configPath, 65536)
	if err != nil {
		return err
	}
	var prev publicConfig
	if json.Unmarshal(old, &prev) != nil {
		return errors.New("invalid installed Agent configuration")
	}
	if _, err = t.firefox(p.Server + "/contest/" + p.Tid); err != nil {
		return err
	}
	if prev.Scope != scope(p) || prev.TrustedLAN != p.TrustedLAN {
		if _, err := t.read("etc/systemd/system/hcb-seatnetwork.service", 65536); err == nil {
			if _, err = exec(ctx, "/usr/bin/systemctl", "stop", "hcb-seatnetwork.service"); err != nil {
				return err
			}
		} else if !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		if err = disable(); err != nil {
			return err
		}
	}
	return t.setSite(p)
}

// Keep the original installer launcher, with one fixed local gate. A failed
// activation must not enroll a team over the temporary or rolled-back DHCP
// lease. GDM stays available so staff can inspect the workstation locally.
const roomGuard = `if ! /usr/bin/grep -qx ready /etc/hcb/provision.state 2>/dev/null; then
    if [ -x /usr/bin/zenity ]; then
        /usr/bin/zenity --warning --title="HCB 赛机检查" --text="赛机尚未通过本地检查，请联系现场工作人员。" || true
    fi
    exit 0
fi
`

func (t tree) armRoom() error {
	if err := t.ensurePublic("etc/hcb"); err != nil {
		return err
	}
	raw, err := t.read(startRoom, 16384)
	if err != nil {
		return err
	}
	script := string(raw)
	const anchor = "[ \"$(id -un)\" = \"contestant\" ] || exit 0\n"
	if strings.Count(script, anchor) != 1 || !strings.Contains(script, "exec /opt/hcb/hcb-agent room ") {
		return errors.New("expected the HCB contestant room launcher")
	}
	if !strings.Contains(script, anchor+roomGuard) {
		script = strings.Replace(script, anchor, anchor+roomGuard, 1)
		if err = t.write(startRoom, []byte(script), 0755); err != nil {
			return err
		}
	}
	return t.write(localState, []byte("pending\n"), 0644)
}
