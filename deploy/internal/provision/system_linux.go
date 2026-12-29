package provision

import (
	"bufio"
	"errors"
	"io"
	"os"
	"slices"
	"strings"
	"syscall"
)

func trusted(info os.FileInfo) bool {
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && st.Uid == 0 && info.Mode().Perm()&0022 == 0
}

// In particular, don't recurse through bind mounts into the running installer.
func checkMounts(root string, requireMount bool) error {
	f, err := os.Open("/proc/self/mountinfo")
	if err != nil {
		return err
	}
	defer f.Close()
	return checkMountTable(f, root, requireMount)
}

func checkMountTable(f io.Reader, root string, requireMount bool) error {
	escape := strings.NewReplacer("\\040", " ", "\\011", "\t", "\\012", "\n", "\\134", "\\")
	s := bufio.NewScanner(f)
	mounted := false
	var installer, media string
	for s.Scan() {
		fields := strings.Fields(s.Text())
		if len(fields) < 6 {
			return errors.New("unrecognized mount information")
		}
		m := escape.Replace(fields[4])
		if m == root {
			mounted = true
		}
		// Subiquity can leave the installation ISO bind-mounted during
		// late-commands. Match the read-only filesystem root by device
		// number, independently of mount order. Never allow a writable
		// path, a child mount or a mount present during sealing.
		if !requireMount && (m == "/cdrom" || m == root+"/cdrom") {
			sep := slices.Index(fields, "-")
			if fields[3] == "/" && sep >= 6 && sep+3 < len(fields) &&
				fields[sep+1] == "iso9660" && slices.Contains(strings.Split(fields[5], ","), "ro") {
				if m == "/cdrom" {
					installer = fields[2]
				} else if media == "" {
					media = fields[2]
					continue
				}
			}
		}
		if strings.HasPrefix(m, root+"/") {
			// Casper temporarily mounts the EFI partition and installer
			// pseudo-filesystems. No provisioning code touches these.
			top, _, _ := strings.Cut(strings.TrimPrefix(m, root+"/"), "/")
			switch top {
			case "boot", "dev", "proc", "sys", "run", "tmp":
				if !requireMount {
					continue
				}
			}
			return errors.New("unexpected nested mount below the offline root")
		}
	}
	if err := s.Err(); err != nil {
		return err
	}
	if media != "" && installer != media {
		return errors.New("target installation media does not match the live ISO")
	}
	if requireMount && !mounted {
		return errors.New("seal requires an explicitly mounted, inactive Ubuntu root")
	}
	return nil
}

func freeBytes(root string) (uint64, error) {
	var s syscall.Statfs_t
	err := syscall.Statfs(root, &s)
	return s.Bavail * uint64(s.Bsize), err
}
