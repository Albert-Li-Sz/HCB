package labremote

import (
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
)

func renameWithoutReplace(root *os.Root, from, to string) error {
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	buf := make([]uint16, 32768)
	n, err := windows.GetFinalPathNameByHandle(windows.Handle(dir.Fd()), &buf[0], uint32(len(buf)), 0)
	if err != nil {
		return err
	}
	if int(n) >= len(buf) {
		return windows.ERROR_FILENAME_EXCED_RANGE
	}
	base := windows.UTF16ToString(buf[:n])
	src, err := windows.UTF16PtrFromString(filepath.Join(base, from))
	if err != nil {
		return err
	}
	dst, err := windows.UTF16PtrFromString(filepath.Join(base, to))
	if err != nil {
		return err
	}
	return windows.MoveFile(src, dst)
}
