package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"testing"
)

func TestSystemUpdateDoesNotReturnMutablePath(t *testing.T) {
	for _, format := range []string{"deb", "rpm", "tar.gz", "AppImage"} {
		dir := t.TempDir()
		name := filepath.Join(dir, "item."+format)
		b := []byte("package")
		if err := os.WriteFile(name, b, 0600); err != nil {
			t.Fatal(err)
		}
		info := &linuxUpdate{Format: format, Package: artifact{Size: int64(len(b)), SHA256: fmt.Sprintf("%x", sha256.Sum256(b))}}
		path, err := handoffPath(name, info)
		if format == "deb" || format == "rpm" {
			if err == nil || path != "" {
				t.Error("returned mutable system package to desktop opener", format)
			}
		} else if err != nil || path != dir {
			t.Fatal("portable", err)
		}
	}
}

func TestVerifiedSystemHandoff(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	platform := map[string]string{"amd64": "linux-x86_64", "arm64": "linux-aarch64"}[runtime.GOARCH]
	if platform == "" {
		t.Skip("unsupported Linux update target")
	}
	for id, product := range map[string]string{"org.hcb.desktop": "HCB-Desktop", "org.hcb.contest-center": "HCB-CC"} {
		for _, format := range []string{"deb", "rpm"} {
			t.Run(product+"-"+format, func(t *testing.T) {
				cfg := linuxConfig{ID: id, Version: "0.7.0-rc.1"}
				cfg.Updater.PublicKey = base64.StdEncoding.EncodeToString(pub)
				cfg.Updater.Github = "test/project"
				data := []byte("signed package")
				asset := artifact{
					URL:    fmt.Sprintf("https://github.com/test/project/releases/download/v0.7.0/%s-0.7.0-%s.%s", product, platform, format),
					SHA256: fmt.Sprintf("%x", sha256.Sum256(data)), Size: int64(len(data)),
				}
				raw, err := json.Marshal(signedManifest{ID: id, Version: "0.7.0", Platforms: map[string]artifact{platform + linuxSuffix[format]: asset}})
				if err != nil {
					t.Fatal(err)
				}
				sig := ed25519.Sign(priv, append([]byte("nsh-updater-manifest\x00"), raw...))
				offer, err := verifyLinuxUpdate(cfg, "stable", runtime.GOARCH, format, raw, []byte(base64.StdEncoding.EncodeToString(sig)))
				if err != nil || offer == nil {
					t.Fatal("offer", err)
				}
				dir, cache := t.TempDir(), filepath.Join(t.TempDir(), "cache."+format)
				write := func(b []byte) {
					if err := os.WriteFile(cache, b, 0600); err != nil {
						t.Fatal(err)
					}
				}
				empty := func() {
					items, err := os.ReadDir(dir)
					if err != nil || len(items) != 0 {
						t.Fatal("staging cleanup", err)
					}
				}
				installs := 0
				consume := func(path string) error {
					b, e := os.ReadFile(path)
					if e != nil || !bytes.Equal(b, data) || path == cache {
						t.Fatal("wrong bytes", e)
					}
					if runtime.GOOS != "windows" {
						for _, p := range []string{path, filepath.Dir(path)} {
							f, e := os.Stat(p)
							if e != nil || f.Mode().Perm()&0077 != 0 {
								t.Fatal("exposed staging", e)
							}
						}
					}
					installs++
					return nil
				}
				ctx := context.Background()
				run := func(c context.Context, r io.Reader) error { return stageSystemInstall(c, cfg, format, dir, r, consume) }
				write(data)
				err = handoffUpdate(ctx, cache, offer, func(c context.Context, r io.Reader) error {
					// Unix permits replacing the path while the original file is open.
					// Windows normally prevents that rename with ERROR_SHARING_VIOLATION.
					const sharingViolation = syscall.Errno(32)
					if e := os.Rename(cache, cache+".old"); e == nil {
						write([]byte("replacement"))
					} else if runtime.GOOS != "windows" || !errors.Is(e, sharingViolation) {
						t.Fatal(e)
					}
					return run(c, r)
				})
				if err != nil || installs != 1 {
					t.Fatal("replacement", err)
				}
				empty()
				write(data)
				err = handoffUpdate(ctx, cache, offer, func(c context.Context, r io.Reader) error {
					write(bytes.Repeat([]byte("x"), len(data)))
					return run(c, r)
				})
				if err == nil {
					t.Fatal("in-place change")
				}
				badSig := bytes.Clone(offer.proof)
				badSig[5] ^= 1
				for _, input := range [][]byte{append(badSig, data...), append(bytes.Clone(offer.proof), data[:2]...), append(append(bytes.Clone(offer.proof), data...), 1)} {
					if run(ctx, bytes.NewReader(input)) == nil {
						t.Fatal("invalid transfer accepted")
					}
					empty()
				}
				write(data)
				cancelled, cancel := context.WithCancel(ctx)
				cancel()
				if handoffUpdate(cancelled, cache, offer, run) == nil || installs != 1 {
					t.Fatal("cancelled installation")
				}
				empty()
				if err := handoffUpdate(ctx, cache, offer, run); err != nil || installs != 2 {
					t.Fatal("retry", err)
				}
				empty()
			})
		}
	}
}
