package bootnet

import (
	"bytes"
	"crypto/sha256"
	"debug/pe"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

type asset struct {
	name string
	data []byte
}

// Bundle holds the exact bytes inspected during Prepare. No source files are
// reopened when the directory is written, including a package's /boot symlinks.
type Bundle struct {
	files    []asset
	manifest string
}

// Compute each digest exactly once, for pin validation and both copies of the
// manifest (SHA256SUMS and the terminal report).
func (b *Bundle) add(name string, data []byte) string {
	digest := fmt.Sprintf("%x", sha256.Sum256(data))
	b.files = append(b.files, asset{name, data})
	b.manifest += digest + "  " + name + "\n"
	return digest
}

// Prepare validates the network plan and reads the operator-supplied loaders.
// Format checks catch mistakes such as a wrong CPU type. Only pins obtained
// from a trusted source can establish that the loader is the one intended.
func Prepare(c Config) (*Bundle, error) {
	l, err := c.validate()
	if err != nil {
		return nil, err
	}
	script := "#!ipxe\nisset ${netX/ip} || dhcp || exit\nchain --replace " + l.bootURL + " || exit\n"
	b := &Bundle{}
	b.add("dnsmasq.conf", []byte(c.render(l)))
	b.add("tftp/autoexec.ipxe", []byte(script))
	for _, f := range []struct {
		flag, path, pin, name string
	}{
		{"--bios", c.BIOS, c.BIOSHash, "tftp/undionly.kpxe"},
		{"--uefi", c.UEFI, c.UEFIHash, "tftp/ipxe.efi"},
	} {
		if f.path == "" {
			continue
		}
		data, err := readLoader(f.path)
		if err != nil {
			return nil, fmt.Errorf("%s %w", f.flag, err)
		}
		if digest := b.add(f.name, data); f.pin != "" && !strings.EqualFold(f.pin, digest) {
			return nil, fmt.Errorf("%s 的 SHA-256 与指定值不一致", f.flag)
		}
		if f.flag == "--bios" {
			// The compressed BIOS image doesn't necessarily contain the iPXE name.
			header := data[:min(len(data), 64<<10)]
			if !bytes.Contains(header, []byte("!PXE")) || !bytes.Contains(header, []byte("PXENV+")) || bytes.HasPrefix(data, []byte("MZ")) {
				return nil, errors.New("--bios 需要 BIOS PXE 启动文件，例如 undionly.kpxe")
			}
		} else if !efiAMD64(data) {
			return nil, errors.New("--uefi 需要 x86-64 iPXE EFI 应用，例如 ipxe.efi 或 snponly.efi")
		}
	}
	b.files = append(b.files, asset{"SHA256SUMS", []byte(b.manifest)})
	return b, nil
}

func readLoader(path string) ([]byte, error) {
	const limit = 16 << 20
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() < 4096 || info.Size() > limit {
		return nil, errors.New("启动文件必须是 4 KiB 到 16 MiB 的普通文件")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, errors.New("打开时启动文件已被替换")
	}
	data := make([]byte, info.Size())
	if _, err := io.ReadFull(f, data); err != nil {
		return nil, err
	}
	after, err := f.Stat()
	if err != nil || info.Size() != after.Size() || !info.ModTime().Equal(after.ModTime()) {
		return nil, errors.New("读取时启动文件发生变化")
	}
	return data, nil
}

func efiAMD64(data []byte) bool {
	if !bytes.HasPrefix(data, []byte("MZ")) || !bytes.Contains(data, []byte("iPXE")) {
		return false
	}
	f, err := pe.NewFile(bytes.NewReader(data))
	if err != nil || f.Machine != pe.IMAGE_FILE_MACHINE_AMD64 || len(f.Sections) == 0 {
		return false
	}
	h, ok := f.OptionalHeader.(*pe.OptionalHeader64)
	if !ok || h.Subsystem != pe.IMAGE_SUBSYSTEM_EFI_APPLICATION {
		return false
	}
	for _, s := range f.Sections {
		if s.Size != 0 && uint64(s.Offset)+uint64(s.Size) > uint64(len(data)) {
			return false
		}
	}
	return true
}

// Checksums returns a sha256sum -c manifest relative to the directory root.
func (b *Bundle) Checksums() string {
	return b.manifest
}

// Write creates a new, initially private directory under an existing trusted
// parent. A live TFTP directory is never merged, overwritten or repurposed.
func (b *Bundle) Write(dir string) (err error) {
	if len(b.files) == 0 {
		return errors.New("启动文件包为空")
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		return fmt.Errorf("请在已有目录下指定一个未使用的 --out 路径，%w", err)
	}
	defer func() {
		if err != nil {
			_ = os.RemoveAll(dir)
		}
	}()
	root := filepath.Join(dir, "tftp")
	if err := os.Mkdir(root, 0700); err != nil {
		return err
	}
	for _, f := range b.files {
		dest := filepath.Join(dir, f.name)
		if err := os.WriteFile(dest, f.data, 0600); err != nil {
			return err
		}
		// dnsmasq drops privileges. The TFTP data must remain readable even
		// if the operator has a restrictive umask.
		if err := os.Chmod(dest, 0644); err != nil {
			return err
		}
	}
	if err := os.Chmod(root, 0755); err != nil {
		return err
	}
	return os.Chmod(dir, 0755)
}
