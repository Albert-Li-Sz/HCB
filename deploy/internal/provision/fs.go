// Package provision installs HCB's static workstation profile into an offline
// Ubuntu filesystem and verifies its network at first boot. Stage and Seal
// only modify an explicitly supplied offline root.
package provision

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

const (
	account        = "contestant"
	home           = "home/" + account
	enrollmentPath = home + "/.config/HCB Agent/deploy.json"
	private        = "var/lib/hcb-deploy"
	marker         = private + "/initialized"
	localState     = "etc/hcb/provision.state"
	startRoom      = "opt/hcb/start-room"
	planFile       = private + "/plan.json"
	agentPath      = "opt/hcb/hcb-agent"
	configPath     = "opt/hcb/submit-server.json"
	policies       = "etc/firefox/policies/policies.json"
	service        = "etc/systemd/system/hcb-provision.service"
	serviceLink    = "etc/systemd/system/multi-user.target.wants/hcb-provision.service"
	binPath        = "usr/local/sbin/hcb-provision"
	autostart      = "etc/xdg/autostart/hcb-agent.desktop"
	safePath       = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
)

// The installer owns an inactive tree. No files on the target, including
// executables and hooks, are executed while running as the installer.
type tree struct{ root string }

type owner struct{ uid, gid int }

func offline(root string) (tree, error) {
	fail := errors.New("target must be an absolute offline Ubuntu 24.04 contestant root")
	if !filepath.IsAbs(root) || filepath.Clean(root) != root || root == "/" {
		return tree{}, fail
	}
	info, err := os.Lstat(root)
	if err != nil || !info.IsDir() {
		return tree{}, fail
	}
	canonical, err := filepath.EvalSymlinks(root)
	if err != nil || (runtime.GOOS == "linux" && canonical != root) {
		return tree{}, fail
	}
	if live, err := os.Stat("/"); err != nil || os.SameFile(info, live) {
		return tree{}, fail
	}
	t := tree{canonical}
	if runtime.GOOS == "linux" && os.Geteuid() == 0 && !trusted(info) {
		return tree{}, errors.New("installer does not own target root or it is writable by others")
	}
	if err := checkMounts(t.root, false); err != nil {
		return tree{}, err
	}
	data, err := t.read("usr/lib/os-release", 16384)
	if err != nil || !releaseID(data, "ID", "ubuntu") || !releaseID(data, "VERSION_ID", "24.04") {
		return tree{}, fail
	}
	if _, err := t.contestant(); err != nil {
		return tree{}, err
	}
	// Refuse standard paths exposed by erroneous mount binds to the running
	// system. /target/boot/efi and installer pseudo-filesystems stay untouched.
	for _, path := range []string{"etc", "home", "usr", "var", "root", "opt"} {
		p, err := t.path(path)
		if err != nil {
			return tree{}, err
		}
		dest, err := os.Lstat(p)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil || !dest.IsDir() {
			return tree{}, fail
		}
		if live, err := os.Stat("/" + path); err == nil && os.SameFile(live, dest) {
			return tree{}, fail
		}
	}
	return t, nil
}

func releaseID(raw []byte, key, want string) bool {
	for _, line := range strings.Split(string(raw), "\n") {
		k, v, ok := strings.Cut(line, "=")
		if ok && k == key {
			return v == want || v == strconv.Quote(want)
		}
	}
	return false
}

func (t tree) contestant() (owner, error) {
	raw, err := t.read("etc/passwd", 1<<20)
	if err != nil {
		return owner{}, err
	}
	var result owner
	for _, line := range strings.Split(string(raw), "\n") {
		f := strings.Split(line, ":")
		if len(f) != 7 || f[0] != account {
			continue
		}
		uid, e1 := strconv.Atoi(f[2])
		gid, e2 := strconv.Atoi(f[3])
		if result.uid != 0 || e1 != nil || e2 != nil || uid < 1000 || uid >= 65534 || gid < 1000 || gid >= 65534 || f[5] != "/"+home {
			return owner{}, errors.New("invalid or duplicate contestant account")
		}
		result = owner{uid, gid}
	}
	if result.uid != 0 {
		return result, nil
	}
	return owner{}, errors.New("expected an unprivileged contestant account under /home/contestant")
}

// path never follows links, including a dangling symlink or a symlink to an
// ancestor. Paths are fixed by the program, never taken from a network plan.
func (t tree) path(rel string) (string, error) {
	if !filepath.IsLocal(rel) || filepath.Clean(rel) != rel || rel == "." {
		return "", errors.New("invalid target path")
	}
	p := t.root
	parts := strings.Split(rel, "/")
	for i, part := range parts {
		p = filepath.Join(p, part)
		info, err := os.Lstat(p)
		if errors.Is(err, fs.ErrNotExist) {
			return filepath.Join(t.root, rel), nil
		}
		if err != nil {
			return "", err
		}
		if info.Mode()&os.ModeSymlink != 0 || (i < len(parts)-1 && !info.IsDir()) {
			return "", fmt.Errorf("refusing unsafe target path %s", rel)
		}
	}
	return p, nil
}

func readRegular(name string, max int64) ([]byte, error) {
	info, err := os.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > max {
		return nil, fmt.Errorf("invalid or oversized file %s", name)
	}
	fd, err := os.Open(name)
	if err != nil {
		return nil, err
	}
	defer fd.Close()
	actual, err := fd.Stat()
	if err != nil || !os.SameFile(info, actual) {
		return nil, errors.New("file changed before opening")
	}
	data, err := io.ReadAll(io.LimitReader(fd, max+1))
	if int64(len(data)) > max {
		return nil, errors.New("file changed while reading")
	}
	return data, err
}

func (t tree) read(rel string, max int64) ([]byte, error) {
	name, err := t.path(rel)
	if err != nil {
		return nil, err
	}
	return readRegular(name, max)
}

func (t tree) mkdir(rel string, mode os.FileMode) error {
	path, err := t.path(rel)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(path, mode); err != nil {
		return err
	}
	if rel == private {
		st, err := os.Lstat(path)
		if err != nil || !st.IsDir() || (runtime.GOOS == "linux" && os.Geteuid() == 0 && !trusted(st)) {
			return errors.New("insecure private state directory")
		}
		return os.Chmod(path, 0700)
	}
	return nil
}

func (t tree) write(rel string, data []byte, mode fs.FileMode) error {
	name, err := t.path(rel)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(name), 0755); err != nil {
		return err
	}
	return writeAtomic(name, data, mode)
}

func (t tree) json(rel string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return t.write(rel, append(raw, '\n'), 0600)
}

func writeAtomic(name string, data []byte, mode fs.FileMode) error {
	dir := filepath.Dir(name)
	f, err := os.CreateTemp(dir, ".hcb-tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Chmod(mode)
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
	return publish(f.Name(), name)
}

func publish(tmp, name string) error {
	if err := os.Rename(tmp, name); err != nil {
		return err
	}
	return syncDir(filepath.Dir(name))
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

// Remove only the final path component, never traversing a link to reach it.
func (t tree) unlink(rel string) error {
	dir, err := t.path(filepath.Dir(rel))
	if err != nil {
		return err
	}
	name := filepath.Join(dir, filepath.Base(rel))
	info, err := os.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() && info.Mode()&os.ModeSymlink == 0 {
		return fmt.Errorf("unexpected object at %s", rel)
	}
	if err := os.Remove(name); err != nil {
		return err
	}
	if rel == journalFile || rel == planFile {
		return syncDir(dir)
	}
	return nil
}

func (t tree) link(rel, dest string) error {
	dir, err := t.path(filepath.Dir(rel))
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	name := filepath.Join(dir, filepath.Base(rel))
	if old, err := os.Readlink(name); err == nil && old == dest {
		return nil
	}
	return os.Symlink(dest, name)
}

func give(name string, uid owner) error {
	if os.Geteuid() == 0 && runtime.GOOS == "linux" {
		return os.Lchown(name, uid.uid, uid.gid)
	}
	return nil
}

// Install the public launch files even under an installer umask of 0077.
// Never make an existing administrator directory less restrictive.
func (t tree) ensurePublic(rel string) error {
	if _, err := t.path(rel); err != nil {
		return err
	}
	p := t.root
	for _, component := range strings.Split(rel, "/") {
		p = filepath.Join(p, component)
		st, err := os.Lstat(p)
		if errors.Is(err, fs.ErrNotExist) {
			if err = os.Mkdir(p, 0755); err != nil {
				return err
			}
			if err = os.Chmod(p, 0755); err != nil {
				return err
			}
			continue
		}
		if err != nil || !st.IsDir() || !localOwner(st) || st.Mode().Perm()&0001 == 0 {
			return fmt.Errorf("inaccessible installation directory /%s", rel)
		}
	}
	return nil
}
