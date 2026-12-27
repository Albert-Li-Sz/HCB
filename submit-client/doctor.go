package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// The installer copies the executable under several names. Another copy on
// PATH can be identical yet refer to a different contest via submit-server.json.
// Never probe an unfamiliar program by executing it (especially Windows print).
func sameRoomCommand(exe, command string) bool {
	if !filepath.IsAbs(command) {
		return false
	}
	dir, err := os.Stat(filepath.Dir(exe))
	if err != nil {
		return false
	}
	other, err := os.Stat(filepath.Dir(command))
	if err != nil || !os.SameFile(dir, other) {
		return false
	}
	src, err := os.Stat(exe)
	if err != nil || !src.Mode().IsRegular() {
		return false
	}
	dst, err := os.Lstat(command)
	if err != nil || !dst.Mode().IsRegular() || src.Size() != dst.Size() {
		return false
	}
	if os.SameFile(src, dst) {
		return true
	}
	a, err := os.ReadFile(exe)
	if err != nil {
		return false
	}
	b, err := os.ReadFile(command)
	return err == nil && bytes.Equal(a, b)
}

func roomCommandCheck(exe string, out io.Writer) bool {
	valid := make(map[string]bool)
	for _, name := range []string{"hcb-agent", "submit", "print", "hcb-print"} {
		path, err := exec.LookPath(name)
		if err == nil && sameRoomCommand(exe, path) {
			valid[name] = true
			fmt.Fprintf(out, "已核对 · %s → %s\n", name, path)
		} else if path != "" {
			fmt.Fprintf(out, "同名冲突 · %s → %s，与本场安装不一致\n", name, path)
		} else {
			fmt.Fprintf(out, "未找到 · %s，请核对安装目录和 PATH\n", name)
		}
	}
	if runtime.GOOS == "windows" {
		fmt.Fprintln(out, "在当前 PowerShell 用 Get-Command print -All 核对，在 cmd 用 where print 核对。")
	} else {
		fmt.Fprintln(out, "请在实际终端用 type -a print 核对。别名和 zsh 内建命令可能优先于 PATH。")
	}
	if valid["hcb-print"] {
		fmt.Fprintln(out, "遇到同名命令时，比赛打印可用 hcb-print A.cpp。")
	} else if valid["submit"] {
		fmt.Fprintln(out, "也可用 submit print A.cpp 申请打印。")
	}
	return valid["hcb-agent"] && valid["submit"] && (valid["print"] || valid["hcb-print"])
}

// This check must work before any device is registered. No network requests,
// browser launches, registration keys, profile changes or actual print jobs.
func roomDoctor(o options, out io.Writer) error {
	fmt.Fprintf(out, "HCB Agent %s · 机房离线自检 · %s/%s\n", version, runtime.GOOS, runtime.GOARCH)
	ready := true
	base, err := configuredServer(o.server)
	if err != nil {
		fmt.Fprintln(out, "待处理 · 请核对安装包中的 submit-server.json 或用 --server 指定比赛站点。")
		ready = false
	} else {
		fmt.Fprintln(out, "比赛站点 ·", base)
		if strings.HasPrefix(base, "http://") {
			fmt.Fprintln(out, "提示 · 当前站点使用明文 HTTP。")
		}
		if o.server != "" {
			if installed, e := configuredServer(""); e != nil || installed != base {
				fmt.Fprintln(out, "待处理 · --server 与终端命令默认站点不一致，请使用本场安装包并核对 HYDRO_SUBMIT_SERVER。")
				ready = false
			}
		}
	}
	cfg := installedConfig()
	tid := o.tid
	if tid == "" {
		tid = cfg.Tid
	}
	if contestIDPattern.MatchString(tid) {
		fmt.Fprintln(out, "比赛编号 ·", tid)
	} else {
		fmt.Fprintln(out, "待处理 · 缺少有效的 24 位比赛编号，请下载本场安装包或指定 --tid。")
		ready = false
	}
	if id, e := roomSiteID(o.siteID, tid, cfg); e != nil {
		fmt.Fprintln(out, "待处理 ·", e)
		ready = false
	} else if id != "" {
		fmt.Fprintln(out, "考点编号 ·", id)
	} else {
		fmt.Fprintln(out, "单考点模式 · 多考点请下载本考点安装包或用 --site-id 指定考点。")
	}
	browser, browserErr := roomBrowserFor(o)
	if browserErr == nil {
		fmt.Fprintln(out, "候赛浏览器 ·", browser)
	} else {
		fmt.Fprintf(out, "待处理 · %v，请用 --browser 指定绝对路径。\n", browserErr)
		ready = false
	}
	if o.kiosk {
		if e := checkKiosk(base, browser, false); e != nil {
			fmt.Fprintln(out, "待处理 ·", e)
			ready = false
		} else {
			fmt.Fprintln(out, "强制全屏候赛 · 仅核对程序和配置，未切换系统桌面。")
		}
	} else if handoff, e := configuredRoomHandoff(o.server, o.tid, base); e != nil {
		fmt.Fprintln(out, "待处理 ·", e)
		ready = false
	} else if handoff != nil {
		fmt.Fprintln(out, "校方交接 · 仅检查本机配置，需另测系统会话交接并在比赛账户核对命令。")
	} else {
		fmt.Fprintln(out, "普通全屏 · 系统仍允许切换窗口。")
	}
	exe, err := os.Executable()
	if err == nil {
		exe, err = filepath.EvalSymlinks(exe)
	}
	if err != nil || !roomCommandCheck(exe, out) {
		fmt.Fprintln(out, "待处理 · 请在本场安装目录重新安装并新开终端，确认命令来自同一目录。")
		ready = false
	}
	if !ready {
		return errors.New("请处理上述项目后重新自检")
	}
	fmt.Fprintln(out, "本机配置已核对。请用相同参数运行 hcb-agent room，继续验证设备、放行和登录。")
	return nil
}
