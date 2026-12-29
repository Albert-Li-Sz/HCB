package clone

import (
	"bytes"
	"context"
	"crypto/sha256"
	"debug/pe"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func putFile(t *testing.T, base, name string, data []byte) {
	t.Helper()
	path := filepath.Join(base, name)
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
}

func testEFI(t *testing.T, name string) []byte {
	t.Helper()
	// The optional directory is extracted read-only from the local Ubuntu
	// ISO by the isolated test runner. No executable is ever launched.
	if dir := os.Getenv("HCB_EFI_FIXTURES"); dir != "" {
		if name == "shimx64.efi" {
			name = "bootx64.efi"
		}
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	mz := make([]byte, 64)
	copy(mz, "MZ")
	le.PutUint32(mz[60:], 64)
	b := bytes.NewBuffer(mz)
	b.WriteString("PE\x00\x00")
	opt := pe.OptionalHeader64{Magic: 0x20b, Subsystem: pe.IMAGE_SUBSYSTEM_EFI_APPLICATION, NumberOfRvaAndSizes: 16}
	h := pe.FileHeader{Machine: pe.IMAGE_FILE_MACHINE_AMD64, SizeOfOptionalHeader: uint16(binary.Size(opt))}
	if err := binary.Write(b, le, h); err != nil {
		t.Fatal(err)
	}
	if err := binary.Write(b, le, opt); err != nil {
		t.Fatal(err)
	}
	b.WriteString(name)
	return b.Bytes()
}

func bootTree(t *testing.T, l Layout) (root, esp string) {
	t.Helper()
	root, esp = t.TempDir(), t.TempDir()
	putFile(t, root, "etc/fstab", []byte(fmt.Sprintf("/dev/disk/by-uuid/%s / ext4 defaults 0 1\nUUID=%s /boot/efi vfat defaults 0 1\n", l.Root.UUID, l.ESP.UUID)))
	putFile(t, root, "boot/grub/grub.cfg", []byte("root=UUID="+l.Root.UUID))
	putFile(t, root, "boot/vmlinuz-local", []byte("kernel"))
	putFile(t, root, "boot/initrd.img-local", []byte("ramfs"))
	putFile(t, root, "var/lib/hcb-deploy/sealed", []byte("HCB sealed image v1\n"))
	if err := os.Mkdir(filepath.Join(root, "lost+found"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("vmlinuz-local", filepath.Join(root, "boot/vmlinuz")); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"shimx64.efi", "grubx64.efi", "mmx64.efi"} {
		putFile(t, esp, "EFI/ubuntu/"+name, testEFI(t, name))
	}
	putFile(t, esp, "EFI/ubuntu/private.key", []byte("excluded"))
	putFile(t, esp, "EFI/ubuntu/grub.cfg", []byte("excluded"))
	return root, esp
}

func digestRegion(t *testing.T, f *os.File, off, n int64) string {
	t.Helper()
	h := sha256.New()
	if got, err := io.Copy(h, io.NewSectionReader(f, off, n)); err != nil || got != n {
		t.Fatalf("hashed %d/%d bytes: %v", got, n, err)
	}
	return fmt.Sprintf("%x", h.Sum(nil))
}

func TestOfflineBootRequirements(t *testing.T) {
	l := testLayout()
	root, esp := bootTree(t, l)
	if err := checkBoot(root, l); err != nil {
		t.Fatal(err)
	}
	if err := checkLoader(filepath.Join(esp, "EFI/ubuntu/shimx64.efi")); err != nil {
		t.Fatal(err)
	}
	if err := checkLoader(filepath.Join(esp, "EFI/ubuntu/private.key")); err == nil {
		t.Fatal("accepted plain text as shim")
	}
	putFile(t, root, "swap.img", []byte("not reusable"))
	if err := checkBoot(root, l); err == nil {
		t.Fatal("accepted a swap file")
	}
	if err := os.Remove(filepath.Join(root, "swap.img")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(root, "boot/initrd.img-local")); err != nil {
		t.Fatal(err)
	}
	if err := checkBoot(root, l); err == nil {
		t.Fatal("missing initramfs accepted")
	}
	for _, raw := range []string{"# empty", "/dev/vda2 / ext4 defaults 0 1", "UUID=OTHER /boot/efi vfat defaults 0 1", "/swapfile none swap sw 0 0"} {
		if err := checkFstab(raw, l); err == nil {
			t.Fatal("bad fstab accepted")
		}
	}
}

func TestFilesystemWriterUsesOriginalDescriptor(t *testing.T) {
	if _, err := os.Stat("/usr/sbin/mke2fs"); err != nil {
		t.Skip("optional capture tool missing")
	}
	path := filepath.Join(t.TempDir(), "root.ext4")
	f, err := makeSparse(path, 64<<20)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := os.Rename(path, path+".moved"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("preserve this replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := runTool(context.Background(), f, "/usr/sbin/mke2fs", "-q", "-t", "ext4", "-b", "4096", scratchFD); err != nil {
		t.Fatal(err)
	}
	var magic [2]byte
	if _, err := f.ReadAt(magic[:], 1024+56); err != nil || le.Uint16(magic[:]) != 0xef53 {
		t.Fatal("original file was not formatted")
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != "preserve this replacement" {
		t.Fatal("followed a replaced path")
	}
}

// All inputs and outputs, including the target disk, are private regular
// files. No loop device, privileged mount or host block device is used.
func TestLinuxGoldenImage(t *testing.T) {
	for _, tool := range []string{"/usr/sbin/mke2fs", "/usr/sbin/e2fsck", "/usr/sbin/mkfs.fat", "/usr/sbin/fsck.fat", "/usr/bin/mmd", "/usr/bin/mcopy", "/usr/bin/mdir", "/usr/sbin/debugfs"} {
		if _, err := os.Stat(tool); err != nil {
			t.Skipf("optional capture tool missing: %s", tool)
		}
	}
	l := testLayout()
	t.Run("512-byte", func(t *testing.T) { checkGoldenImage(t, l) })
	l.Sector = 4096
	// A FAT32 volume must have enough clusters even on a native 4K disk.
	l.ESP.Size = 512 << 20
	l.Root.Offset = l.ESP.Offset + l.ESP.Size
	t.Run("4096-byte", func(t *testing.T) { checkGoldenImage(t, l) })
}

func checkGoldenImage(t *testing.T, l Layout) {
	ctx := context.Background()
	root, esp := bootTree(t, l)
	tmp := t.TempDir()
	kernel := filepath.Join(root, "boot/vmlinuz-local")
	if err := os.Link(kernel, filepath.Join(root, "boot/vmlinuz-hardlink")); err != nil {
		t.Fatal(err)
	}
	hasAttr := syscall.Setxattr(kernel, "user.hcb", []byte("test"), 0) == nil
	if err := buildRoot(ctx, tmp, root, l); err != nil {
		t.Fatal(err)
	}
	if err := buildESP(ctx, tmp, esp, l); err != nil {
		t.Fatal(err)
	}
	ext4, fat := filepath.Join(tmp, "root.ext4"), filepath.Join(tmp, "efi.fat")
	seal, err := run(ctx, "/usr/sbin/debugfs", "-R", "cat /var/lib/hcb-deploy/sealed", ext4)
	if err != nil || seal != "HCB sealed image v1\n" {
		t.Fatalf("seal: %q %v", seal, err)
	}
	inode, err := run(ctx, "/usr/sbin/debugfs", "-R", "stat /boot/vmlinuz-local", ext4)
	if err != nil || !strings.Contains(inode, "Links: 2") || hasAttr && !strings.Contains(inode, "user.hcb") {
		t.Fatalf("lost hardlinks or extended attributes: %q %v", inode, err)
	}
	for _, path := range []string{"::/EFI/ubuntu/grub.cfg", "::/EFI/BOOT/grub.cfg"} {
		got, err := run(ctx, "/usr/bin/mcopy", "-i", fat, path, "-")
		if err != nil || !strings.Contains(got, l.Root.UUID) || strings.Contains(got, "excluded") {
			t.Fatalf("EFI stub: %q %v", got, err)
		}
	}
	files, err := run(ctx, "/usr/bin/mdir", "-b", "-s", "-i", fat, "::/EFI")
	if err != nil || strings.Contains(strings.ToLower(files), "private.key") || !strings.Contains(strings.ToUpper(files), "BOOTX64.EFI") {
		t.Fatalf("EFI file list: %s %v", files, err)
	}
	path := filepath.Join(t.TempDir(), "venue.hcbimg")
	m, err := publish(ctx, tmp, path, l, nil)
	if err != nil {
		t.Fatal(err)
	}
	if m.Bytes > 32<<20 {
		t.Fatalf("unexpected archive length %d", m.Bytes)
	}
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(tmp, "archive")); err != nil {
		t.Fatal(err)
	}
	if _, err := publish(ctx, tmp, path, l, nil); err == nil {
		t.Fatal("second publication overwrote prior archive")
	}
	if after, err := os.Stat(path); err != nil || !os.SameFile(before, after) {
		t.Fatal("replaced published file")
	}
	disk := newTestDisk(t, l)
	if err := restore(ctx, testRequest(path, m), func(string) error { return nil }, disk.open); err != nil {
		t.Fatal(err)
	}
	restored, err := os.Open(disk.Name())
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	for p, src := range map[Partition]string{l.Root: ext4, l.ESP: fat} {
		f, err := os.Open(src)
		if err != nil {
			t.Fatal(err)
		}
		before := digestRegion(t, f, 0, p.Size)
		f.Close()
		if before != digestRegion(t, restored, p.Offset, p.Size) {
			t.Fatal("restored partition differs from source")
		}
	}
	// sfdisk on Ubuntu 24.04 assumes 512-byte sectors for regular files.
	if _, err := os.Stat("/usr/sbin/sfdisk"); err == nil && l.Sector == 512 {
		table, err := run(ctx, "/usr/sbin/sfdisk", "--json", disk.Name())
		if err != nil {
			t.Fatal(err)
		}
		for _, id := range []string{l.ID, l.Root.ID, l.ESP.ID, rootType, efiType} {
			if !strings.Contains(strings.ToLower(table), id) {
				t.Fatalf("missing GPT GUID %s", id)
			}
		}
	}
	t.Logf("verified GPT, ext4, EFI and full partition SHA-256 on %d-byte files, %d-byte archive", l.Size, m.Bytes)
}

func BenchmarkCapture(b *testing.B) {
	l, files := fixture(b, 2)
	var reference Manifest
	for _, mode := range []string{"scan", "sparse"} {
		in := make(map[Partition]source)
		for p, src := range files {
			if mode == "sparse" {
				in[p] = sparseSource(src.ReaderAt.(*os.File), p.Size)
			} else {
				in[p] = source{ReaderAt: src.ReaderAt}
			}
		}
		b.Run(mode, func(b *testing.B) {
			b.ReportAllocs()
			b.SetBytes(l.ESP.Size + l.Root.Size)
			for i := 0; i < b.N; i++ {
				m, err := writeArchive(context.Background(), io.Discard, l, in, nil)
				if err != nil {
					b.Fatal(err)
				}
				if mode == "scan" {
					reference = m
				} else if reference.SHA256 != "" && m != reference {
					b.Fatal("different digest")
				}
			}
		})
	}
}
