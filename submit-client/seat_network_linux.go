package main

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

const seatNetworkMarker = "/etc/hcb/seat-network.json"
const seatNetworkSocket = "/run/hcb-seatnetwork/control.sock"
const provisionState = "/etc/hcb/provision.state"

func rootProvisionFile(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == 0 && info.Mode().Perm()&0022 == 0
}

func trustedProvisionFile(path string, file os.FileInfo) bool {
	dir, err := os.Lstat(filepath.Dir(path))
	return err == nil && dir.IsDir() && rootProvisionFile(dir) &&
		file.Mode().IsRegular() && rootProvisionFile(file) && file.Mode().Perm() == 0644
}

// Starting the executable directly must respect the same first-boot boundary
// as XDG autostart. The temporary DHCP address must never be registered.
func checkDeploymentReady() error {
	return checkProvisionState(provisionState)
}

func checkProvisionState(path string) error {
	file, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return nil // Standalone installation.
	}
	invalid := errors.New("无法核对装机状态，请技术组检查本机部署配置")
	if err != nil || !trustedProvisionFile(path, file) {
		return invalid
	}
	raw, err := readRoomFile(path, file)
	if err != nil {
		return invalid
	}
	switch string(raw) {
	case "ready\n":
		return nil
	case "pending\n":
		return errors.New("装机尚未完成，请等待本机网络配置通过检查后重试")
	default:
		return invalid
	}
}

func platformSeatNetwork(remote roomRemote) (*roomSeatNetwork, error) {
	return loadSeatNetworkMarker(seatNetworkMarker, remote)
}

func loadSeatNetworkMarker(path string, remote roomRemote) (*roomSeatNetwork, error) {
	file, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	invalid := errors.New("座位网络配置无效，请技术组核对本机考点和安装文件")
	if err != nil || !trustedProvisionFile(path, file) {
		return nil, invalid
	}
	var cfg struct {
		Server     string `json:"server"`
		Tid        string `json:"tid"`
		SiteID     string `json:"siteId"`
		TrustedLAN bool   `json:"trustedLAN,omitempty"`
	}
	if readRoomConfig(path, file, &cfg) != nil || cfg.Server != remote.api.base ||
		cfg.Tid != remote.tid || cfg.SiteID != remote.siteID || !roomSitePattern.MatchString(cfg.SiteID) ||
		!deployHostAllowed(cfg.Server, cfg.TrustedLAN && remote.api.trustedLAN) {
		return nil, invalid
	}
	return &roomSeatNetwork{apply: requestSeatNetwork}, nil
}

func rootSeatNetworkPeer(conn *net.UnixConn) bool {
	raw, err := conn.SyscallConn()
	if err != nil {
		return false
	}
	root := false
	err = raw.Control(func(fd uintptr) {
		peer, err := syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
		root = err == nil && peer.Uid == 0
	})
	return err == nil && root
}

func requestSeatNetwork(ctx context.Context, request seatNetworkRequest) string {
	return sendSeatNetwork(ctx, seatNetworkSocket, request)
}

func sendSeatNetwork(ctx context.Context, socket string, request seatNetworkRequest) string {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	conn, err := (&net.Dialer{}).DialContext(ctx, "unix", socket)
	if err != nil {
		return "failed"
	}
	defer conn.Close()
	unix, ok := conn.(*net.UnixConn)
	if !ok || !rootSeatNetworkPeer(unix) {
		return "denied"
	}
	deadline, _ := ctx.Deadline()
	if conn.SetDeadline(deadline) != nil {
		return "failed"
	}
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	return exchangeSeatNetwork(conn, request)
}
