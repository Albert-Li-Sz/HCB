// hcb-provision stages the trusted HCB workstation package onto a mounted
// installation. No subcommand downloads an executable or chooses a disk.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"runtime"
	"syscall"

	"hcb/deploy/internal/model"
	"hcb/deploy/internal/provision"
	"hcb/deploy/internal/seatnetwork"
)

const usage = `HCB 赛机初始化
  hcb-provision stage --check --plan FILE --package DIR [--clone] [--ca FILE]
  hcb-provision stage --target /target --plan FILE --package DIR [--clone] [--ca FILE]
  hcb-provision seal --target MOUNT --confirm SEAL-CONTESTANT
  hcb-provision configure --server URL --tid ID --site-id SITE [--trusted-lan]

stage --check 在写盘前只读检查本机计划和安装包。
seal 仅适用于未投入使用的离线母机，会清空选手主目录和机器凭据。
configure 由现场管理员在安装后修改比赛入口。修改站点会停用动态座位网络。
first-boot 和 seat-network 由赛机的 systemd 调用。`

func flags(cmd string) *flag.FlagSet {
	f := flag.NewFlagSet(cmd, flag.ContinueOnError)
	f.SetOutput(io.Discard)
	return f
}

func admin() error {
	if runtime.GOOS != "linux" || os.Geteuid() != 0 {
		return errors.New("需要 Linux 本机管理员权限")
	}
	return nil
}

func stage(args []string) error {
	f := flags("stage")
	var a provision.Assets
	var target, path string
	var check bool
	f.StringVar(&target, "target", "", "")
	f.StringVar(&path, "plan", "", "")
	f.StringVar(&a.CA, "ca", "", "")
	f.StringVar(&a.PackageDir, "package", "", "")
	f.BoolVar(&a.Clone, "clone", false, "")
	f.BoolVar(&check, "check", false, "")
	if err := f.Parse(args); err != nil || f.NArg() != 0 || path == "" || a.PackageDir == "" || check == (target != "") {
		return errors.New("stage 需要指定 --plan、--package，以及 --check 或 --target 之一")
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	a.Binary = exe
	plan, err := provision.ReadPlan(path)
	if err != nil {
		return err
	}
	if check {
		return provision.Check(plan, a)
	}
	if err = admin(); err != nil {
		return err
	}
	return provision.Stage(target, plan, a)
}

func seal(args []string) error {
	f := flags("seal")
	var target, confirm string
	f.StringVar(&target, "target", "", "")
	f.StringVar(&confirm, "confirm", "", "")
	if err := f.Parse(args); err != nil || f.NArg() != 0 || target == "" || confirm != "SEAL-CONTESTANT" {
		return errors.New("封装会清空选手主目录和机器凭据，仅可在未使用的离线母机上明确确认")
	}
	if err := admin(); err != nil {
		return err
	}
	return provision.Seal(target)
}

func configure(ctx context.Context, args []string) error {
	f := flags("configure")
	var s model.Scope
	var lan bool
	f.StringVar(&s.Server, "server", "", "")
	f.StringVar(&s.Tid, "tid", "", "")
	f.StringVar(&s.SiteID, "site-id", "", "")
	f.BoolVar(&lan, "trusted-lan", false, "")
	if err := f.Parse(args); err != nil || f.NArg() != 0 || s.Server == "" || s.Tid == "" || s.SiteID == "" {
		return errors.New("configure 需要 --server、--tid 和 --site-id")
	}
	if err := provision.Configure(ctx, s, lan); err != nil {
		return err
	}
	fmt.Println("已更新 Agent 和 Firefox 入口，请重新启动选手会话。")
	return nil
}

func execute(ctx context.Context, args []string) error {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		fmt.Println(usage)
		return nil
	}
	switch args[0] {
	case "stage":
		return stage(args[1:])
	case "seal":
		return seal(args[1:])
	case "configure":
		return configure(ctx, args[1:])
	case "first-boot":
		if len(args) == 1 {
			return provision.FirstBoot(ctx)
		}
	case "seat-network":
		if len(args) == 1 {
			return seatnetwork.Serve(ctx, provision.ApplyNetwork)
		}
	}
	return errors.New("不支持该操作，请运行 hcb-provision --help 查看用法")
}

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	err := execute(ctx, os.Args[1:])
	cancel()
	if err == nil {
		return
	}
	fmt.Fprintln(os.Stderr, "hcb-provision:", err)
	if errors.Is(err, provision.ErrPending) {
		os.Exit(75)
	}
	os.Exit(1)
}
