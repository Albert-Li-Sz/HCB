// Package pxe prepares and serves the three public iPXE boot resources. The ISO,
// machine plans and one-use credentials live behind the controller's separate
// authenticated device endpoints.
package pxe

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Dir     string
	BaseURL string
	// CanBoot decides whether to start a fresh discovery boot for this MAC.
	// It never grants permission to alter a disk.
	CanBoot func(mac string) bool
}

type Metadata struct {
	SHA256       string `json:"sha256"`
	Size         int64  `json:"size"`
	KernelSHA256 string `json:"kernelSHA256"`
	InitrdSHA256 string `json:"initrdSHA256"`
	RequiresTLS  bool   `json:"requiresTLS,omitempty"`
}

func validDigest(s string) bool {
	_, err := hex.DecodeString(s)
	return err == nil && len(s) == 64 && strings.ToLower(s) == s
}

func digest(path string) (string, int64, error) {
	f, err := regularFile(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	sha := sha256.New()
	size, err := io.Copy(sha, f)
	return hex.EncodeToString(sha.Sum(nil)), size, err
}

func regularFile(path string) (*os.File, error) {
	before, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !before.Mode().IsRegular() || before.Size() == 0 {
		return nil, fmt.Errorf("%s must be a nonempty regular file", path)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	after, err := f.Stat()
	if err != nil || !os.SameFile(before, after) {
		f.Close()
		return nil, fmt.Errorf("%s changed while opening", path)
	}
	return f, nil
}

// ReadMetadata verifies the generated assets once at startup. The ISO digest
// identifies the exact installation media whose kernel and initrd were used.
func ReadMetadata(dir string) (Metadata, error) {
	m, _, err := inspect(dir)
	return m, err
}

func inspect(dir string) (Metadata, map[string]os.FileInfo, error) {
	var m Metadata
	f, err := regularFile(filepath.Join(dir, "boot.json"))
	if err != nil {
		return m, nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 4097))
	if err != nil || len(b) > 4096 || json.Unmarshal(b, &m) != nil || !validDigest(m.SHA256) || m.Size <= 0 {
		return Metadata{}, nil, errors.New("invalid HCB boot metadata")
	}
	assets := make(map[string]os.FileInfo, 2)
	for name, want := range map[string]string{"vmlinuz": m.KernelSHA256, "initrd": m.InitrdSHA256} {
		path := filepath.Join(dir, name)
		info, err := os.Lstat(path)
		if err != nil {
			return Metadata{}, nil, err
		}
		got, n, err := digest(path)
		if err != nil || got != want || n != info.Size() {
			return Metadata{}, nil, fmt.Errorf("boot asset %s has changed; run hcb-boot prepare again", name)
		}
		assets[name] = info
	}
	return m, assets, nil
}

// ValidateOrigin limits literal values copied into the iPXE script and kernel
// command line to an IPv4 origin. Plain HTTP requires a private, isolated LAN.
func ValidateOrigin(origin string) error {
	u, err := url.Parse(origin)
	if err == nil && u.User == nil && (u.Scheme == "http" || u.Scheme == "https") {
		ip, ipErr := netip.ParseAddr(u.Hostname())
		port := u.Port()
		n, portErr := strconv.ParseUint(port, 10, 16)
		host := ip.String()
		if port != "" {
			host += ":" + strconv.FormatUint(n, 10)
		}
		if ipErr == nil && ip.Is4() && (ip.IsPrivate() || ip.IsLoopback() || (u.Scheme == "https" && ip.IsGlobalUnicast())) &&
			(port == "" || (portErr == nil && n > 0)) && origin == u.Scheme+"://"+host {
			return nil
		}
	}
	return errors.New("expected IPv4 deployment origin without path, e.g. http://10.20.0.2:8090")
}

// MAC returns an Ethernet address in the controller's normalized form.
func MAC(s string) (string, error) {
	m, err := net.ParseMAC(s)
	if err != nil || len(m) != 6 || m[0]&1 != 0 || bytes.Equal(m, []byte{0, 0, 0, 0, 0, 0}) {
		return "", errors.New("invalid boot MAC address")
	}
	return m.String(), nil
}

const localBoot = "#!ipxe\nexit\n"

// netX is the most recently opened iPXE device. BOOTIF selects exactly the
// same NIC for the Linux DHCP request, even if its interface number differs.
func bootScript(cfg Config) func(string) string {
	chain := "#!ipxe\nchain --replace " + cfg.BaseURL + "/pxe/boot.ipxe?mac=${netX/mac:hexhyp} || exit\n"
	prefix := "#!ipxe\nkernel " + cfg.BaseURL + "/pxe/vmlinuz initrd=initrd boot=hcb netboot=hcb ip=dhcp BOOTIF=01-"
	suffix := " hcb_url=" + cfg.BaseURL + " nopersistent noprompt noresume autoinstall subiquity.autoinstallpath=/run/hcb/autoinstall.yaml --- || exit\n" +
		"initrd --name initrd " + cfg.BaseURL + "/pxe/initrd || exit\nboot || exit\n"
	// Precompute static text once. Never cache eligibility across requests.
	return func(raw string) string {
		if cfg.CanBoot == nil {
			return localBoot
		}
		if raw == "" {
			return chain
		}
		value, ok := strings.CutPrefix(raw, "mac=")
		if !ok || len(value) > 51 {
			return localBoot
		}
		value, err := url.QueryUnescape(value)
		if err != nil {
			return localBoot
		}
		mac, err := MAC(value)
		if err != nil || !cfg.CanBoot(mac) {
			return localBoot
		}
		return prefix + strings.ReplaceAll(mac, ":", "-") + suffix
	}
}

// Handler serves the fixed public resources for callers without an image
// catalog. Mount at /pxe/ without StripPrefix.
func Handler(cfg Config) (http.Handler, error) {
	h, _, err := Open(cfg)
	return h, err
}

// Open checks the assets once, returning a handler and its matching metadata.
// Verify the image catalog against this same snapshot. Reading boot.json again
// could mix two preparations and would hash both boot assets a second time.
// Changing assets requires restarting the controller.
func Open(cfg Config) (http.Handler, Metadata, error) {
	if cfg.Dir == "" {
		return http.NotFoundHandler(), Metadata{}, nil
	}
	if err := ValidateOrigin(cfg.BaseURL); err != nil {
		return nil, Metadata{}, err
	}
	m, assets, err := inspect(cfg.Dir)
	if err != nil {
		return nil, Metadata{}, err
	}
	if m.RequiresTLS && !strings.HasPrefix(cfg.BaseURL, "https://") {
		return nil, Metadata{}, errors.New("the deployment CA in this initrd requires an HTTPS deployment URL")
	}
	script := bootScript(cfg)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method != "GET" && r.Method != "HEAD" {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		switch r.URL.Path {
		case "/pxe/boot.ipxe":
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			http.ServeContent(w, r, "boot.ipxe", time.Time{}, strings.NewReader(script(r.URL.RawQuery)))
		case "/pxe/vmlinuz", "/pxe/initrd":
			name := strings.TrimPrefix(r.URL.Path, "/pxe/")
			f, err := regularFile(filepath.Join(cfg.Dir, name))
			if err != nil {
				http.Error(w, "boot asset unavailable", http.StatusServiceUnavailable)
				return
			}
			defer f.Close()
			info, err := f.Stat()
			old := assets[name]
			if err != nil || !os.SameFile(info, old) || info.Size() != old.Size() || !info.ModTime().Equal(old.ModTime()) {
				http.Error(w, "boot asset changed", http.StatusServiceUnavailable)
				return
			}
			etag := m.KernelSHA256
			if name == "initrd" {
				etag = m.InitrdSHA256
			}
			w.Header().Set("Cache-Control", "no-cache")
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("ETag", strconv.Quote(etag))
			http.ServeContent(w, r, name, info.ModTime(), f)
		default:
			http.NotFound(w, r)
		}
	}), m, nil
}
