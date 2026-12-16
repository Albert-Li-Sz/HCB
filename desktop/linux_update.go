package main

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"time"

	"golang.org/x/mod/semver"
)

// Use the exact same key, application ID, version and channel URLs as the UI.
//
//go:embed ui/nsh.json
var desktopConfig []byte

type linuxConfig struct {
	ID, Version string
	Updater     struct {
		Github, PublicKey string
		Channels          map[string]string
	}
}
type artifact struct {
	URL, SHA256 string
	Size        int64
}
type signedManifest struct {
	ID, Version, Notes string
	Platforms          map[string]artifact
}
type linuxUpdate struct {
	Format  string   `json:"format"`
	Version string   `json:"version"`
	Notes   string   `json:"notes"`
	Package artifact `json:"-"`
}

var invalid = errors.New("invalid HCB update")

// Existing DEBs predate the marker. Read it next to our own worker, independent
// of the launch directory, the host distribution and any AppImage mount path.
func installedFormat(dir string) (string, error) {
	raw, err := os.ReadFile(filepath.Join(dir, "hcb-package"))
	if os.IsNotExist(err) {
		return "deb", nil
	}
	if err != nil {
		return "", err
	}
	format := strings.TrimSpace(string(raw))
	if _, ok := linuxSuffix[format]; !ok {
		return "", invalid
	}
	return format, nil
}

// Keep the old platform keys for DEB. Never fall back to another format.
var linuxSuffix = map[string]string{"deb": "", "rpm": "-rpm", "AppImage": "-appimage", "tar.gz": "-tar"}

func verifyLinuxUpdate(cfg linuxConfig, channel, arch, format string, raw, signature []byte) (*linuxUpdate, error) {
	key, err := base64.StdEncoding.DecodeString(cfg.Updater.PublicKey)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return nil, invalid
	}
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(signature)))
	if err != nil || !ed25519.Verify(key, append([]byte("nsh-updater-manifest\x00"), raw...), sig) {
		return nil, invalid
	}
	var doc signedManifest
	if json.Unmarshal(raw, &doc) != nil || doc.ID != cfg.ID {
		return nil, invalid
	}
	version := "v" + doc.Version
	if !semver.IsValid(version) || semver.Canonical(version) != version || (channel == "stable") != (semver.Prerelease(version) == "") {
		return nil, invalid
	}
	if semver.Compare(version, "v"+cfg.Version) <= 0 {
		return nil, nil
	}
	platform := map[string]string{"amd64": "linux-x86_64", "arm64": "linux-aarch64"}[arch]
	suffix, ok := linuxSuffix[format]
	if platform == "" || !ok {
		return nil, invalid
	}
	asset, ok := doc.Platforms[platform+suffix]
	if !ok {
		return nil, nil
	}
	product := "HCB-Desktop"
	if cfg.ID == "org.hcb.contest-center" {
		product = "HCB-CC"
	}
	expected := fmt.Sprintf("https://github.com/%s/releases/download/v%s/%s-%s-%s.%s", cfg.Updater.Github, doc.Version, product, doc.Version, platform, format)
	digest, err := hex.DecodeString(asset.SHA256)
	if err != nil || len(digest) != 32 || asset.URL != expected || asset.Size <= 0 || asset.Size > 2<<30 {
		return nil, invalid
	}
	return &linuxUpdate{format, doc.Version, doc.Notes, asset}, nil
}

func getUpdate(ctx context.Context, url string, dest io.Writer, limit int64) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	client := http.Client{CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if len(via) > 6 || r.URL.Scheme != "https" {
			return invalid
		}
		return nil
	}}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK || res.ContentLength > limit {
		return invalid
	}
	n, err := io.Copy(dest, io.LimitReader(res.Body, limit+1))
	if err != nil || n > limit {
		return invalid
	}
	return nil
}

func checkLinux(ctx context.Context, channel string) (*linuxUpdate, error) {
	var cfg linuxConfig
	if json.Unmarshal(desktopConfig, &cfg) != nil || (channel != "stable" && channel != "preview") {
		return nil, invalid
	}
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	format, err := installedFormat(filepath.Dir(exe))
	if err != nil {
		return nil, err
	}
	url := cfg.Updater.Channels[channel]
	var data, sig strings.Builder
	if getUpdate(ctx, url, &data, 1<<20) != nil || getUpdate(ctx, url+".sig", &sig, 512) != nil {
		return nil, invalid
	}
	return verifyLinuxUpdate(cfg, channel, runtime.GOARCH, format, []byte(data.String()), []byte(sig.String()))
}
func checkFile(file string, asset artifact) error {
	in, err := os.Open(file)
	if err != nil {
		return err
	}
	defer in.Close()
	hash := sha256.New()
	size, err := io.Copy(hash, io.LimitReader(in, asset.Size+1))
	if err != nil || size != asset.Size || hex.EncodeToString(hash.Sum(nil)) != asset.SHA256 {
		return invalid
	}
	return nil
}

type downloadMeter struct{ received atomic.Int64 }

func (m *downloadMeter) Write(p []byte) (int, error) {
	m.received.Add(int64(len(p)))
	return len(p), nil
}

func saveLinuxPackage(ctx context.Context, asset artifact, meter *downloadMeter) (string, error) {
	cache, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	var cfg linuxConfig
	if json.Unmarshal(desktopConfig, &cfg) != nil || (cfg.ID != "org.hcb.desktop" && cfg.ID != "org.hcb.contest-center") {
		return "", invalid
	}
	dir := filepath.Join(cache, cfg.ID, "updates")
	if err = os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	target := filepath.Join(dir, filepath.Base(asset.URL))
	if checkFile(target, asset) == nil {
		return target, nil
	}
	file, err := os.CreateTemp(dir, "download-*.part")
	if err != nil {
		return "", err
	}
	defer os.Remove(file.Name())
	err = getUpdate(ctx, asset.URL, io.MultiWriter(file, meter), asset.Size)
	closeErr := file.Close()
	if err != nil || closeErr != nil || checkFile(file.Name(), asset) != nil {
		return "", invalid
	}
	return target, os.Rename(file.Name(), target)
}

// Never run a downloaded portable program. Reveal the verified package so
// the operator can replace it at a convenient time without interrupting jobs.
func handoffPath(file string, selected *linuxUpdate) (string, error) {
	if selected == nil || checkFile(file, selected.Package) != nil {
		return "", invalid
	}
	switch selected.Format {
	case "AppImage":
		if err := os.Chmod(file, 0700); err != nil {
			return "", err
		}
		return filepath.Dir(file), nil
	case "tar.gz":
		return filepath.Dir(file), nil
	case "deb", "rpm":
		return file, nil
	default:
		return "", invalid
	}
}

// This pipe has its own lifetime. Stopping the printing and desk pipes for an
// upgrade must not discard the verified selection, or block queue heartbeats.
func updates(ctx context.Context, in io.Reader, out io.Writer) error {
	if runtime.GOOS != "linux" {
		return invalid
	}
	scanner := bufio.NewScanner(in)
	encoder := json.NewEncoder(out)
	var selected *linuxUpdate
	var file string
	type result struct {
		path string
		err  error
	}
	var done chan result
	var meter *downloadMeter
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	for scanner.Scan() {
		var req struct{ Action, Argument string }
		if json.Unmarshal(scanner.Bytes(), &req) != nil {
			return invalid
		}
		var err error
		if done != nil && req.Action != "deb.progress" {
			return invalid
		}
		reply := make(map[string]any)
		switch req.Action {
		case "deb.check":
			file = ""
			task, cancel := context.WithTimeout(ctx, 25*time.Second)
			selected, err = checkLinux(task, req.Argument)
			cancel()
		case "deb.download":
			if selected == nil || selected.Version != req.Argument {
				err = invalid
				break
			}
			file = ""
			meter = new(downloadMeter)
			done = make(chan result, 1)
			go func(asset artifact, m *downloadMeter, ch chan<- result) {
				task, cancel := context.WithTimeout(ctx, 15*time.Minute)
				defer cancel()
				path, err := saveLinuxPackage(task, asset, m)
				ch <- result{path, err}
			}(selected.Package, meter, done)
			fallthrough
		case "deb.progress":
			if done == nil || selected == nil || selected.Version != req.Argument {
				return invalid
			}
			select {
			case r := <-done:
				file, err, done = r.path, r.err, nil
			case <-time.After(500 * time.Millisecond):
				reply["progress"] = map[string]int64{"received": meter.received.Load(), "total": selected.Package.Size}
			}
		case "deb.install":
			if selected == nil || selected.Version != req.Argument {
				err = invalid
				break
			}
			// Delegate authorization and package replacement to the OS. Never
			// write to /usr or collect a system password in HCB.
			var target string
			target, err = handoffPath(file, selected)
			if err == nil {
				err = exec.CommandContext(ctx, "/usr/bin/xdg-open", target).Run()
			}
		default:
			err = invalid
		}
		reply["ok"] = err == nil
		if req.Action == "deb.check" {
			reply["info"] = selected
		}
		if err := encoder.Encode(reply); err != nil {
			return err
		}
	}
	return scanner.Err()
}
