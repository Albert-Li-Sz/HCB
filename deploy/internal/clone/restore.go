package clone

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
)

// Run is reserved for the PXE client. The one-time controller claim must
// pin both the image and the destination. No command line flag exposes a
// stand-alone write path.
func Run(ctx context.Context, req RestoreRequest, stage func(root string) error) error {
	return restore(ctx, req, stage, openTarget)
}

type target interface {
	io.ReaderAt
	io.WriterAt
	io.Closer
	Sync() error
	Zero(ctx context.Context, offset, length int64) error
	Reread() error
	// Stage exclusively owns the new root mount until the callback returns.
	// Success implies unmount and reacquisition of the same whole disk.
	Stage(ctx context.Context, layout Layout, stage func(string) error) error
}

type opener func(req RestoreRequest, layout Layout) (target, error)

type pin struct {
	offset int64
	digest [sha256.Size]byte
}

func restore(ctx context.Context, req RestoreRequest, stage func(string) error, open opener) (err error) {
	if err = checkDisk(req.Device, req.Serial, req.Size); err != nil {
		return err
	}
	if req.Confirm != ConfirmRestore(req.Serial) || req.Authorize == nil || stage == nil {
		return errors.New("expected a confirmed disk, controller authorization and a first-boot provisioner")
	}
	if err = checkDigest(req.SHA256); err != nil {
		return err
	}
	f, err := openImage(req.Image)
	if err != nil {
		return err
	}
	defer f.Close()
	stamp, err := f.Stat()
	if err != nil {
		return err
	}
	unchanged := func() bool {
		info, e := os.Lstat(req.Image)
		return e == nil && os.SameFile(info, stamp) && info.Size() == stamp.Size() && info.ModTime().Equal(stamp.ModTime())
	}
	// Validate *every* byte before opening the target. Pin each compressed
	// record too, so the second pass cannot write changed or reordered data
	// even if another process has a writable descriptor to the staged file.
	var pins []pin
	m, err := readArchive(ctx, f, req.SHA256, func(r record) error {
		pins = append(pins, pin{r.at, r.digest})
		return nil
	})
	if err != nil {
		return fmt.Errorf("verify before restore: %w", err)
	}
	if req.Size != m.Size {
		return errors.New("approved disk capacity differs from the image")
	}
	if !unchanged() {
		return errors.New("archive changed during verification")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := req.Authorize(m); err != nil {
		return fmt.Errorf("authorize verified image: %w", err)
	}
	if !unchanged() {
		return errors.New("archive changed during controller authorization")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	dst, err := open(req, m.Layout)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, dst.Close()) }()
	if !unchanged() {
		return errors.New("archive changed between verification and restore")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	head, tail := m.table(false)
	last := m.Size - int64(len(tail))
	// First retire the old boot and partition metadata. Do not publish an
	// ESP until the new installation has been checked and personalized.
	if err := dst.Zero(ctx, 0, int64(len(head))); err != nil {
		return err
	}
	if err := dst.Zero(ctx, last, int64(len(tail))); err != nil {
		return err
	}
	if err := dst.Sync(); err != nil {
		return err
	}
	cursor := int64(len(head))
	got, err := readArchive(ctx, f, req.SHA256, func(r record) error {
		if len(pins) == 0 || pins[0] != (pin{r.at, r.digest}) || r.layout != m.Layout {
			return errors.New("archive changed between verification and restore")
		}
		pins = pins[1:]
		if err := dst.Zero(ctx, cursor, r.at-cursor); err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := writeAt(dst, r.at, r.data); err != nil {
			return err
		}
		cursor = r.at + int64(len(r.data))
		if req.Progress != nil {
			req.Progress(r.done, m.Bytes)
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("restore: %w", err)
	}
	if len(pins) != 0 || got != m {
		return errors.New("unverified image contents")
	}
	if err := dst.Zero(ctx, cursor, last-cursor); err != nil {
		return err
	}
	if err := dst.Sync(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	for _, p := range m.partitions() {
		var first [4096]byte
		if _, err := dst.ReadAt(first[:], p.Offset); err != nil {
			return err
		}
		if err := m.checkStart(p, first[:]); err != nil {
			return err
		}
	}
	if err := commitTable(dst, m.Layout, false); err != nil {
		return err
	}
	if err := dst.Stage(ctx, m.Layout, stage); err != nil {
		return fmt.Errorf("provision offline root: %w", err)
	}
	if err := checkTable(dst, m.Layout, false); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := commitTable(dst, m.Layout, true); err != nil {
		return err
	}
	if req.Progress != nil {
		req.Progress(m.Bytes, m.Bytes)
	}
	return nil
}

func writeAt(dst io.WriterAt, at int64, data []byte) error {
	n, err := dst.WriteAt(data, at)
	if err != nil {
		return fmt.Errorf("disk write at %d: %w", at, err)
	}
	if n != len(data) {
		return io.ErrShortWrite
	}
	return nil
}

func commitTable(dst target, l Layout, boot bool) error {
	head, tail := l.table(boot)
	if err := writeAt(dst, l.Size-int64(len(tail)), tail); err != nil {
		return err
	}
	if err := writeAt(dst, 0, head); err != nil {
		return err
	}
	if err := dst.Sync(); err != nil {
		return err
	}
	if err := checkTable(dst, l, boot); err != nil {
		return err
	}
	return dst.Reread()
}

func checkTable(dst io.ReaderAt, l Layout, boot bool) error {
	head, tail := l.table(boot)
	for _, part := range []struct {
		offset int64
		data   []byte
	}{{0, head}, {l.Size - int64(len(tail)), tail}} {
		buf := make([]byte, len(part.data))
		if _, err := dst.ReadAt(buf, part.offset); err != nil {
			return err
		}
		if !bytes.Equal(buf, part.data) {
			return errors.New("partition table readback mismatch")
		}
	}
	return nil
}
