package pxe

import (
	"bytes"
	"context"
	"debug/buildinfo"
	"debug/elf"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"hcb/deploy/boot"
	"hcb/deploy/internal/model"
)

type PrepareOptions struct {
	ISO, Dir                          string
	Boot, Provision, Agent, Installer string
	// Optional public trust bundle scoped to the HTTPS deployment service.
	CA string
}

// Prepare extracts the original kernel + initrd and appends a Linux "newc"
// archive, preserving the microcode, drivers and Casper shipped by this ISO.
// Only the new directory is published. xorriso opens the source read-only.
func Prepare(ctx context.Context, o PrepareOptions) (Metadata, error) {
	var m Metadata
	m.RequiresTLS = o.CA != ""
	if o.ISO == "" || o.Dir == "" || o.Boot == "" || o.Provision == "" || o.Agent == "" || o.Installer == "" {
		return m, errors.New("prepare requires --iso --dir --boot --provision --agent and --installer")
	}
	iso, err := filepath.Abs(o.ISO)
	if err != nil {
		return m, err
	}
	dir, err := filepath.Abs(o.Dir)
	if err != nil {
		return m, err
	}
	if _, err := os.Lstat(dir); !os.IsNotExist(err) {
		return m, errors.New("choose a new output directory for the boot assets")
	}
	source, err := regularFile(iso)
	if err != nil {
		return m, err
	}
	defer source.Close()
	original, err := source.Stat()
	if err != nil {
		return m, err
	}

	work, err := os.MkdirTemp(filepath.Dir(dir), ".hcb-boot-")
	if err != nil {
		return m, err
	}
	defer os.RemoveAll(work)
	kernel := filepath.Join(work, "vmlinuz")
	initrd := filepath.Join(work, "initrd")
	catalog := filepath.Join(work, "install-sources.yaml")
	command := exec.CommandContext(ctx, "xorriso", "-abort_on", "WARNING", "-osirrox", "on", "-indev", "stdio:"+iso,
		"-lsdl", "/casper/minimal.squashfs", "/casper/minimal.standard.squashfs", "/casper/minimal.standard.live.squashfs", "/.disk/casper-uuid-generic", "--",
		"-extract", "/casper/vmlinuz", kernel, "-extract", "/casper/initrd", initrd,
		"-extract", "/casper/install-sources.yaml", catalog, "-end")
	if err := command.Run(); err != nil {
		return m, fmt.Errorf("extraction failed, check xorriso and the selected ICPC Ubuntu amd64 ISO: %w", err)
	}
	if err := checkCatalog(catalog); err != nil {
		return m, err
	}
	if err := os.Remove(catalog); err != nil {
		return m, err
	}
	if err := validateKernel(kernel); err != nil {
		return m, err
	}
	m.SHA256, m.Size, err = digest(iso)
	if err != nil {
		return m, err
	}
	current, err := os.Lstat(iso)
	if err != nil || !os.SameFile(original, current) || !current.ModTime().Equal(original.ModTime()) ||
		original.Size() != m.Size || current.Size() != m.Size {
		return Metadata{}, errors.New("source ISO changed during extraction")
	}
	if err := ctx.Err(); err != nil {
		return m, err
	}
	if err := overlay(initrd, m, o); err != nil {
		return m, err
	}
	m.KernelSHA256, _, err = digest(kernel)
	if err != nil {
		return m, err
	}
	m.InitrdSHA256, _, err = digest(initrd)
	if err != nil {
		return m, err
	}
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return m, err
	}
	if err := os.WriteFile(filepath.Join(work, "boot.json"), append(data, '\n'), 0600); err != nil {
		return m, err
	}
	if err := os.Rename(work, dir); err != nil {
		return m, err
	}
	return m, nil
}

func checkCatalog(path string) error {
	f, err := regularFile(path)
	if err != nil {
		return err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 1<<20))
	if err != nil {
		return err
	}
	for _, line := range strings.Split(string(b), "\n") {
		if strings.TrimSpace(line) == "id: icpc-ubuntu-desktop" {
			return nil
		}
	}
	return errors.New("ISO lacks the standard icpc-ubuntu-desktop source")
}

func validateKernel(path string) error {
	f, err := regularFile(path)
	if err != nil {
		return err
	}
	defer f.Close()
	// x86 boot protocol identifier at 0x202 and XLF_KERNEL_64 at 0x236.
	var header [0x238]byte
	if _, err := io.ReadFull(f, header[:]); err != nil || string(header[0x202:0x206]) != "HdrS" || header[0x236]&1 == 0 {
		return errors.New("expected an amd64 Ubuntu kernel")
	}
	return nil
}

func checkELF(f *os.File, command string) error {
	binary, err := elf.NewFile(f)
	if err != nil || binary.Machine != elf.EM_X86_64 || binary.Class != elf.ELFCLASS64 || binary.Type != elf.ET_EXEC {
		return fmt.Errorf("%s must be a static Linux amd64 executable", command)
	}
	for _, p := range binary.Progs {
		if p.Type == elf.PT_INTERP {
			return fmt.Errorf("rebuild %s with CGO_ENABLED=0", command)
		}
	}
	info, err := buildinfo.Read(f)
	if err != nil || info.Path != command {
		return fmt.Errorf("expected Go executable for %s", command)
	}
	for _, s := range info.Settings {
		if s.Key == "GOOS" && s.Value == "linux" {
			return nil
		}
	}
	return fmt.Errorf("expected Linux target for %s", command)
}

func overlay(initrd string, m Metadata, o PrepareOptions) error {
	info, err := os.Lstat(initrd)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() == 0 {
		return errors.New("invalid Ubuntu initrd")
	}
	if err := os.Chmod(initrd, 0600); err != nil {
		return err
	}
	f, err := os.OpenFile(initrd, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	if err := pad(f, info.Size()); err != nil {
		return err
	}
	archive := newc{w: f}
	for _, name := range []string{"opt", "opt/hcb-boot", "opt/hcb-boot/package"} {
		if err := archive.add(name, 0040755, 0, nil); err != nil {
			return err
		}
	}
	if err := archive.data("scripts/hcb", 0100755, boot.CasperHook); err != nil {
		return err
	}
	// Desktop Casper otherwise activates any swap partitions it discovers
	// before Subiquity gets to run the one-use disk authorization hook.
	if err := archive.data("scripts/casper-bottom/13swap", 0100755, []byte("#!/bin/sh\nexit 0\n")); err != nil {
		return err
	}
	source, err := json.Marshal(Metadata{SHA256: m.SHA256, Size: m.Size})
	if err != nil {
		return err
	}
	if err := archive.data("opt/hcb-boot/iso.json", 0100600, source); err != nil {
		return err
	}
	for _, file := range []struct{ path, name, command string }{
		{o.Boot, "hcb-boot", "hcb/deploy/cmd/hcb-boot"},
		{o.Provision, "hcb-provision", "hcb/deploy/cmd/hcb-provision"},
		{o.Agent, "package/hcb-agent", "hydro-contest-better/submit"},
		{o.Installer, "package/install-contest-agent.py", ""},
	} {
		if err := archive.file("opt/hcb-boot/"+file.name, file.path, file.command); err != nil {
			return err
		}
	}
	if o.CA != "" {
		cert, err := regularFile(o.CA)
		if err != nil {
			return err
		}
		defer cert.Close()
		ca, err := io.ReadAll(io.LimitReader(cert, (1<<20)+1))
		if err != nil {
			return err
		}
		if _, err := model.ParseDeployCA(ca); err != nil {
			return errors.New("--ca requires public CA certificates only (maximum 1 MiB)")
		}
		if err := archive.data("opt/hcb-boot/ca.pem", 0100644, ca); err != nil {
			return err
		}
	}
	if err := archive.add("TRAILER!!!", 0, 0, nil); err != nil {
		return err
	}
	return f.Sync()
}

// The initramfs format permits a sequence of separate, uncompressed or
// compressed archives. Entries in newc have 110-byte headers and 4-byte
// alignment. Use fixed timestamps and inode IDs for reproducible output.
type newc struct {
	w   io.Writer
	ino uint32
}

func pad(w io.Writer, n int64) error {
	_, err := w.Write([]byte{0, 0, 0}[:(-n)&3])
	return err
}

func (a *newc) add(name string, mode uint32, size int64, content io.Reader) error {
	a.ino++
	if size < 0 || size > 1<<30 {
		return errors.New("boot file too large")
	}
	if _, err := fmt.Fprintf(a.w, "070701%08x%08x%08x%08x%08x%08x%08x%08x%08x%08x%08x%08x%08x%s\x00",
		a.ino, mode, 0, 0, 1, 0, size, 0, 0, 0, 0, len(name)+1, 0, name); err != nil {
		return err
	}
	if err := pad(a.w, int64(110+len(name)+1)); err != nil {
		return err
	}
	if size > 0 {
		if _, err := io.CopyN(a.w, content, size); err != nil {
			return err
		}
		return pad(a.w, size)
	}
	return nil
}

func (a *newc) data(name string, mode uint32, b []byte) error {
	return a.add(name, mode, int64(len(b)), bytes.NewReader(b))
}

func (a *newc) file(name, path, command string) error {
	f, err := regularFile(path)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if command != "" {
		if err := checkELF(f, command); err != nil {
			return err
		}
	} else {
		b, err := io.ReadAll(io.LimitReader(io.NewSectionReader(f, 0, info.Size()), 1<<20))
		if err != nil || int64(len(b)) != info.Size() || !bytes.Contains(b, []byte("--target")) || !bytes.Contains(b, []byte("hcb-agent")) || !bytes.Contains(b, []byte("printfile")) {
			return errors.New("--installer must be the HCB Python 3 installer")
		}
	}
	return a.add(name, 0100755, info.Size(), f)
}
