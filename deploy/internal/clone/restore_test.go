package clone

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A newly created sparse file is the only writable target used by tests.
// Keep track of nonzero markers that must be cleared, without allocating
// the virtual disk's full capacity.
type testDisk struct {
	*os.File
	offline    string
	markers    map[int64]bool
	rereads    int
	shortWrite bool
}

func newTestDisk(t *testing.T, l Layout) *testDisk {
	t.Helper()
	f, err := os.Create(filepath.Join(t.TempDir(), "target.img"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { f.Close() })
	if err := f.Truncate(l.Size); err != nil {
		t.Fatal(err)
	}
	markers := map[int64]bool{
		0: true, 256 << 10: true, l.ESP.Offset + 32<<20: true, l.Root.Offset + 32<<20: true, l.Size - 1<<20: true, l.Size - 1: true,
	}
	for pos := range markers {
		if _, err := f.WriteAt([]byte{1}, pos); err != nil {
			t.Fatal(err)
		}
	}
	return &testDisk{File: f, offline: t.TempDir(), markers: markers}
}

func (d *testDisk) Zero(ctx context.Context, at, n int64) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	info, err := d.Stat()
	if err != nil {
		return err
	}
	if at < 0 || n < 0 || at+n > info.Size() {
		return errors.New("invalid range")
	}
	for pos := range d.markers {
		if pos >= at && pos < at+n {
			if _, err := d.File.WriteAt([]byte{0}, pos); err != nil {
				return err
			}
			delete(d.markers, pos)
		}
	}
	return nil
}

func (d *testDisk) WriteAt(b []byte, off int64) (int, error) {
	if d.shortWrite {
		return len(b) - 1, nil
	}
	for pos := range d.markers {
		if pos >= off && pos < off+int64(len(b)) {
			delete(d.markers, pos)
		}
	}
	return d.File.WriteAt(b, off)
}

func (d *testDisk) Reread() error { d.rereads++; return nil }

func (d *testDisk) Stage(_ context.Context, l Layout, stage func(string) error) error {
	if err := checkTable(d, l, false); err != nil {
		return err
	}
	if d.rereads != 1 || len(d.markers) > 0 {
		return errors.New("stage before zeroing or rereading table")
	}
	return stage(d.offline)
}

func (d *testDisk) open(RestoreRequest, Layout) (target, error) { return d, nil }

func testRequest(path string, m Manifest) RestoreRequest {
	return RestoreRequest{
		Image: path, SHA256: m.SHA256, Device: "/dev/nvme0n1", Serial: "LAB-0001",
		Size: m.Size, Confirm: ConfirmRestore("LAB-0001"),
		Authorize: func(got Manifest) error {
			if got != m {
				return errors.New("unexpected manifest")
			}
			return nil
		},
	}
}

func TestRestore(t *testing.T) {
	path, m := testArchive(t, 82)
	d := newTestDisk(t, m.Layout)
	req := testRequest(path, m)
	claims := 0
	req.Authorize = func(got Manifest) error {
		claims++
		if got != m || d.rereads != 0 || len(d.markers) != 6 {
			t.Fatal("claim must precede writes and identify the approved image")
		}
		return nil
	}
	var seen int64
	req.Progress = func(done, total int64) {
		if done <= seen || total != m.Bytes || done > total {
			t.Fatal("invalid progress")
		}
		seen = done
	}
	stage := func(root string) error {
		if root != d.offline {
			t.Fatal("wrong root")
		}
		if err := checkTable(d, m.Layout, true); err == nil {
			t.Fatal("premature ESP")
		}
		return os.WriteFile(filepath.Join(root, "configured"), []byte("ok"), 0600)
	}
	if err := restore(context.Background(), req, stage, d.open); err != nil {
		t.Fatal(err)
	}
	if d.rereads != 2 || seen != m.Bytes || claims != 1 {
		t.Fatal("incomplete restore")
	}
	if _, err := os.Stat(filepath.Join(d.offline, "configured")); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(d.Name())
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := checkTable(f, m.Layout, true); err != nil {
		t.Fatal(err)
	}
	for _, p := range m.partitions() {
		var suffix [3]byte
		if _, err := f.ReadAt(suffix[:], p.Offset+p.Size-3); err != nil || string(suffix[:]) != "end" {
			t.Fatalf("last frame of partition %d missing", p.Number)
		}
	}
}

func TestNeverOpenDiskBeforeApprovalAndVerification(t *testing.T) {
	path, m := testArchive(t, 42)
	deny := func(RestoreRequest, Layout) (target, error) { t.Fatal("target opened"); return nil, nil }
	stage := func(string) error { return nil }
	ctx := context.Background()
	for i, edit := range []func(*RestoreRequest){
		func(r *RestoreRequest) { r.Authorize = nil },
		func(r *RestoreRequest) {
			r.Authorize = func(Manifest) error { return errors.New("controller denied claim") }
		},
		func(r *RestoreRequest) { r.Confirm = "" },
		func(r *RestoreRequest) { r.Serial = "another" },
		func(r *RestoreRequest) { r.Device = "/dev/sda1" },
		func(r *RestoreRequest) { r.Device = "/dev/../sda" },
		func(r *RestoreRequest) { r.Serial = "0000"; r.Confirm = ConfirmRestore(r.Serial) },
		func(r *RestoreRequest) { r.SHA256 = "" },
		func(r *RestoreRequest) { r.SHA256 = strings.Repeat("a", 64) },
		func(r *RestoreRequest) { r.Size += 512 },
		func(r *RestoreRequest) { r.Image = t.TempDir() },
	} {
		req := testRequest(path, m)
		edit(&req)
		if err := restore(ctx, req, stage, deny); err == nil {
			t.Fatalf("admitted invalid input %d", i)
		}
	}
	req := testRequest(path, m)
	if err := restore(ctx, req, nil, deny); err == nil {
		t.Fatal("no stage")
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if err := restore(cancelled, req, stage, deny); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if err := os.Truncate(path, m.Bytes-1); err != nil {
		t.Fatal(err)
	}
	if err := restore(ctx, req, stage, deny); err == nil {
		t.Fatal("truncated image")
	}
}

func TestInterruptedRestoreDoesNotPublishESP(t *testing.T) {
	path, m := testArchive(t, 4)
	for _, action := range []string{"stage failure", "cancel", "changed table", "short write", "cancel during copy"} {
		t.Run(action, func(t *testing.T) {
			d := newTestDisk(t, m.Layout)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			req := testRequest(path, m)
			switch action {
			case "short write":
				d.shortWrite = true
			case "cancel during copy":
				req.Progress = func(int64, int64) { cancel() }
			}
			stage := func(string) error {
				switch action {
				case "stage failure":
					return errors.New("failed to stage")
				case "cancel":
					cancel()
				case "changed table":
					_, err := d.WriteAt([]byte{1}, 512)
					return err
				default:
					t.Fatal("stage called on a failed write")
				}
				return nil
			}
			if err := restore(ctx, req, stage, d.open); err == nil {
				t.Fatal("unexpected success")
			}
			f, err := os.Open(d.Name())
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			if err := checkTable(f, m.Layout, true); err == nil || d.rereads > 1 {
				t.Fatal("ESP published")
			}
			if action == "stage failure" || action == "cancel" {
				if err := checkTable(f, m.Layout, false); err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}

func TestMutationAfterVerification(t *testing.T) {
	path, m := testArchive(t, 42)
	alt, _ := testArchive(t, 43)
	d := newTestDisk(t, m.Layout)
	req := testRequest(path, m)
	changed := false
	// Mutate a future root record only *after* the first ESP record has
	// been written. This bypasses the cheap pre-write stat checks and
	// exercises the independent record pins.
	req.Progress = func(int64, int64) {
		if changed {
			return
		}
		changed = true
		b, err := os.ReadFile(alt)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	err := restore(context.Background(), req, func(string) error { t.Fatal("stage called"); return nil }, d.open)
	if err == nil || !strings.Contains(err.Error(), "changed between verification") {
		t.Fatalf("expected pin failure, got %v", err)
	}
	f, err := os.Open(d.Name())
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var data [4096]byte
	if _, err := f.ReadAt(data[:], m.Root.Offset); err != nil || !zero(data[:]) {
		t.Fatal("changed frame was written")
	}
}

func TestClaimCannotUseReplacedImage(t *testing.T) {
	path, m := testArchive(t, 42)
	req := testRequest(path, m)
	req.Authorize = func(Manifest) error {
		if err := os.Rename(path, path+".old"); err != nil {
			// Windows may prevent renaming a file opened by another handle.
			return os.Truncate(path, m.Bytes-1)
		}
		return os.WriteFile(path, []byte("changed"), 0600)
	}
	err := restore(context.Background(), req, func(string) error { return nil }, func(RestoreRequest, Layout) (target, error) {
		t.Fatal("target opened after the staged path was replaced")
		return nil, nil
	})
	if err == nil || !strings.Contains(err.Error(), "during controller authorization") {
		t.Fatal(err)
	}
}

func TestValidateDisk(t *testing.T) {
	d := Disk{Name: "/dev/vda", Serial: "QEMU-01", Size: 1 << 30, Sector: 4096}
	for _, name := range []string{"/dev/nvme0n1", "/dev/sda", "/dev/vda", "/dev/xvdb"} {
		d.Name = name
		if err := ValidateDisk(d); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"/dev/nvme0n1p2", "/dev/loop0", "/dev/dm-0", "/dev/md0", "/dev/mapper/root", "/dev/sda1", "/dev/sda/", "sda"} {
		d.Name = name
		if err := ValidateDisk(d); err == nil {
			t.Fatal(name)
		}
	}
	d.Name = "/dev/sda"
	for _, s := range []string{"", "0", "none", "unknown", "blank ", "control\n", strings.Repeat("x", 201)} {
		d.Serial = s
		if err := ValidateDisk(d); err == nil {
			t.Fatalf("serial %q", s)
		}
	}
	d.Serial, d.Sector = "QEMU-01", 8192
	if ValidateDisk(d) == nil {
		t.Fatal("unsupported sector")
	}
}

func TestCaptureGuard(t *testing.T) {
	req := CaptureRequest{Device: "/dev/sda", Serial: "W-1", Size: 1 << 30, Out: filepath.Join(t.TempDir(), "capture.hcbimg")}
	if _, err := Capture(context.Background(), req); err == nil {
		t.Fatal("capture without explicit confirmation")
	}
	req.Confirm = ConfirmCapture(req.Serial)
	if err := os.WriteFile(req.Out, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Capture(context.Background(), req); err == nil {
		t.Fatal("overwrite allowed")
	}
	if data, err := os.ReadFile(req.Out); err != nil || string(data) != "keep" {
		t.Fatal("changed output")
	}
}

func TestGPT(t *testing.T) {
	for _, sector := range []int{512, 4096} {
		l := testLayout()
		l.Size = 3 << 40
		l.Sector = sector
		for _, boot := range []bool{false, true} {
			t.Run(fmt.Sprintf("%d/%v", sector, boot), func(t *testing.T) {
				head, tail := l.table(boot)
				last := l.Size/int64(sector) - 1
				if head[450] != 0xee || le.Uint16(head[510:]) != 0xaa55 || le.Uint32(head[458:]) != uint32(min(last, 1<<32-1)) {
					t.Fatal("bad protective MBR")
				}
				entry := head[2*sector:]
				if !bytes.Equal(entry, tail[:len(tail)-sector]) || zero(entry[:128]) == boot || zero(entry[128:256]) {
					t.Fatal("invalid partition entries")
				}
				for _, h := range [][]byte{head[sector : 2*sector], tail[len(tail)-sector:]} {
					stored := le.Uint32(h[16:])
					clear(h[16:20])
					if string(h[:8]) != "EFI PART" || crc32.ChecksumIEEE(h[:92]) != stored || crc32.ChecksumIEEE(entry) != le.Uint32(h[88:]) {
						t.Fatal("invalid GPT checksum")
					}
				}
				if le.Uint64(entry[160:]) != uint64(l.Root.Offset/int64(sector)) || le.Uint64(entry[168:]) != uint64((l.Root.Offset+l.Root.Size)/int64(sector)-1) {
					t.Fatal("wrong root LBAs")
				}
			})
		}
	}
}

func TestShortWrite(t *testing.T) {
	if !errors.Is(writeAt(&testDisk{shortWrite: true}, 0, []byte("abc")), io.ErrShortWrite) {
		t.Fatal("short write not detected")
	}
}
