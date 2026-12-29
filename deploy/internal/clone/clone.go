// Package clone handles HCB Deploy's sealed UEFI workstation images.
//
// To avoid redistributing deleted files, capture rebuilds two fresh file
// systems from offline, read-only mounts. Only the transfer format is shared
// with the server. The boot client never runs programs from a source image.
package clone

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"hcb/deploy/internal/model"
)

const (
	maxDisk  = 4 << 40
	maxImage = 256 << 30
	// An entry always begins at a 2 MiB boundary relative to its partition.
	// This bounds the number and size of entries, even for corrupted input.
	frameSize = 2 << 20
)

type Disk = model.Disk

// Partition offsets and sizes are bytes. ID is the GPT partition GUID. UUID
// is the filesystem ID referenced by the sealed system's fstab and GRUB.
type Partition struct {
	Number int    `json:"number"`
	Offset int64  `json:"offset"`
	Size   int64  `json:"size"`
	ID     string `json:"id"`
	UUID   string `json:"uuid"`
}

// Layout is the only metadata supplied by the producer. It cannot contain a
// block device path, arbitrary mount options, a command, or any user data.
type Layout struct {
	Size   int64     `json:"size"`
	Sector int       `json:"sector"`
	ID     string    `json:"id"`
	ESP    Partition `json:"esp"`
	Root   Partition `json:"root"`
}

type Manifest struct {
	Layout
	Bytes  int64  `json:"bytes"`  // actual .hcbimg length, not the target capacity
	SHA256 string `json:"sha256"` // digest of the complete .hcbimg file
}

type CaptureRequest struct {
	Device, Serial string
	Size           int64
	Root, ESP      string
	Out, Confirm   string
	Progress       func(done, total int64)
}

type RestoreRequest struct {
	Image, SHA256  string
	Device, Serial string
	Size           int64
	Confirm        string
	// Authorize checks the verified manifest against the deployment plan
	// and obtains the one-time controller claim immediately before opening
	// the disk. It must return an error if the claim cannot be obtained.
	Authorize func(Manifest) error
	Progress  func(done, total int64)
}

func ConfirmCapture(serial string) string { return "CAPTURE " + serial }
func ConfirmRestore(serial string) string { return "RESTORE " + serial }

var (
	diskName = regexp.MustCompile(`^/dev/((sd|x?vd)[a-z]+|nvme[0-9]+n[0-9]+)$`)
	guid     = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	fatID    = regexp.MustCompile(`^[0-9A-F]{4}-[0-9A-F]{4}$`)
)

func checkDisk(name, serial string, size int64) error {
	if !diskName.MatchString(name) || size < 1<<30 || size > maxDisk || size%512 != 0 {
		return errors.New("expected a named whole disk and its exact capacity in bytes")
	}
	if len(serial) == 0 || len(serial) > 200 || strings.TrimSpace(serial) != serial || strings.ContainsAny(serial, "*?[]") ||
		strings.Trim(serial, "0- ") == "" || strings.EqualFold(serial, "unknown") || strings.EqualFold(serial, "none") {
		return errors.New("missing or ambiguous disk serial number")
	}
	for _, r := range serial {
		if r < 32 || r > 126 {
			return errors.New("invalid disk serial number")
		}
	}
	return nil
}

// ValidateDisk checks submitted inventory fields before authorization. The
// boot client independently verifies the live kernel inventory before use.
func ValidateDisk(d Disk) error {
	if err := checkDisk(d.Name, d.Serial, d.Size); err != nil {
		return err
	}
	if d.Sector != 0 && ((d.Sector != 512 && d.Sector != 4096) || d.Size%int64(d.Sector) != 0) {
		return errors.New("unsupported logical sector size")
	}
	return nil
}

func checkDigest(sum string) error {
	if len(sum) != 64 || strings.ToLower(sum) != sum {
		return errors.New("expected a lowercase SHA-256 digest")
	}
	_, err := hex.DecodeString(sum)
	return err
}

// Disks lists eligible, non-removable, inactive targets in the local PXE
// environment. An eligible disk is not an authorization to erase that disk.
func Disks() ([]Disk, error) { return disks() }

// Capture never writes to a physical device. It accepts a dedicated machine
// prepared by hcb-provision seal, with its two partitions separately mounted
// read-only. All scratch writes occur in the archive's destination directory.
func Capture(ctx context.Context, req CaptureRequest) (Manifest, error) {
	if err := checkDisk(req.Device, req.Serial, req.Size); err != nil {
		return Manifest{}, err
	}
	if req.Confirm != ConfirmCapture(req.Serial) {
		return Manifest{}, errors.New("capture not confirmed for this serial number")
	}
	if filepath.Ext(req.Out) != ".hcbimg" {
		return Manifest{}, errors.New("use a new .hcbimg output file")
	}
	if _, err := os.Lstat(req.Out); !os.IsNotExist(err) {
		return Manifest{}, errors.New("output must be a new file")
	}
	return capture(ctx, req)
}

// Inspect always decodes and checks the entire archive. Only trusted local
// registration may omit expectedSHA256; the boot client must pin the digest.
func Inspect(ctx context.Context, path, expectedSHA256 string) (Manifest, error) {
	f, err := openImage(path)
	if err != nil {
		return Manifest{}, err
	}
	defer f.Close()
	return readArchive(ctx, f, expectedSHA256, nil)
}

func openImage(path string) (*os.File, error) {
	before, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !before.Mode().IsRegular() || before.Size() < 1 || before.Size() > maxImage {
		return nil, fmt.Errorf("expected a nonempty regular archive up to %d bytes", maxImage)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	after, err := f.Stat()
	if err != nil || !os.SameFile(before, after) || after.Size() != before.Size() {
		f.Close()
		return nil, errors.New("archive changed while opening")
	}
	return f, nil
}
