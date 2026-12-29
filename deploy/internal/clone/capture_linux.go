package clone

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"hcb/deploy/internal/provision"
)

func capture(ctx context.Context, req CaptureRequest) (Manifest, error) {
	if os.Geteuid() != 0 {
		return Manifest{}, errors.New("capture requires root on a separate Linux maintenance system")
	}
	if err := ctx.Err(); err != nil {
		return Manifest{}, err
	}
	l, err := sourceLayout(ctx, req)
	if err != nil {
		return Manifest{}, err
	}
	if err := checkBoot(req.Root, l); err != nil {
		return Manifest{}, err
	}
	out, err := filepath.Abs(req.Out)
	if err != nil {
		return Manifest{}, err
	}
	dir := filepath.Dir(out)
	if clean, err := filepath.EvalSymlinks(dir); err != nil || clean != dir {
		return Manifest{}, errors.New("use a real, independent output directory without symlinks")
	}
	if inside(dir, req.Root) || inside(dir, req.ESP) {
		return Manifest{}, errors.New("store images on independent media")
	}
	tmp, err := os.MkdirTemp(dir, ".hcb-capture-")
	if err != nil {
		return Manifest{}, err
	}
	defer os.RemoveAll(tmp)
	// Validate the small boot partition and its tools before spending time
	// rebuilding the much larger Ubuntu filesystem.
	if err := buildESP(ctx, tmp, req.ESP, l); err != nil {
		return Manifest{}, err
	}
	if err := buildRoot(ctx, tmp, req.Root, l); err != nil {
		return Manifest{}, err
	}
	// Detect a missing or replaced source mount during long capture jobs.
	again, err := sourceLayout(ctx, req)
	if err != nil {
		return Manifest{}, err
	}
	if again != l {
		return Manifest{}, errors.New("offline source changed during capture")
	}
	return publish(ctx, tmp, out, l, req.Progress)
}

func inside(path, parent string) bool { return path == parent || strings.HasPrefix(path, parent+"/") }

func sourceLayout(ctx context.Context, req CaptureRequest) (Layout, error) {
	d, s, err := findDisk(req.Device, req.Serial, req.Size)
	if err != nil {
		return Layout{}, err
	}
	root, esp, err := sourceMounts(d, s, req.Root, req.ESP)
	if err != nil {
		return Layout{}, err
	}
	for path, p := range map[string]block{req.Root: root, req.ESP: esp} {
		canonical, e := filepath.EvalSymlinks(path)
		if e != nil || canonical != path {
			return Layout{}, errors.New("capture requires canonical mount points without symlinks")
		}
		dev, err := deviceNumber(path)
		if err != nil || dev != p.dev {
			return Layout{}, errors.New("source mount identity mismatch")
		}
		node, e := os.Lstat(p.path)
		if e != nil || checkBlock(node, p.dev) != nil {
			return Layout{}, errors.New("source block identity mismatch")
		}
	}
	if err := provision.CheckSeal(req.Root); err != nil {
		return Layout{}, fmt.Errorf("seal master before capture: %w", err)
	}
	table, err := identify(ctx, d.Name)
	if err != nil {
		return Layout{}, err
	}
	if table["PTTYPE"] != "gpt" {
		return Layout{}, errors.New("expected GPT on the offline master")
	}
	l := Layout{Size: d.Size, Sector: d.Sector, ID: strings.ToLower(table["PTUUID"])}
	l.Root, err = partitionID(ctx, root, "ext4", rootType)
	if err != nil {
		return Layout{}, err
	}
	l.ESP, err = partitionID(ctx, esp, "vfat", efiType)
	if err != nil {
		return Layout{}, err
	}
	return l, l.validate()
}

func sourceMounts(d hardware, s state, root, esp string) (block, block, error) {
	fail := errors.New("expected exactly one offline read-only ext4 root and one separate read-only FAT EFI mount, with no submounts")
	if len(d.parts) != 2 || !filepath.IsAbs(root) || !filepath.IsAbs(esp) || root == "/" || esp == "/" ||
		filepath.Clean(root) != root || filepath.Clean(esp) != esp || inside(root, esp) || inside(esp, root) {
		return block{}, block{}, fail
	}
	var r, e block
	for _, m := range s.mounts {
		if !d.owns(m.dev) && !inside(m.path, root) && !inside(m.path, esp) {
			continue
		}
		var got block
		for _, p := range d.parts {
			if p.dev == m.dev {
				got = p
			}
		}
		if !m.readOnly || m.root != "/" || got.dev == "" {
			return block{}, block{}, fail
		}
		switch {
		case m.path == root && m.kind == "ext4" && r.dev == "":
			r = got
		case m.path == esp && m.kind == "vfat" && e.dev == "":
			e = got
		default:
			return block{}, block{}, fail
		}
	}
	if r.dev == "" || e.dev == "" || r.dev == e.dev {
		return block{}, block{}, fail
	}
	return r, e, nil
}

func identify(ctx context.Context, path string) (map[string]string, error) {
	raw, err := run(ctx, "/usr/sbin/blkid", "-p", "-o", "export", path)
	if err != nil {
		return nil, err
	}
	fields := make(map[string]string)
	for _, line := range strings.Split(raw, "\n") {
		if k, v, ok := strings.Cut(line, "="); ok {
			fields[k] = v
		}
	}
	return fields, nil
}

func partitionID(ctx context.Context, p block, fs, kind string) (Partition, error) {
	data, err := identify(ctx, p.path)
	if err != nil {
		return Partition{}, err
	}
	if data["TYPE"] != fs || data["PART_ENTRY_SCHEME"] != "gpt" || !strings.EqualFold(data["PART_ENTRY_TYPE"], kind) {
		return Partition{}, fmt.Errorf("expected a direct %s GPT partition on %s", fs, p.path)
	}
	return Partition{p.number, p.start, p.size, strings.ToLower(data["PART_ENTRY_UUID"]), data["UUID"]}, nil
}

func bootFile(path string, limit int64) error {
	canonical, err := filepath.EvalSymlinks(path)
	if err != nil || canonical != path {
		return fmt.Errorf("missing or unsafe boot file %s", path)
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 || info.Size() > limit {
		return fmt.Errorf("unexpected boot file %s", path)
	}
	return nil
}

func checkBoot(root string, l Layout) error {
	for _, name := range []string{"swapfile", "swap.img", "swap"} {
		if _, err := os.Lstat(filepath.Join(root, name)); !os.IsNotExist(err) {
			return errors.New("the master must not contain a swap file")
		}
	}
	path := filepath.Join(root, "etc/fstab")
	if err := bootFile(path, 1<<20); err != nil {
		return err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if err := checkFstab(string(raw), l); err != nil {
		return err
	}
	path = filepath.Join(root, "boot/grub/grub.cfg")
	if err := bootFile(path, 16<<20); err != nil {
		return err
	}
	raw, err = os.ReadFile(path)
	if err != nil {
		return err
	}
	if !strings.Contains(string(raw), l.Root.UUID) {
		return errors.New("GRUB does not reference the sealed root UUID")
	}
	entries, err := os.ReadDir(filepath.Join(root, "boot"))
	if err != nil {
		return err
	}
	for _, e := range entries {
		version, ok := strings.CutPrefix(e.Name(), "vmlinuz-")
		if ok && version != "" && bootFile(filepath.Join(root, "boot", e.Name()), 1<<30) == nil &&
			bootFile(filepath.Join(root, "boot/initrd.img-"+version), 1<<30) == nil {
			return nil
		}
	}
	return errors.New("missing Ubuntu kernel and matching initramfs")
}

func checkFstab(raw string, l Layout) error {
	want := map[string]Partition{"/": l.Root, "/boot/efi": l.ESP}
	for _, line := range strings.Split(raw, "\n") {
		entry, _, _ := strings.Cut(line, "#")
		f := strings.Fields(entry)
		if len(f) == 0 {
			continue
		}
		if len(f) < 4 {
			return errors.New("invalid fstab in master")
		}
		p, ok := want[f[1]]
		if !ok || p == l.Root && f[2] != "ext4" || p == l.ESP && f[2] != "vfat" {
			return errors.New("expected the HCB direct root and EFI layout only")
		}
		if f[0] != "UUID="+p.UUID && f[0] != "/dev/disk/by-uuid/"+p.UUID &&
			f[0] != "PARTUUID="+p.ID && f[0] != "/dev/disk/by-partuuid/"+p.ID {
			return errors.New("fstab must identify the master's partitions by UUID or PARTUUID")
		}
		delete(want, f[1])
	}
	if len(want) > 0 {
		return errors.New("missing root or EFI entry in fstab")
	}
	return nil
}
