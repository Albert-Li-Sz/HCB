//go:build linux || darwin || freebsd

package server

import (
	"fmt"
	"os"
	"syscall"
)

func lockDir(dir string) (*os.File, error) {
	f, err := os.Open(dir)
	if err != nil {
		return nil, err
	}
	if err = syscall.Flock(int(f.Fd()), syscall.LOCK_NB|syscall.LOCK_EX); err != nil {
		f.Close()
		return nil, fmt.Errorf("无法独占部署目录，请检查是否已有服务运行: %w", err)
	}
	return f, nil
}
