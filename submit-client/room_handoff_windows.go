package main

import (
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

var roomGetDriveType = syscall.NewLazyDLL("kernel32.dll").NewProc("GetDriveTypeW")

func localRoomHandoffPath(path string) bool {
	volume := filepath.VolumeName(path)
	if len(volume) != 2 || volume[1] != ':' || strings.Contains(path[2:], ":") ||
		!strings.EqualFold(filepath.Ext(path), ".exe") {
		return false
	}
	root, err := syscall.UTF16PtrFromString(volume + `\`)
	if err != nil {
		return false
	}
	const driveFixed = 3
	drive, _, _ := roomGetDriveType.Call(uintptr(unsafe.Pointer(root)))
	return drive == driveFixed
}
