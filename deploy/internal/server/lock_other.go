//go:build !linux && !darwin && !freebsd

package server

import (
	"errors"
	"os"
)

func lockDir(string) (*os.File, error) {
	return nil, errors.New("请在 Linux 主机运行部署服务")
}
