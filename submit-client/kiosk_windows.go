package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

// Use a separate WinSta0 desktop in the machine user's own interactive session.
// The contest desktop is never destroyed. No hooks, keyboard filters, policy
// edits or account credentials are needed; Windows security stays available.
var (
	roomUser32        = syscall.NewLazyDLL("user32.dll")
	roomInputDesktop  = roomUser32.NewProc("OpenInputDesktop")
	roomCreateDesktop = roomUser32.NewProc("CreateDesktopW")
	roomSetDesktop    = roomUser32.NewProc("SetThreadDesktop")
	roomSwitchDesktop = roomUser32.NewProc("SwitchDesktop")
	roomCloseDesktop  = roomUser32.NewProc("CloseDesktop")
	roomObjectInfo    = roomUser32.NewProc("GetUserObjectInformationW")
	roomEnumWindows   = roomUser32.NewProc("EnumDesktopWindows")
	roomWindowVisible = roomUser32.NewProc("IsWindowVisible")
	roomWindowProcess = roomUser32.NewProc("GetWindowThreadProcessId")
	roomIsAdmin       = syscall.NewLazyDLL("shell32.dll").NewProc("IsUserAnAdmin")
)

const (
	roomDesktopRead         = 0x0001
	roomDesktopCreateWindow = 0x0002
	roomDesktopEnumerate    = 0x0040
	roomDesktopWrite        = 0x0080
	roomDesktopSwitch       = 0x0100
)

func checkPlatformKiosk(browser string, active bool) error {
	if !strings.EqualFold(filepath.Base(browser), "msedge.exe") || !localRoomHandoffPath(browser) {
		return errors.New("Windows 强制候赛需使用本机 Microsoft Edge，请用 --browser 核对路径")
	}
	if active {
		if admin, _, _ := roomIsAdmin.Call(); admin != 0 {
			return errors.New("请在机房普通账户的本机桌面启动，不要以管理员身份运行")
		}
	}
	return nil
}

type windowsRoomKiosk struct {
	name             string
	waiting, contest uintptr
	active           bool
}

func (*windowsRoomKiosk) mode() string          { return "windows" }
func (*windowsRoomKiosk) done() <-chan struct{} { return nil }

func inputDesktopName(h uintptr) string {
	var data [256]uint16
	var used uint32
	ok, _, _ := roomObjectInfo.Call(h, 2, uintptr(unsafe.Pointer(&data[0])), uintptr(unsafe.Sizeof(data)), uintptr(unsafe.Pointer(&used)))
	if ok == 0 {
		return ""
	}
	return syscall.UTF16ToString(data[:])
}

func platformKiosk() (roomKiosk, error) {
	key, err := newRoomSecret()
	if err != nil {
		return nil, err
	}
	k := &windowsRoomKiosk{name: "HCB-Lab-" + key[:24]}
	k.contest, _, _ = roomInputDesktop.Call(0, 0, roomDesktopRead|roomDesktopSwitch)
	if k.contest == 0 || !strings.EqualFold(inputDesktopName(k.contest), "Default") {
		k.close()
		return nil, errors.New("请从已登录的普通比赛桌面启动强制候赛")
	}
	name, err := syscall.UTF16PtrFromString(k.name)
	if err != nil {
		k.close()
		return nil, err
	}
	// A desktop association is per-thread. Never pass a thread attached to
	// the temporary desktop back to the Go scheduler.
	created := make(chan bool)
	go func() {
		runtime.LockOSThread()
		k.waiting, _, _ = roomCreateDesktop.Call(uintptr(unsafe.Pointer(name)), 0, 0, 0,
			roomDesktopRead|roomDesktopCreateWindow|roomDesktopEnumerate|roomDesktopWrite|roomDesktopSwitch, 0)
		ok, _, _ := roomSetDesktop.Call(k.contest)
		if ok != 0 {
			runtime.UnlockOSThread()
		}
		created <- k.waiting != 0 && ok != 0
	}()
	if !<-created {
		k.close()
		return nil, errors.New("无法创建独立候赛桌面，请检查当前 Windows 交互会话")
	}
	return k, nil
}

// Match only a visible window of the Edge process we launched, in the
// dedicated desktop. A successful CreateProcess alone does not prove that
// Edge started there (an existing browser could have accepted its arguments).
var findRoomWindow = syscall.NewCallback(func(hwnd, pid uintptr) uintptr {
	var owner uint32
	roomWindowProcess.Call(hwnd, uintptr(unsafe.Pointer(&owner)))
	if uintptr(owner) == pid {
		if visible, _, _ := roomWindowVisible.Call(hwnd); visible != 0 {
			if v, ok := roomWindows.Load(pid); ok {
				close(v.(chan struct{}))
				roomWindows.Delete(pid)
			}
			return 0
		}
	}
	return 1
})
var roomWindows sync.Map

func (k *windowsRoomKiosk) start(ctx context.Context, spec roomBrowserSpec) (roomWindow, error) {
	args, err := kioskArgs(spec, true)
	if err != nil {
		return nil, err
	}
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	exe, err := syscall.UTF16PtrFromString(spec.Executable)
	if err != nil {
		return nil, err
	}
	parts := []string{syscall.EscapeArg(spec.Executable)}
	for _, arg := range args {
		parts = append(parts, syscall.EscapeArg(arg))
	}
	line, err := syscall.UTF16PtrFromString(strings.Join(parts, " "))
	if err != nil {
		return nil, err
	}
	desktop, err := syscall.UTF16PtrFromString("WinSta0\\" + k.name)
	if err != nil {
		return nil, err
	}
	info := syscall.StartupInfo{Desktop: desktop}
	info.Cb = uint32(unsafe.Sizeof(info))
	var pi syscall.ProcessInformation
	if err = syscall.CreateProcess(exe, line, nil, nil, false, 0, nil, nil, &info, &pi); err != nil {
		return nil, errors.New("无法在候赛桌面启动 Microsoft Edge")
	}
	syscall.CloseHandle(pi.Thread)
	process, err := os.FindProcess(int(pi.ProcessId))
	if err != nil {
		_ = syscall.TerminateProcess(pi.Process, 1)
		syscall.CloseHandle(pi.Process)
		return nil, errors.New("无法跟踪候赛浏览器")
	}
	syscall.CloseHandle(pi.Process)
	child := &roomBrowserProcess{process: process, done: make(chan struct{})}
	go func() { _, _ = process.Wait(); close(child.done) }()
	visible := make(chan struct{})
	pid := uintptr(pi.ProcessId)
	roomWindows.Store(pid, visible)
	defer roomWindows.Delete(pid)
	deadline := time.NewTimer(20 * time.Second)
	defer deadline.Stop()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-tick.C:
			roomEnumWindows.Call(k.waiting, findRoomWindow, pid)
		case <-visible:
			if ok, _, _ := roomSwitchDesktop.Call(k.waiting); ok == 0 {
				_ = child.Close()
				return nil, errors.New("系统未允许进入候赛桌面")
			}
			k.active = true
			return child, nil
		case <-child.Done():
			return nil, errors.New("Edge 未在独立候赛桌面打开")
		case <-ctx.Done():
			_ = child.Close()
			return nil, ctx.Err()
		case <-deadline.C:
			_ = child.Close()
			return nil, errors.New("未检测到独立桌面的 Edge 窗口，请核对机房浏览器")
		}
	}
}

func (k *windowsRoomKiosk) unlock(ctx context.Context, window roomWindow) error {
	if !k.active || !windowRunning(window) || ctx.Err() != nil {
		return errors.New("候赛会话已变化，请重新确认放行")
	}
	if ok, _, _ := roomSwitchDesktop.Call(k.contest); ok == 0 {
		return errors.New("Windows 尚未允许切回比赛桌面，请技术组核对本机状态")
	}
	k.active = false
	return nil
}

func (k *windowsRoomKiosk) close() {
	if k.active && k.contest != 0 {
		roomSwitchDesktop.Call(k.contest)
	}
	if k.waiting != 0 {
		roomCloseDesktop.Call(k.waiting)
	}
	if k.contest != 0 {
		roomCloseDesktop.Call(k.contest)
	}
}
