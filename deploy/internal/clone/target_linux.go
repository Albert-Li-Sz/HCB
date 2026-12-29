package clone

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"time"
	"unsafe"

	"hcb/deploy/internal/provision"
)

// Linux block ioctls for the supported Ubuntu amd64 boot environment.
const (
	blkReread = 0x125f
	blkZero   = 0x127f
)

type linuxTarget struct {
	*os.File
	device, generation string
	req                RestoreRequest
	zeros              []byte
}

func openTarget(req RestoreRequest, l Layout) (target, error) {
	if os.Geteuid() != 0 || runtime.GOARCH != "amd64" {
		return nil, errors.New("clone restore requires the root amd64 boot client")
	}
	if info, err := os.Stat("/sys/firmware/efi"); err != nil || !info.IsDir() {
		return nil, errors.New("UEFI boot is required for this workstation image")
	}
	t := &linuxTarget{req: req}
	if err := t.acquire(l); err != nil {
		return nil, err
	}
	return t, nil
}

func (t *linuxTarget) acquire(l Layout) error {
	d, s, err := findDisk(t.req.Device, t.req.Serial, t.req.Size)
	if err != nil {
		return err
	}
	if d.Sector != l.Sector || d.Size != l.Size || !d.idle(s) {
		return errors.New("target is active or sector geometry differs from the image")
	}
	generation := readValue("/sys/block/"+filepath.Base(d.Name), "diskseq")
	if t.device != "" && (t.device != d.dev || t.generation != generation) {
		return errors.New("disk changed during installation")
	}
	// O_EXCL on a Linux block device also rejects users invisible to our
	// mount namespace. Never retry without it.
	f, err := os.OpenFile(d.Name, os.O_RDWR|syscall.O_EXCL|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return fmt.Errorf("exclusive access to %s: %w", d.Name, err)
	}
	info, statErr := f.Stat()
	size, seekErr := f.Seek(0, io.SeekEnd)
	check, now, probeErr := findDisk(d.Name, d.Serial, d.Size)
	if statErr != nil || checkBlock(info, d.dev) != nil || seekErr != nil || size != d.Size || probeErr != nil ||
		check.dev != d.dev || check.Sector != d.Sector || !check.idle(now) ||
		readValue("/sys/block/"+filepath.Base(d.Name), "diskseq") != generation {
		f.Close()
		return errors.New("target identity changed while obtaining exclusive access")
	}
	t.File, t.device, t.generation = f, d.dev, generation
	return nil
}

func (t *linuxTarget) Close() error {
	if t.File == nil {
		return nil
	}
	f := t.File
	t.File = nil
	return f.Close()
}

func (t *linuxTarget) Zero(ctx context.Context, at, length int64) error {
	if length < 0 || at < 0 || length > t.req.Size-at {
		return errors.New("invalid zero range")
	}
	// A discard alone does not guarantee that a future read returns zero.
	// Use the kernel's zeroing operation, with a bounded explicit fallback.
	for length > 0 {
		if err := ctx.Err(); err != nil {
			return err
		}
		n := min(length, int64(128<<20))
		if t.zeros == nil {
			span := [2]uint64{uint64(at), uint64(n)}
			_, _, e := syscall.Syscall(syscall.SYS_IOCTL, t.Fd(), blkZero, uintptr(unsafe.Pointer(&span)))
			runtime.KeepAlive(t)
			switch e {
			case 0:
			case syscall.ENOTTY, syscall.EOPNOTSUPP, syscall.ENOSYS, syscall.EINVAL:
				t.zeros = make([]byte, frameSize)
			default:
				return fmt.Errorf("zero at %d: %w", at, e)
			}
		}
		if t.zeros != nil {
			n = min(n, int64(len(t.zeros)))
			if err := writeAt(t, at, t.zeros[:n]); err != nil {
				return err
			}
		}
		at += n
		length -= n
	}
	return nil
}

func (t *linuxTarget) Reread() error {
	_, _, e := syscall.Syscall(syscall.SYS_IOCTL, t.Fd(), blkReread, 0)
	runtime.KeepAlive(t)
	if e != 0 {
		return fmt.Errorf("refresh partition table: %w", e)
	}
	return nil
}

func (t *linuxTarget) waitRoot(ctx context.Context, l Layout) (block, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for {
		d, s, err := findDisk(t.req.Device, t.req.Serial, t.req.Size)
		if err == nil && d.dev == t.device && d.idle(s) && d.Sector == l.Sector && len(d.parts) == 1 &&
			readValue("/sys/block/"+filepath.Base(d.Name), "diskseq") == t.generation {
			p := d.parts[0]
			node, e := os.Lstat(p.path)
			if p.number == l.Root.Number && p.start == l.Root.Offset && p.size == l.Root.Size && e == nil && checkBlock(node, p.dev) == nil {
				return p, nil
			}
		}
		select {
		case <-ctx.Done():
			return block{}, fmt.Errorf("wait for restored partition: %w", ctx.Err())
		case <-ticker.C:
		}
	}
}

func (t *linuxTarget) Stage(ctx context.Context, l Layout, stage func(string) error) error {
	if err := t.Close(); err != nil {
		return err
	}
	p, err := t.waitRoot(ctx, l)
	if err != nil {
		return err
	}
	if err := stageMounted(ctx, p, stage); err != nil {
		return err
	}
	return t.acquire(l)
}

func stageMounted(ctx context.Context, p block, stage func(string) error) (err error) {
	if err := ctx.Err(); err != nil {
		return err
	}
	root, err := os.MkdirTemp("/run", "hcb-root-")
	if err != nil {
		return err
	}
	defer os.Remove(root) // never recurse into a failed mount
	const flags = syscall.MS_NODEV | syscall.MS_NOEXEC | syscall.MS_NOSUID
	if err := syscall.Mount(p.path, root, "ext4", flags, ""); err != nil {
		return err
	}
	defer func() { err = errors.Join(err, syscall.Unmount(root, 0)) }()
	if dev, err := deviceNumber(root); err != nil || dev != p.dev {
		return errors.New("restored mount does not match the approved partition")
	}
	if err := provision.CheckSeal(root); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return stage(root)
}
