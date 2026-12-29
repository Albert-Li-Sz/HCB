//go:build !linux

package clone

import (
	"context"
	"errors"
)

var errLinux = errors.New("disk inventory, capture and approved restore require a Linux boot environment")

func disks() ([]Disk, error)                                    { return nil, errLinux }
func openTarget(RestoreRequest, Layout) (target, error)         { return nil, errLinux }
func capture(context.Context, CaptureRequest) (Manifest, error) { return Manifest{}, errLinux }
