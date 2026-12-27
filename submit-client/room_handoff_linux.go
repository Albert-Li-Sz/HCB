package main

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
)

func trustedRoomHandoffFile(path string, file os.FileInfo) bool {
	if !schoolOwnedFile(file) || file.Mode().Perm()&0111 == 0 || file.Mode()&(os.ModeSetuid|os.ModeSetgid) != 0 {
		return false
	}
	if _, err := syscall.Getxattr(path, "security.capability", nil); !errors.Is(err, syscall.ENODATA) && !errors.Is(err, syscall.ENOTSUP) {
		return false
	}
	for dir := filepath.Dir(path); ; dir = filepath.Dir(dir) {
		info, err := os.Stat(dir)
		if err != nil || !info.IsDir() || !schoolOwnedFile(info) {
			return false
		}
		if dir == filepath.Dir(dir) {
			return true
		}
	}
}

func schoolOwnedFile(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == 0 && info.Mode().Perm()&0022 == 0
}
