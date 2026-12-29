package provision

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const (
	sealPath = private + "/sealed"
	sealText = "HCB sealed image v1\n"
)

// A reusable machine is a dedicated, never-used contest installation, not
// a general-purpose system. Refuse other users, unlocked accounts and host
// secrets outside the few standard paths handled by the sealer.
func (t tree) checkSource(sealed bool) error {
	if err := t.checkWritablePaths(); err != nil {
		return err
	}
	if err := t.checkLinks(); err != nil {
		return err
	}
	for _, file := range []string{"opt/hcb/start-room", autostart, policies} {
		if _, err := t.read(file, 2<<20); err != nil {
			return err
		}
	}
	gdm, err := t.read("etc/gdm3/custom.conf", 65536)
	if err != nil || !bytes.Contains(gdm, []byte("AutomaticLogin="+account+"\n")) || !bytes.Contains(gdm, []byte("AutomaticLoginEnable=true\n")) {
		return errors.New("expected HCB GDM automatic login for contestant")
	}
	users, err := t.read("etc/passwd", 1<<20)
	if err != nil {
		return err
	}
	for _, s := range strings.Split(string(users), "\n") {
		if s == "" {
			continue
		}
		f := strings.Split(s, ":")
		if len(f) != 7 {
			return errors.New("malformed clone account")
		}
		uid, err := strconv.ParseUint(f[2], 10, 32)
		unexpected := uid == 0 && f[0] != "root" || uid >= 1000 && f[0] != account && !(uid == 65534 && f[0] == "nobody")
		if err != nil || unexpected || strings.HasPrefix(f[5], "/home/") && f[0] != account {
			return errors.New("unexpected user account on clone source")
		}
	}
	groups, err := t.read("etc/group", 1<<20)
	if err != nil {
		return err
	}
	for _, line := range strings.Split(string(groups), "\n") {
		f := strings.Split(line, ":")
		if len(f) != 4 || !strings.Contains(","+f[3]+",", ","+account+",") {
			continue
		}
		switch f[0] {
		case "sudo", "root", "adm", "docker", "lxd", "disk", "shadow", "systemd-journal", "wheel":
			return errors.New("contestant is a member of an administrative group")
		}
	}
	if _, err := t.lockedShadow(sealed); err != nil {
		return err
	}
	for _, set := range []struct {
		dir     string
		allowed map[string]bool
	}{
		{"home", map[string]bool{account: !sealed}},
		{"root", map[string]bool{".bashrc": true, ".profile": true, ".cache": true, ".ssh": true}},
		{"root/.ssh", nil},
		{"camera/.ssh", nil},
		{"etc/ssl/private", map[string]bool{"ssl-cert-snakeoil.key": !sealed}},
		{"opt/hcb", map[string]bool{"hcb-agent": !sealed, "submit-server.json": !sealed, "start-room": true, "original": true}},
		{"opt/hcb/original", map[string]bool{"submit": true, "printfile": true}},
	} {
		items, err := t.list(set.dir)
		if err != nil {
			return err
		}
		for _, item := range items {
			if !set.allowed[item.Name()] || item.Type()&os.ModeSymlink != 0 {
				return fmt.Errorf("unexpected file in /%s, use a clean master", set.dir)
			}
		}
	}
	// Do not recursively copy an arbitrary home directory, hidden SSH keys,
	// or any pre-existing Agent profile to all future users.
	return t.walkSkeleton(nil)
}

func (t tree) list(rel string) ([]os.DirEntry, error) {
	dir, err := t.path(rel)
	if err != nil {
		return nil, err
	}
	items, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	return items, err
}

func (t tree) checkLinks() error {
	dir, err := t.path("usr/local/bin")
	if err != nil {
		return err
	}
	for _, cmd := range []string{"hcb-agent", "submit", "printfile"} {
		if link, err := os.Readlink(filepath.Join(dir, cmd)); err != nil || link != "/"+agentPath {
			return fmt.Errorf("expected /usr/local/bin/%s to point to HCB Agent", cmd)
		}
	}
	for _, alias := range []string{"print", "hcb-print"} {
		if link, err := os.Readlink(filepath.Join(dir, alias)); err == nil && link == "/"+agentPath {
			return errors.New("obsolete HCB print alias still installed")
		}
	}
	return nil
}

// Reset a discarded per-machine password to a locked, hash-free placeholder.
// First boot generates a different, unknown random password before GDM starts.
func (t tree) lockedShadow(sealed bool) ([]byte, error) {
	raw, err := t.read("etc/shadow", 1<<20)
	if err != nil {
		return nil, err
	}
	lines := strings.Split(string(raw), "\n")
	found := false
	for i, s := range lines {
		if s == "" {
			continue
		}
		f := strings.Split(s, ":")
		if len(f) != 9 {
			return nil, errors.New("malformed shadow file")
		}
		if f[0] != account {
			if strings.Trim(f[1], "!*") != "" || f[1] == "" {
				return nil, errors.New("clone source contains non-contestant password material")
			}
			continue
		}
		if found || sealed && f[1] != "!" {
			return nil, errors.New("unexpected contestant password state")
		}
		found = true
		f[1] = "!"
		lines[i] = strings.Join(f, ":")
	}
	if !found {
		return nil, errors.New("missing contestant password entry")
	}
	return []byte(strings.Join(lines, "\n")), nil
}

func (t tree) walkSkeleton(install *owner) error {
	base, err := t.path("etc/skel")
	if err != nil {
		return err
	}
	return filepath.WalkDir(base, func(src string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(base, src)
		if err != nil {
			return err
		}
		name := strings.ToLower(filepath.Base(src))
		switch name {
		case "hcb agent", "hcb-agent", "deploy.json", ".ssh", ".gnupg", ".mozilla", ".pki", "keyrings", "authorized_keys":
			return errors.New("unexpected credentials or profile in /etc/skel")
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		var link string
		if info.Mode()&os.ModeSymlink != 0 {
			link, err = os.Readlink(src)
			if err != nil {
				return err
			}
			if filepath.Clean(link) != link || !strings.HasPrefix(link, "/usr/bin/") && !strings.HasPrefix(link, "/opt/vscode/") {
				return errors.New("unexpected symlink in /etc/skel")
			}
		} else if !info.IsDir() && (!info.Mode().IsRegular() || info.Size() > 16<<20) {
			return errors.New("unexpected file type or size in /etc/skel")
		}
		if install == nil {
			return nil
		}
		out := filepath.Join(home, rel)
		dest, err := t.path(out)
		if err != nil {
			return err
		}
		switch {
		case link != "":
			err = t.link(out, link)
		case info.IsDir():
			mode := info.Mode().Perm() & 0755
			if rel == "." {
				mode = 0700
			}
			err = t.mkdir(out, mode)
		default:
			var raw []byte
			raw, err = readRegular(src, 16<<20)
			if err == nil {
				err = t.write(out, raw, info.Mode().Perm()&0755)
			}
		}
		if err != nil {
			return err
		}
		return give(dest, *install)
	})
}

// These locations are reset only on a disposable, explicitly confirmed
// master. No user documents are ever removed by normal stage or configure.
var resetDirs = []string{
	home, "root/.cache", "var/lib/cloud", "var/lib/dhcp", "var/lib/NetworkManager",
	"var/lib/systemd/network", "var/lib/systemd/timesync", "var/log/installer",
	"var/log/journal", "etc/netplan", "etc/NetworkManager/system-connections",
	"var/lib/hcb-deploy", "var/lib/AccountsService/icons/" + account,
}

var resetFiles = []string{
	agentPath, configPath, service, serviceLink, binPath, localState,
	"etc/hcb/seat-network.json", "etc/hcb/seat-network.private.json",
	"etc/systemd/system/hcb-seatnetwork.service", "etc/systemd/system/multi-user.target.wants/hcb-seatnetwork.service",
	"etc/shadow-", "etc/ssl/private/ssl-cert-snakeoil.key", "etc/ssl/certs/ssl-cert-snakeoil.pem",
	"var/lib/systemd/random-seed", "var/lib/dbus/machine-id", "var/lib/AccountsService/users/" + account,
	"etc/cloud/cloud.cfg.d/99-installer.cfg", "etc/cloud/cloud.cfg.d/90-installer-network.cfg",
	"var/log/cloud-init.log", "var/log/cloud-init-output.log",
}

func (t tree) resetList() ([]string, error) {
	files := append([]string(nil), resetFiles...)
	items, err := t.list("etc/ssh")
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		if strings.HasPrefix(item.Name(), "ssh_host_") {
			files = append(files, "etc/ssh/"+item.Name())
		}
	}
	return files, nil
}

// Seal is destructive only on the explicitly supplied mounted master. It
// requires exclusive access. A failed seal never authorizes capture.
func Seal(root string) error {
	t, err := offline(root)
	if err != nil {
		return err
	}
	if err = checkMounts(t.root, true); err != nil {
		return err
	}
	return t.seal()
}

func (t tree) seal() error {
	if err := t.checkSource(false); err != nil {
		return err
	}
	files, err := t.resetList()
	if err != nil {
		return err
	}
	for _, dir := range resetDirs {
		if _, err := t.path(dir); err != nil {
			return err
		}
	}
	for _, file := range files {
		if _, err := t.path(filepath.Dir(file)); err != nil {
			return err
		}
	}
	shadow, err := t.lockedShadow(false)
	if err != nil {
		return err
	}
	fx, err := t.firefox("")
	if err != nil {
		return err
	}
	if err = t.write(policies, fx, 0644); err != nil {
		return err
	}
	if err := t.unlink(sealPath); err != nil {
		return err
	}
	for _, file := range files {
		if err := t.unlink(file); err != nil {
			return err
		}
	}
	for _, dir := range resetDirs {
		path, err := t.path(dir)
		if err != nil {
			return err
		}
		if err = os.RemoveAll(path); err != nil {
			return err
		}
	}
	if err := t.write("etc/shadow", shadow, 0600); err != nil {
		return err
	}
	if err := t.resetMachineIdentity(); err != nil {
		return err
	}
	if err := t.write("etc/hostname", []byte("localhost\n"), 0644); err != nil {
		return err
	}
	if err := t.write("etc/hosts", []byte("127.0.0.1 localhost\n::1 localhost ip6-localhost ip6-loopback\n"), 0644); err != nil {
		return err
	}
	if err := t.mkdir(private, 0700); err != nil {
		return err
	}
	if err := t.write(sealPath, []byte(sealText), 0600); err != nil {
		return err
	}
	if err := t.checkSealed(); err != nil {
		_ = t.unlink(sealPath)
		return err
	}
	return nil
}

// CheckSeal is read-only. Re-check all identity paths at capture and again
// after restoration, since a booted source may have repopulated the paths.
func CheckSeal(root string) error {
	t, err := offline(root)
	if err != nil {
		return err
	}
	return t.checkSealed()
}

func (t tree) checkSealed() error {
	for name, mode := range map[string]fs.FileMode{sealPath: 0600, private: 0700} {
		path, err := t.path(name)
		if err != nil {
			return err
		}
		info, err := os.Lstat(path)
		if err != nil || !localOwner(info) || info.Mode().Perm() != mode {
			return errors.New("invalid HCB seal permissions")
		}
	}
	stamp, err := t.read(sealPath, 128)
	if err != nil || string(stamp) != sealText {
		return errors.New("expected a sealed HCB master")
	}
	if err := t.checkSource(true); err != nil {
		return err
	}
	if data, err := t.read("etc/machine-id", 64); err != nil || len(data) > 0 {
		return errors.New("non-empty master machine-id")
	}
	files, err := t.resetList()
	if err != nil {
		return err
	}
	for _, file := range files {
		dir, err := t.path(filepath.Dir(file))
		if err != nil {
			return err
		}
		name := filepath.Join(dir, filepath.Base(file))
		if file == "var/lib/dbus/machine-id" {
			if dest, err := os.Readlink(name); err != nil || dest != "/etc/machine-id" {
				return errors.New("unexpected dbus machine-id")
			}
			continue
		}
		if _, err := os.Lstat(name); !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("master contains /%s", file)
		}
	}
	for _, dir := range resetDirs {
		items, err := t.list(dir)
		if err != nil {
			return err
		}
		if dir == private && len(items) == 1 && items[0].Name() == "sealed" {
			continue
		}
		if len(items) > 0 {
			return fmt.Errorf("master contains stale data under /%s", dir)
		}
	}
	return nil
}

// Even a freshly installed stock filesystem can carry an independent,
// nonempty D-Bus ID. systemd must generate one ID for both consumers. The
// vendor's enabled ssl-cert.service regenerates the stock placeholder pair.
func (t tree) resetMachineIdentity() error {
	for _, name := range []string{"var/lib/dbus/machine-id", "var/lib/systemd/random-seed", "etc/ssl/private/ssl-cert-snakeoil.key", "etc/ssl/certs/ssl-cert-snakeoil.pem"} {
		if err := t.unlink(name); err != nil {
			return err
		}
	}
	items, err := t.list("etc/ssl/certs")
	if err != nil {
		return err
	}
	for _, item := range items {
		if item.Type()&os.ModeSymlink == 0 {
			continue
		}
		rel := "etc/ssl/certs/" + item.Name()
		if dest, err := os.Readlink(filepath.Join(t.root, rel)); err == nil && dest == "ssl-cert-snakeoil.pem" {
			if err := t.unlink(rel); err != nil {
				return err
			}
		}
	}
	if err := t.write("etc/machine-id", nil, 0444); err != nil {
		return err
	}
	return t.link("var/lib/dbus/machine-id", "/etc/machine-id")
}
