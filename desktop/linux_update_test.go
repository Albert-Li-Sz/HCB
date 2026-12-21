package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// Sign a disposable fixture with the same framing and JSON field names as
// scripts/manifest.mjs. Never use the repository signing key for tests.
func TestLinuxManifest(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	var cfg linuxConfig
	if err = json.Unmarshal(desktopConfig, &cfg); err != nil || cfg.ID == "" || cfg.Updater.Github == "" || cfg.Updater.Channels["stable"] == "" {
		t.Fatal("embedded update configuration missing", err)
	}
	cfg.Updater.PublicKey = base64.StdEncoding.EncodeToString(pub)
	cfg.Version = "0.4.2"
	const next = "0.5.0"
	const platform = "linux-x86_64"
	body := []byte("HCB Desktop test archive")
	digest := sha256.Sum256(body)
	makeAsset := func(version string) artifact {
		return artifact{
			URL:  fmt.Sprintf("https://github.com/%s/releases/download/v%s/HCB-Desktop-%s-%s.deb", cfg.Updater.Github, version, version, platform),
			Size: int64(len(body)), SHA256: hex.EncodeToString(digest[:]),
		}
	}
	sign := func(version string, a artifact) ([]byte, []byte) {
		data, err := json.Marshal(map[string]any{
			"version": version, "id": cfg.ID, "notes": "更新说明",
			"platforms": map[string]any{platform: map[string]any{"url": a.URL, "sha256": a.SHA256, "size": a.Size}},
		})
		if err != nil {
			t.Fatal(err)
		}
		sig := ed25519.Sign(priv, append([]byte("nsh-updater-manifest\x00"), data...))
		return data, []byte(base64.StdEncoding.EncodeToString(sig) + "\n")
	}
	valid := makeAsset(next)
	data, sig := sign(next, valid)
	got, err := verifyLinuxUpdate(cfg, "stable", "amd64", "deb", data, sig)
	if err != nil || got == nil || got.Package != valid || got.Notes != "更新说明" {
		t.Fatal("stable", got, err)
	}
	if got, err = verifyLinuxUpdate(cfg, "stable", "arm64", "deb", data, sig); err != nil || got != nil {
		t.Fatal("unpublished arch", got, err)
	}
	if _, err = verifyLinuxUpdate(cfg, "preview", "amd64", "deb", data, sig); err == nil {
		t.Fatal("wrong channel accepted")
	}
	if _, err = verifyLinuxUpdate(cfg, "stable", "amd64", "deb", append(data, ' '), sig); err == nil {
		t.Fatal("tampered manifest accepted")
	}
	preview := next + "-beta.1"
	data, sig = sign(preview, makeAsset(preview))
	if got, err = verifyLinuxUpdate(cfg, "preview", "amd64", "deb", data, sig); err != nil || got == nil || got.Version != preview {
		t.Fatal("preview", got, err)
	}
	if _, err = verifyLinuxUpdate(cfg, "stable", "amd64", "deb", data, sig); err == nil {
		t.Fatal("preview offered as stable")
	}
	for _, version := range []string{"0.4.2", "0.3.0"} {
		data, sig = sign(version, makeAsset(version))
		if got, err = verifyLinuxUpdate(cfg, "stable", "amd64", "deb", data, sig); err != nil || got != nil {
			t.Fatal("downgrade", got, err)
		}
	}
	for _, mutate := range []func(*artifact){
		func(a *artifact) { a.URL = "https://example.org/other.deb" },
		func(a *artifact) { a.SHA256 = "bad" },
		func(a *artifact) { a.Size = 0 },
		func(a *artifact) { a.Size = 1 << 32 },
	} {
		a := valid
		mutate(&a)
		data, sig = sign(next, a)
		if _, err = verifyLinuxUpdate(cfg, "stable", "amd64", "deb", data, sig); err == nil {
			t.Fatal("invalid artifact accepted", a)
		}
	}
	destination := filepath.Join(t.TempDir(), "update.deb")
	for i, b := range [][]byte{body, body[:len(body)-1], append(body, 0), make([]byte, len(body))} {
		if err = os.WriteFile(destination, b, 0600); err != nil {
			t.Fatal(err)
		}
		if (checkFile(destination, valid) == nil) != (i == 0) {
			t.Fatalf("file integrity case %d", i)
		}
	}
}

func TestLinuxPackageSelection(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	var cfg linuxConfig
	if err = json.Unmarshal(desktopConfig, &cfg); err != nil {
		t.Fatal(err)
	}
	cfg.Version = "0.4.2"
	cfg.Updater.PublicKey = base64.StdEncoding.EncodeToString(pub)
	const next = "0.5.0-beta.1"
	contents := []byte("verified package")
	digest := sha256.Sum256(contents)
	dir := t.TempDir()
	if got, err := installedFormat(dir); got != "deb" || err != nil {
		t.Fatal("legacy DEB", got, err)
	}
	marker := filepath.Join(dir, "hcb-package")
	write := func(path, contents string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(marker, "unknown")
	if _, err := installedFormat(dir); err == nil {
		t.Fatal("invalid marker silently accepted")
	}
	for arch, cpu := range map[string]string{"amd64": "x86_64", "arm64": "aarch64"} {
		for ext, suffix := range map[string]string{"deb": "", "rpm": "-rpm", "AppImage": "-appimage", "tar.gz": "-tar"} {
			t.Run(cpu+"-"+ext, func(t *testing.T) {
				write(marker, ext+"\n")
				format, err := installedFormat(dir)
				if err != nil || format != ext {
					t.Fatal(format, err)
				}
				filename := "HCB-Desktop-" + next + "-linux-" + cpu + "." + ext
				key := "linux-" + cpu + suffix
				a := artifact{URL: "https://github.com/" + cfg.Updater.Github + "/releases/download/v" + next + "/" + filename, SHA256: hex.EncodeToString(digest[:]), Size: int64(len(contents))}
				offer := func(asset artifact, want string) (*linuxUpdate, error) {
					data, err := json.Marshal(signedManifest{ID: cfg.ID, Version: next, Platforms: map[string]artifact{key: asset}})
					if err != nil {
						t.Fatal(err)
					}
					sig := ed25519.Sign(priv, append([]byte("nsh-updater-manifest\x00"), data...))
					return verifyLinuxUpdate(cfg, "preview", arch, want, data, []byte(base64.StdEncoding.EncodeToString(sig)))
				}
				// Even the same release key must not cause one app to offer
				// the other app's package.
				oldID := cfg.ID
				cfg.ID = "org.hcb.contest-center"
				if _, err := offer(a, format); err == nil {
					t.Fatal("CC accepted a Desktop URL")
				}
				cc := a
				cc.URL = fmt.Sprintf("https://github.com/%s/releases/download/v%s/HCB-CC-%s-linux-%s.%s",
					cfg.Updater.Github, next, next, cpu, ext)
				if got, err := offer(cc, format); err != nil || got == nil || got.Package != cc {
					t.Fatal("CC package", format, err)
				}
				cfg.ID = oldID
				if _, err := offer(cc, format); err == nil {
					t.Fatal("Desktop accepted a CC URL")
				}
				got, err := offer(a, format)
				if err != nil || got == nil || got.Format != ext || got.Package != a {
					t.Fatal(got, err)
				}
				for other := range linuxSuffix {
					if other == ext {
						continue
					}
					if mismatch, err := offer(a, other); err != nil || mismatch != nil {
						t.Fatal("cross-format fallback", other)
					}
					wrong := a
					wrong.URL = a.URL[:len(a.URL)-len(ext)] + other
					if _, err := offer(wrong, format); err == nil {
						t.Fatal("signed but mismatched URL accepted", other)
					}
				}
				local := filepath.Join(dir, filename)
				write(local, string(contents))
				target, err := handoffPath(local, got)
				if ext == "deb" || ext == "rpm" {
					if err == nil || target != "" {
						t.Fatal("system packages must not be opened by path")
					}
				} else if err != nil || target != dir {
					t.Fatal(target, err)
				}
				if runtime.GOOS != "windows" {
					info, err := os.Stat(local)
					if err != nil || (info.Mode()&0111 != 0) != (ext == "AppImage") {
						t.Fatal("unexpected execute bit", info, err)
					}
				}
				write(local, "tampered")
				if _, err := handoffPath(local, got); err == nil {
					t.Fatal("replaced cache file accepted")
				}
			})
		}
	}
}
