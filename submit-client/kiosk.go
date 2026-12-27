package main

import (
	"context"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// This is a locally selected school session, never a command from the server.
// It gates access to the contest desktop once, before the competitor starts.
// After opening, losing a heartbeat or editing the fixture must not lock the
// competitor's normal desktop or close their IDE.
type roomKiosk interface {
	mode() string
	start(context.Context, roomBrowserSpec) (roomWindow, error)
	unlock(context.Context, roomWindow) error
	done() <-chan struct{}
	close()
}

func checkKiosk(base, browser string, active bool) error {
	if _, ok := os.LookupEnv(roomHandoffEnv); ok {
		return errors.New("内置强制候赛和校方交接不能同时启用，请核对启动配置")
	}
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
		return errors.New("强制候赛需要可验证的 HTTPS 比赛站点")
	}
	if !filepath.IsAbs(browser) {
		return errors.New("请先安装机房浏览器")
	}
	return checkPlatformKiosk(browser, active)
}

// Reuse the ordinary launcher's isolated profile and local-origin validation.
// Only a loopback bootstrap URL may be opened in the waiting desktop.
func kioskArgs(spec roomBrowserSpec, edge bool) ([]string, error) {
	if !spec.App {
		return nil, errors.New("强制候赛只能启动本机候赛页")
	}
	args, err := roomBrowserArgs(spec)
	if err != nil {
		return nil, err
	}
	opts := make([]string, 0, len(args)+2)
	for _, arg := range args {
		if arg != "--start-fullscreen" && !strings.HasPrefix(arg, "--app=") {
			opts = append(opts, arg)
		}
	}
	if edge {
		return append(opts, "--kiosk", spec.URL, "--edge-kiosk-type=fullscreen"), nil
	}
	return append(opts, "--ozone-platform=wayland", "--kiosk", spec.URL), nil
}
