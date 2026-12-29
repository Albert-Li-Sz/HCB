package clone

import (
	"context"
	"debug/pe"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

// Only the maintenance OS needs e2fsprogs, util-linux, dosfstools and
// mtools. All formatting tools receive newly created private regular files.
type toolOutput struct{ strings.Builder }

func (b *toolOutput) Write(p []byte) (int, error) {
	if left := 8192 - b.Len(); left > 0 {
		b.Builder.Write(p[:min(left, len(p))])
	}
	return len(p), nil
}

func run(ctx context.Context, tool string, args ...string) (string, error) {
	return runTool(ctx, nil, tool, args...)
}

// Pass the original O_EXCL scratch descriptor to every filesystem writer.
// Even if the named temporary file is moved or replaced, a formatting tool
// must never be redirected to another file or a block device.
const scratchFD = "/proc/self/fd/3"

func runTool(ctx context.Context, f *os.File, tool string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, tool, args...)
	if f != nil {
		if info, err := f.Stat(); err != nil || !info.Mode().IsRegular() {
			return "", errors.New("formatting requires a private regular file")
		}
		cmd.ExtraFiles = []*os.File{f}
	}
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL=C", "HOME=/nonexistent"}
	var out, log toolOutput
	cmd.Stdout = &out
	cmd.Stderr = &log
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", fmt.Errorf("%s: %w (%s)", filepath.Base(tool), err, strings.TrimSpace(log.String()))
	}
	return out.String(), nil
}

func makeSparse(path string, size int64) (*os.File, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err := f.Truncate(size); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func buildRoot(ctx context.Context, tmp, root string, l Layout) error {
	f, err := makeSparse(filepath.Join(tmp, "root.ext4"), l.Root.Size)
	if err != nil {
		return err
	}
	defer f.Close()
	// mke2fs -d preserves Unix permissions, hardlinks and extended attributes.
	// Unallocated blocks, the journal and deleted files are never imported.
	_, err = runTool(ctx, f, "/usr/sbin/mke2fs", "-q", "-t", "ext4", "-b", "4096", "-U", l.Root.UUID,
		"-E", "nodiscard,lazy_itable_init=1,lazy_journal_init=1", "-d", root, scratchFD)
	if err != nil {
		return err
	}
	_, err = runTool(ctx, f, "/usr/sbin/e2fsck", "-f", "-n", scratchFD)
	return err
}

func checkLoader(path string) error {
	if err := bootFile(path, 32<<20); err != nil {
		return err
	}
	exe, err := pe.Open(path)
	if err != nil {
		return fmt.Errorf("read EFI application: %w", err)
	}
	defer exe.Close()
	opt, ok := exe.OptionalHeader.(*pe.OptionalHeader64)
	if !ok || exe.Machine != pe.IMAGE_FILE_MACHINE_AMD64 || opt.Subsystem != pe.IMAGE_SUBSYSTEM_EFI_APPLICATION {
		return fmt.Errorf("expected an amd64 EFI application at %s", path)
	}
	return nil
}

func buildESP(ctx context.Context, tmp, esp string, l Layout) error {
	f, err := makeSparse(filepath.Join(tmp, "efi.fat"), l.ESP.Size)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = runTool(ctx, f, "/usr/sbin/mkfs.fat", "--invariant", "-F", "32", "-g", "1/1", "-S", strconv.Itoa(l.Sector),
		"-h", strconv.FormatInt(l.ESP.Offset/int64(l.Sector), 10), "-i", strings.ReplaceAll(l.ESP.UUID, "-", ""), scratchFD)
	if err != nil {
		return err
	}
	_, err = runTool(ctx, f, "/usr/bin/mmd", "-i", scratchFD, "::/EFI", "::/EFI/ubuntu", "::/EFI/BOOT")
	if err != nil {
		return err
	}
	// Never redistribute the rest of the original ESP. A new firmware has
	// no Ubuntu NVRAM entry, so install the standard removable-media fallback
	// alongside the normal signed shim and GRUB executables.
	stub := filepath.Join(tmp, "grub.cfg")
	config := "search.fs_uuid " + l.Root.UUID + " root\nset prefix=($root)'/boot/grub'\nconfigfile $prefix/grub.cfg\n"
	cfg, err := os.OpenFile(stub, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = cfg.WriteString(config)
	if err := errors.Join(err, cfg.Close()); err != nil {
		return err
	}
	for _, name := range []string{"shimx64.efi", "grubx64.efi", "mmx64.efi", "grub.cfg"} {
		src := filepath.Join(esp, "EFI/ubuntu", name)
		if name == "grub.cfg" {
			src = stub
		} else {
			if name == "mmx64.efi" {
				if _, err := os.Lstat(src); os.IsNotExist(err) {
					continue
				}
			}
			if err := checkLoader(src); err != nil {
				return err
			}
		}
		fallback := name
		if name == "shimx64.efi" {
			fallback = "BOOTX64.EFI"
		}
		for _, dest := range []string{"::/EFI/ubuntu/" + name, "::/EFI/BOOT/" + fallback} {
			if _, err := runTool(ctx, f, "/usr/bin/mcopy", "-i", scratchFD, src, dest); err != nil {
				return err
			}
		}
	}
	_, err = runTool(ctx, f, "/usr/sbin/fsck.fat", "-n", scratchFD)
	return err
}

func sparseSource(f *os.File, size int64) source {
	return source{f, func(off int64) (int64, error) {
		const seekData = 3
		n, err := syscall.Seek(int(f.Fd()), off, seekData)
		switch err {
		case syscall.ENXIO:
			return size, nil
		case syscall.EINVAL, syscall.ENOTSUP:
			return off, nil
		default:
			return n, err
		}
	}}
}

func publish(ctx context.Context, tmp, out string, l Layout, progress func(int64, int64)) (Manifest, error) {
	sources := make(map[Partition]source)
	for p, name := range map[Partition]string{l.Root: "root.ext4", l.ESP: "efi.fat"} {
		f, err := os.Open(filepath.Join(tmp, name))
		if err != nil {
			return Manifest{}, err
		}
		defer f.Close()
		if info, err := f.Stat(); err != nil || !info.Mode().IsRegular() || info.Size() != p.Size {
			return Manifest{}, errors.New("unexpected rebuilt filesystem size or type")
		}
		sources[p] = sparseSource(f, p.Size)
	}
	file, err := os.OpenFile(filepath.Join(tmp, "archive"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return Manifest{}, err
	}
	m, err := writeArchive(ctx, file, l, sources, progress)
	if err == nil {
		err = file.Sync()
	}
	if err = errors.Join(err, file.Close()); err != nil {
		return Manifest{}, err
	}
	verified, err := Inspect(ctx, file.Name(), m.SHA256)
	if err != nil {
		return Manifest{}, err
	}
	if verified != m {
		return Manifest{}, errors.New("capture verification mismatch")
	}
	if err := ctx.Err(); err != nil {
		return Manifest{}, err
	}
	// Publish in one step. A pre-existing path, including a symlink installed
	// after capture began, must never be overwritten.
	dir, err := os.Open(filepath.Dir(out))
	if err != nil {
		return Manifest{}, err
	}
	defer dir.Close()
	if err := os.Link(file.Name(), out); err != nil {
		return Manifest{}, err
	}
	if err := dir.Sync(); err != nil {
		return Manifest{}, err
	}
	return m, nil
}
