// Package fixture makes a tiny, non-bootable synthetic workstation for the
// isolated PXE restore test. It contains no files extracted from Ubuntu, no
// user data, no real Agent, no network configuration, and no credentials.
// This package is deliberately under testdata and not linked into any product.
package fixture

import (
	"errors"
	"os"
	"path/filepath"
)

const launcher = `#!/bin/sh
set -eu
[ "$(id -un)" = "contestant" ] || exit 0
browser=$(command -v firefox-esr || command -v firefox)
exec /opt/hcb/hcb-agent room --browser "$browser"
`

// Create writes fixed test files to a caller-created, empty, exclusively
// owned temporary directory. Never pass an actual installed filesystem.
func Create(root string) error {
	invalid := errors.New("fixture requires a new empty temporary directory")
	if !filepath.IsAbs(root) || filepath.Clean(root) != root || root == "/" {
		return invalid
	}
	info, err := os.Lstat(root)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0022 != 0 {
		return invalid
	}
	entries, err := os.ReadDir(root)
	if err != nil || len(entries) != 0 {
		return invalid
	}
	for _, dir := range []string{
		"etc", "etc/firefox", "etc/firefox/policies", "etc/gdm3", "etc/skel",
		"etc/skel/.local", "etc/skel/.local/bin", "etc/xdg", "etc/xdg/autostart",
		"home", "opt", "opt/hcb", "usr", "usr/lib", "usr/local", "usr/local/bin",
		"var", "var/lib", "var/lib/dbus", "var/lib/hcb-deploy",
	} {
		mode := os.FileMode(0755)
		if dir == "var/lib/hcb-deploy" {
			mode = 0700
		}
		dest := filepath.Join(root, dir)
		if err := os.Mkdir(dest, mode); err != nil {
			return err
		}
		if err := os.Chmod(dest, mode); err != nil {
			return err
		}
	}
	for _, f := range []struct {
		name, body string
		mode       os.FileMode
	}{
		{"usr/lib/os-release", "ID=ubuntu\nVERSION_ID=\"24.04\"\nPRETTY_NAME=\"HCB synthetic non-bootable fixture\"\n", 0644},
		{"etc/passwd", "root:x:0:0::/root:/bin/bash\ncontestant:x:1000:1000::/home/contestant:/bin/bash\n", 0644},
		{"etc/shadow", "root:*:19000:0:99999:7:::\ncontestant:!:19000:0:99999:7:::\n", 0600},
		{"etc/group", "root:x:0:\ncontestant:x:1000:\n", 0644},
		{"etc/hostname", "localhost\n", 0644},
		{"etc/hosts", "127.0.0.1 localhost\n::1 localhost ip6-localhost ip6-loopback\n", 0644},
		{"etc/machine-id", "", 0444},
		{"etc/skel/.profile", "# HCB synthetic profile\n", 0644},
		{"etc/gdm3/custom.conf", "[daemon]\nAutomaticLoginEnable=true\nAutomaticLogin=contestant\n", 0644},
		{"etc/xdg/autostart/hcb-agent.desktop", "[Desktop Entry]\nType=Application\nName=HCB Agent\nExec=/opt/hcb/start-room\n", 0644},
		{"etc/firefox/policies/policies.json", `{"policies":{"Bookmarks":[],"Homepage":{"URL":"about:blank"}}}`, 0644},
		{"opt/hcb/start-room", launcher, 0755},
		{"var/lib/hcb-deploy/sealed", "HCB sealed image v1\n", 0600},
	} {
		dest := filepath.Join(root, f.name)
		if err := os.WriteFile(dest, []byte(f.body), f.mode); err != nil {
			return err
		}
		if err := os.Chmod(dest, f.mode); err != nil {
			return err
		}
	}
	for _, link := range []struct{ name, to string }{
		{"usr/local/bin/submit", "/opt/hcb/hcb-agent"},
		{"usr/local/bin/printfile", "/opt/hcb/hcb-agent"},
		{"usr/local/bin/hcb-agent", "/opt/hcb/hcb-agent"},
		{"etc/skel/.local/bin/g++", "/usr/bin/g++-14"},
		{"var/lib/dbus/machine-id", "/etc/machine-id"},
	} {
		if err := os.Symlink(link.to, filepath.Join(root, link.name)); err != nil {
			return err
		}
	}
	return nil
}
