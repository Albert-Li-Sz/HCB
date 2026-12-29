package seatnetwork

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"hcb/deploy/internal/model"
)

const (
	publicFile     = "etc/hcb/seat-network.json"
	privateFile    = "etc/hcb/seat-network.private.json"
	stateFile      = "var/lib/hcb-deploy/seat-network.state"
	initMarker     = "var/lib/hcb-deploy/initialized"
	networkJournal = "var/lib/hcb-deploy/network.pending"
	unitFile       = "etc/systemd/system/hcb-seatnetwork.service"
	linkFile       = "etc/systemd/system/multi-user.target.wants/hcb-seatnetwork.service"
	linkTarget     = "../hcb-seatnetwork.service"
	unit           = `[Unit]
Description=HCB approved seat address service
Wants=hcb-provision.service
After=hcb-provision.service NetworkManager.service
Before=display-manager.service
ConditionPathExists=/var/lib/hcb-deploy/initialized
ConditionPathExists=/etc/hcb/seat-network.private.json

[Service]
Type=exec
ExecStart=/usr/local/sbin/hcb-provision seat-network
Restart=on-failure
RestartSec=5
TimeoutStopSec=120
UMask=0077
RuntimeDirectory=hcb-seatnetwork
RuntimeDirectoryMode=0750
NoNewPrivileges=true
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
`
)

var invalidFile = errors.New("invalid seat network profile or permissions")

// Stage installs only into an offline tree already verified by provision.
// Publishing the marker first keeps Agent from bypassing a partial setup.
func Stage(root string, plan model.Plan, account string) error {
	if !plan.SeatNetwork {
		return Remove(root)
	}
	c := fromPlan(plan)
	if account != accountName || !c.valid() || !lowerHex(plan.Token, 64) || plan.Token == c.Credential ||
		plan.State != "installing" || plan.Network.Mode != "dhcp" || plan.Seat != "" || plan.ExpiresAt <= time.Now().UnixMilli() {
		return errors.New("seat networking requires a scoped, enrolled workstation")
	}
	if err := Remove(root); err != nil {
		return err
	}
	// A restrictive installer umask must not hide the opt-in marker from
	// Agent. Never relax permissions on an existing administrator directory.
	dir := filepath.Join(root, filepath.Dir(publicFile))
	if info, err := os.Lstat(dir); errors.Is(err, fs.ErrNotExist) {
		if err := os.MkdirAll(dir, 0755); err != nil {
			return err
		}
		if err := os.Chmod(dir, 0755); err != nil {
			return err
		}
	} else if err != nil || !info.IsDir() || !owned(info) || info.Mode().Perm()&0001 == 0 {
		return invalidFile
	}
	if err := writeJSON(root, publicFile, c.marker, 0644); err != nil {
		return err
	}
	if err := writeJSON(root, privateFile, c, 0600); err != nil {
		return err
	}
	if err := write(root, unitFile, []byte(unit), 0644); err != nil {
		return err
	}
	link := filepath.Join(root, linkFile)
	if err := os.MkdirAll(filepath.Dir(link), 0755); err != nil {
		return err
	}
	return os.Symlink(linkTarget, link)
}

// Remove cleans an offline tree, including stale credentials and confirmations.
func Remove(root string) error {
	if !filepath.IsAbs(root) || filepath.Clean(root) != root || root == "/" {
		return invalidFile
	}
	info, err := os.Lstat(root)
	if err != nil || !info.IsDir() || !owned(info) {
		return invalidFile
	}
	live, err := os.Stat("/")
	if err != nil || os.SameFile(info, live) {
		return invalidFile
	}
	canonical, err := filepath.EvalSymlinks(root)
	if err != nil || (runtime.GOOS == "linux" && canonical != root) {
		return invalidFile
	}
	return remove(root)
}

// Disable removes a running system's profile during explicit admin
// reconfiguration. The caller must first stop hcb-seatnetwork.service.
func Disable() error {
	if runtime.GOOS != "linux" || os.Geteuid() != 0 {
		return invalidFile
	}
	return remove("/")
}

func remove(root string) error {
	for _, name := range []string{linkFile, unitFile, privateFile, stateFile, publicFile} {
		if err := checkDir(root, name); err != nil {
			return err
		}
		path := filepath.Join(root, name)
		info, err := os.Lstat(path)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if name == linkFile {
			if target, err := os.Readlink(path); err != nil || target != linkTarget {
				return invalidFile
			}
		} else if !info.Mode().IsRegular() {
			return invalidFile
		}
		if err := os.Remove(path); err != nil {
			return err
		}
	}
	return nil
}

// All names are fixed constants. Never traverse a symlink or a writable
// ancestor in a privileged tree, even when cleaning an old installation.
func checkDir(root, name string) error {
	path := root
	for _, part := range strings.Split(filepath.Dir(name), "/") {
		path = filepath.Join(path, part)
		info, err := os.Lstat(path)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil || !info.IsDir() || !owned(info) {
			return invalidFile
		}
	}
	return nil
}

func writeJSON(root, name string, v any, mode fs.FileMode) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return invalidFile
	}
	return write(root, name, append(raw, '\n'), mode)
}

func write(root, name string, data []byte, mode fs.FileMode) error {
	if err := checkDir(root, name); err != nil {
		return err
	}
	path := filepath.Join(root, name)
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".seat-network-*")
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
	if err = os.Rename(f.Name(), path); err != nil {
		return err
	}
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

func read(root, name string, mode fs.FileMode, limit int64) ([]byte, error) {
	if err := checkDir(root, name); err != nil {
		return nil, err
	}
	path := filepath.Join(root, name)
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || !owned(info) || info.Mode().Perm() != mode || info.Size() > limit {
		return nil, invalidFile
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	actual, err := f.Stat()
	if err != nil || !os.SameFile(info, actual) || !owned(actual) || actual.Mode() != info.Mode() {
		return nil, invalidFile
	}
	raw, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(raw)) > limit || int64(len(raw)) != info.Size() {
		return nil, invalidFile
	}
	return raw, nil
}

func readJSON(root, name string, dst any, mode fs.FileMode) error {
	raw, err := read(root, name, mode, 8192)
	if err != nil {
		return err
	}
	return decodeStrict(raw, dst)
}

func decodeStrict(data []byte, dst any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(dst) != nil || decoder.Decode(new(any)) != io.EOF {
		return invalidFile
	}
	return nil
}
