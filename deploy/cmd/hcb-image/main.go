// hcb-image captures a reusable sealed workstation and inspects archives.
// Disk writes are deliberately unavailable here. They require a PXE claim.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"

	"hcb/deploy/internal/clone"
)

const usage = `hcb-image  ·  HCB 赛场母盘工具

  disks     列出可用的整盘、序列号与精确字节数。请先卸载母盘分区。
  capture   从封存的 Ubuntu 母盘制作 .hcbimg 文件。先运行 hcb-provision seal，
            再将根分区和 EFI 分区分别以只读方式挂载到两个独立目录。
  inspect   检查整个文件，输出容量、分区、镜像字节数与 SHA-256。

示例
  hcb-image disks
  hcb-image capture --device /dev/nvme0n1 --serial "$SERIAL" --size "$SIZE" \
    --root /mnt/hcb-root --esp /mnt/hcb-efi --out /srv/venue.hcbimg \
    --confirm "CAPTURE $SERIAL"
  hcb-image inspect --image /srv/venue.hcbimg --sha256 "$SHA256"

标准输出为 JSON。恢复操作需要部署控制台批准，再由 PXE 启动的客户端执行。
`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	err := execute(ctx, os.Args[1:], os.Stdout, os.Stderr)
	stop()
	if err != nil && !errors.Is(err, flag.ErrHelp) {
		fmt.Fprintln(os.Stderr, "hcb-image ·", err)
		os.Exit(1)
	}
}

func execute(ctx context.Context, args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 || args[0] == "help" || args[0] == "-h" || args[0] == "--help" {
		_, err := io.WriteString(stdout, usage)
		return err
	}
	cmd := flag.NewFlagSet("hcb-image "+args[0], flag.ContinueOnError)
	cmd.SetOutput(stderr)
	parse := func() error {
		if err := cmd.Parse(args[1:]); err != nil {
			return err
		}
		if cmd.NArg() != 0 {
			return errors.New("请用参数指定选项。运行 hcb-image --help 查看用法。")
		}
		return ctx.Err()
	}
	enc := json.NewEncoder(stdout)
	enc.SetIndent("", "  ")
	switch args[0] {
	case "disks":
		if err := parse(); err != nil {
			return err
		}
		disks, err := clone.Disks()
		if err != nil {
			return err
		}
		return enc.Encode(disks)
	case "inspect":
		input := cmd.String("image", "", "待校验的 .hcbimg 文件")
		expected := cmd.String("sha256", "", "已知可信的 SHA-256 小写十六进制摘要")
		if err := parse(); err != nil {
			return err
		}
		if *input == "" {
			return errors.New("请用 --image 指定文件")
		}
		m, err := clone.Inspect(ctx, *input, *expected)
		if err != nil {
			return err
		}
		return enc.Encode(m)
	case "capture":
		var req clone.CaptureRequest
		cmd.StringVar(&req.Device, "device", "", "母盘设备的绝对路径")
		cmd.StringVar(&req.Serial, "serial", "", "母盘序列号")
		cmd.Int64Var(&req.Size, "size", 0, "母盘精确容量，单位为字节")
		cmd.StringVar(&req.Root, "root", "", "只读根分区挂载目录")
		cmd.StringVar(&req.ESP, "esp", "", "独立只读 EFI 挂载目录")
		cmd.StringVar(&req.Out, "out", "", "新建的 .hcbimg 文件，所在分区需支持稀疏文件")
		cmd.StringVar(&req.Confirm, "confirm", "", "输入 CAPTURE 加空格和母盘序列号")
		quiet := cmd.Bool("quiet", false, "关闭进度输出")
		if err := parse(); err != nil {
			return err
		}
		if req.Root == "" || req.ESP == "" || req.Out == "" || req.Device == "" || req.Serial == "" || req.Size == 0 || req.Confirm == "" {
			return errors.New("缺少母盘参数。运行 hcb-image capture --help 查看用法。")
		}
		if !*quiet {
			last := int64(-1)
			req.Progress = func(done, total int64) {
				step := done * 20 / total
				if step > last {
					fmt.Fprintf(stderr, "封装分区  %3d%%\n", step*5)
					last = step
				}
			}
			fmt.Fprintln(stderr, "检查母盘并重建文件系统。完成后将校验整个镜像。")
		}
		m, err := clone.Capture(ctx, req)
		if err != nil {
			return err
		}
		if !*quiet {
			fmt.Fprintln(stderr, "镜像已通过校验。")
		}
		return enc.Encode(m)
	default:
		return errors.New("未知命令。运行 hcb-image --help 查看用法。")
	}
}
