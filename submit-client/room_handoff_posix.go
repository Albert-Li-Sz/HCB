//go:build !windows

package main

import "strings"

func localRoomHandoffPath(path string) bool {
	return strings.HasPrefix(path, "/") && !strings.HasPrefix(path, "//")
}
