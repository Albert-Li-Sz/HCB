// Command hcb-bootnet prepares dnsmasq and iPXE files without changing the host.
package main

import (
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"hcb/deploy/internal/bootnet"
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, out, errOut io.Writer) int {
	var c bootnet.Config
	var dest string
	var check bool

	fs := flag.NewFlagSet("hcb-bootnet", flag.ContinueOnError)
	fs.SetOutput(errOut)
	fs.Usage = func() {
		fmt.Fprintln(errOut, "hcb-bootnet 为隔离的装机 VLAN 离线准备 PXE 文件，不启动网络服务。")
		fmt.Fprintln(errOut, "已有 DHCP 时使用 proxy。仅当本机是唯一 DHCP 服务器时使用 isolated。")
		fmt.Fprintln(errOut, "hcb-bootnet --mode proxy --interface enp2s0 --server 10.20.0.2/21 --deploy http://10.20.0.2:8090 --bios /usr/lib/ipxe/undionly.kpxe --uefi /usr/lib/ipxe/ipxe.efi --out /srv/hcb/bootnet")
		fs.PrintDefaults()
	}
	fs.StringVar(&c.Mode, "mode", "", "proxy 或 isolated，必须明确选择")
	fs.StringVar(&c.Interface, "interface", "", "Linux 装机网卡名")
	fs.StringVar(&c.Server, "server", "", "本机装机网卡的私网 IPv4/前缀")
	fs.StringVar(&c.Deploy, "deploy", "", "HCB Deploy 的私网 HTTP(S) 源地址")
	fs.StringVar(&c.Pool, "pool", "", "isolated 必填，临时地址范围，如 10.20.0.100-10.20.3.240")
	fs.StringVar(&c.Router, "router", "", "isolated 网关，留空不下发")
	fs.StringVar(&c.DNS, "dns", "", "isolated DNS，留空不下发")
	fs.StringVar(&c.Reserved, "reserved", "", "isolated 额外检查正式地址范围是否与临时池重叠，如 10.20.4.1-10.20.7.240，多段用英文逗号分隔")
	fs.StringVar(&c.BIOS, "bios", "", "本地 BIOS iPXE 文件，如 undionly.kpxe")
	fs.StringVar(&c.UEFI, "uefi", "", "本地 x86-64 UEFI iPXE 文件，如 ipxe.efi")
	fs.StringVar(&c.BIOSHash, "bios-sha256", "", "核对 BIOS 文件的可信 SHA-256")
	fs.StringVar(&c.UEFIHash, "uefi-sha256", "", "核对 UEFI 文件的可信 SHA-256")
	fs.StringVar(&dest, "out", "", "要创建的新目录，其父目录必须存在")
	fs.StringVar(&c.InstallDir, "install-dir", "", "Linux 服务器上的目标绝对路径，默认取 --out 的绝对路径")
	fs.BoolVar(&check, "check", false, "校验参数和启动文件并显示校验和，不写入目录")
	if err := fs.Parse(args); err != nil {
		if err == flag.ErrHelp {
			return 0
		}
		return 2
	}
	if fs.NArg() != 0 || dest == "" {
		fmt.Fprintln(errOut, "请使用 --out 指定输出目录，多余参数请删除。使用 --help 查看示例。")
		return 2
	}
	if c.InstallDir == "" {
		abs, err := filepath.Abs(dest)
		if err != nil {
			fmt.Fprintln(errOut, err)
			return 1
		}
		c.InstallDir = filepath.ToSlash(abs)
	}
	bundle, err := bootnet.Prepare(c)
	if err != nil {
		fmt.Fprintln(errOut, err)
		return 1
	}
	if check {
		fmt.Fprintln(out, "校验通过，未写入文件。")
	} else {
		if err := bundle.Write(dest); err != nil {
			fmt.Fprintln(errOut, err)
			return 1
		}
		fmt.Fprintf(out, "已写入 %s，未启动服务。请在隔离的装机网核对网卡、地址池和现有 DHCP。\n", dest)
		fmt.Fprintf(out, "在目标服务器检查配置  dnsmasq --test --conf-file=%s/dnsmasq.conf\n", c.InstallDir)
	}
	fmt.Fprint(out, bundle.Checksums())
	return 0
}
