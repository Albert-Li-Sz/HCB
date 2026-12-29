//go:build !linux

package provision

import (
	"errors"
	"os"
)

func trusted(info os.FileInfo) bool { return info.Mode().Perm()&0022 == 0 }
func checkMounts(_ string, requireMount bool) error {
	if requireMount {
		return errors.New("only supported on Linux")
	}
	return nil
}
func freeBytes(string) (uint64, error) { return 0, errors.New("only supported on Linux") }
