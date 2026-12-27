//go:build !windows && !linux

package main

import "errors"

func checkPlatformKiosk(string, bool) error {
	return errors.New("内置强制候赛只适用于 Windows 与 Ubuntu 的机房账户")
}
func platformKiosk() (roomKiosk, error) { return nil, checkPlatformKiosk("", true) }
