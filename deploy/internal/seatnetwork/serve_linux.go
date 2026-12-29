package seatnetwork

import (
	"context"
	"errors"
	"net"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"

	"hcb/deploy/internal/model"
)

const socketDir = "/run/hcb-seatnetwork"

func owned(info os.FileInfo) bool {
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(st.Uid) == os.Geteuid() && (os.Geteuid() != 0 || st.Gid == 0) && info.Mode().Perm()&0022 == 0
}

func active(mac, address string) bool {
	nics, err := net.Interfaces()
	if err != nil {
		return false
	}
	for _, nic := range nics {
		if nic.HardwareAddr.String() != mac || nic.Flags&net.FlagUp == 0 ||
			nic.Flags&net.FlagRunning == 0 || nic.Flags&net.FlagLoopback != 0 {
			continue
		}
		if address == "" {
			return true
		}
		addrs, err := nic.Addrs()
		if err != nil {
			return false
		}
		for _, a := range addrs {
			if a.String() == address {
				return true
			}
		}
	}
	return false
}

func peerIs(conn *net.UnixConn, uid int) bool {
	raw, err := conn.SyscallConn()
	if err != nil {
		return false
	}
	match := false
	err = raw.Control(func(fd uintptr) {
		peer, err := syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
		match = err == nil && int(peer.Uid) == uid
	})
	return err == nil && match
}

func contestant() (int, int, error) {
	u, err := user.Lookup(accountName)
	if err != nil || u.Username != accountName || u.HomeDir != "/home/"+accountName {
		return 0, 0, invalidFile
	}
	uid, e1 := strconv.Atoi(u.Uid)
	gid, e2 := strconv.Atoi(u.Gid)
	if e1 != nil || e2 != nil || uid < 1000 || uid >= 65534 || gid < 1000 || gid >= 65534 {
		return 0, 0, invalidFile
	}
	return uid, gid, nil
}

// Serve runs only after a successful first boot. systemd owns the runtime
// directory. The fixed group grants connect permission, SO_PEERCRED limits
// each call to the actual local contestant account even for a shared group.
func Serve(ctx context.Context, apply func(context.Context, model.Plan) error) error {
	if os.Geteuid() != 0 || apply == nil {
		return invalidFile
	}
	c, err := loadInitialized("/")
	if err != nil {
		return err
	}
	roots, err := deployRoots("/", c.DeployURL)
	if err != nil {
		return err
	}
	uid, gid, err := contestant()
	if err != nil {
		return err
	}
	w := worker{service: service{config: c, root: "/", apply: apply, active: active, deployRoots: roots, client: direct}}
	return w.serve(ctx, socketDir, uid, gid)
}

func (w *worker) serve(ctx context.Context, dir string, uid, gid int) error {
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || !owned(info) {
		return invalidFile
	}
	if err := os.Chmod(dir, 0750); err != nil {
		return err
	}
	if err := os.Chown(dir, -1, gid); err != nil {
		return err
	}
	socketFile := filepath.Join(dir, "control.sock")
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: socketFile, Net: "unix"})
	if err != nil {
		return errors.New("cannot open seat network socket")
	}
	defer listener.Close()
	if err := os.Chown(socketFile, -1, gid); err != nil {
		return err
	}
	if err := os.Chmod(socketFile, 0660); err != nil {
		return err
	}
	run, cancel := context.WithCancel(ctx)
	defer w.jobs.Wait()
	defer cancel()
	stop := context.AfterFunc(run, func() { _ = listener.Close() })
	defer stop()
	for {
		conn, err := listener.AcceptUnix()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return errors.New("seat network socket closed")
		}
		if !peerIs(conn, uid) {
			_ = conn.Close()
			continue
		}
		w.handle(run, conn)
	}
}
