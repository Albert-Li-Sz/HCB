// Command hcb-deploy serves a local operator console and the HCB boot protocol.
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"hcb/deploy/internal/server"
)

const help = `HCB Deploy · 赛场装机控制器
  hcb-deploy demo  [--listen 127.0.0.1:8090] [--count 800] [--key-file FILE]
  hcb-deploy init  --data ./data
  hcb-deploy serve --data ./data --listen 10.20.0.2:8090 --url http://10.20.0.2:8090 \
                   --trusted-lan --boot ./boot --image ./contest.iso [--image ./reference.hcbimg]

先运行 demo 熟悉设备登记、批次和目标盘确认。演练仅监听本机，不能连接真实设备。
真实部署必须在隔离的装机网络准备启动文件。写盘需要在控制台逐批确认。
通过 <命令> --help 查看完整参数。`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Stdout); err != nil && !errors.Is(err, flag.ErrHelp) && !errors.Is(err, context.Canceled) {
		fmt.Fprintln(os.Stderr, "hcb-deploy:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string, out io.Writer) error {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Fprintln(out, help)
		return nil
	}
	f := flag.NewFlagSet("hcb-deploy "+args[0], flag.ContinueOnError)
	f.SetOutput(out)
	var cfg server.Config
	var cert, tlsKey, demoKey string
	var count int
	listen := "127.0.0.1:8090"
	switch args[0] {
	case "init":
		f.StringVar(&cfg.Data, "data", "", "新的私有数据目录（必填）")
	case "demo":
		f.IntVar(&count, "count", 800, "模拟设备数量（1 至 8192）")
		f.StringVar(&listen, "listen", listen, "本机回环 IPv4:端口")
		f.StringVar(&demoKey, "key-file", "", "将演练口令写入新的私有文件，不在终端显示")
	case "serve":
		f.StringVar(&listen, "listen", listen, "监听 IPv4:端口，须与服务地址一致")
		f.StringVar(&cfg.BaseURL, "url", "", "服务地址，无路径及尾斜杠，默认按监听地址生成")
		f.StringVar(&cfg.Data, "data", "", "由 init 初始化的数据目录（必填）")
		f.StringVar(&cfg.BootDir, "boot", "", "用 hcb-boot prepare 生成的启动目录，留空关闭 PXE")
		f.StringVar(&cfg.Interface, "interface", "", "发出多播的网络接口名，默认使用系统路由")
		f.BoolVar(&cfg.TrustedLAN, "trusted-lan", false, "明确允许隔离可信内网使用明文 HTTP")
		f.StringVar(&cert, "cert", "", "HTTPS 服务证书（PEM）")
		f.StringVar(&tlsKey, "key", "", "HTTPS 服务私钥（PEM）")
		f.Func("image", "本地 .iso 或 .hcbimg 镜像，可重复", func(p string) error { cfg.Images = append(cfg.Images, p); return nil })
	default:
		return errors.New("未知命令。请运行 hcb-deploy --help")
	}
	if err := f.Parse(args[1:]); err != nil {
		return err
	}
	if f.NArg() != 0 {
		return errors.New("存在多余参数，请检查命令")
	}
	if args[0] == "init" {
		if err := server.Init(cfg.Data); err != nil {
			return err
		}
		value, err := server.AdminToken(cfg.Data)
		if err != nil {
			return err
		}
		fmt.Fprintln(out, "已初始化，请妥善保管数据目录和 admin.key。管理员口令为")
		fmt.Fprintln(out, value)
		return nil
	}
	addr, err := netip.ParseAddrPort(listen)
	if err != nil || !addr.Addr().Is4() || addr.Port() == 0 || addr.Addr().IsUnspecified() || addr.Addr().IsMulticast() {
		return errors.New("请显式指定本机 IPv4 和端口，不支持通配地址")
	}
	if (cert == "") != (tlsKey == "") {
		return errors.New("须同时提供证书和私钥")
	}
	scheme := "http"
	if cert != "" {
		scheme = "https"
	}
	expected := scheme + "://" + addr.String()
	if cfg.BaseURL == "" {
		cfg.BaseURL = expected
	}
	u, err := url.Parse(cfg.BaseURL)
	if err != nil || cfg.BaseURL != expected && !(u != nil && u.Port() == "" && ((scheme == "http" && addr.Port() == 80) || (scheme == "https" && addr.Port() == 443)) && cfg.BaseURL == scheme+"://"+addr.Addr().String()) {
		return errors.New("服务地址须与监听地址、端口和证书设置相符")
	}
	if cfg.Interface != "" {
		nic, err := net.InterfaceByName(cfg.Interface)
		if err != nil || nic.Flags&net.FlagUp == 0 || nic.Flags&net.FlagMulticast == 0 {
			return errors.New("多播接口不存在、未启用或不支持多播")
		}
	}
	if scheme == "http" && !addr.Addr().IsPrivate() && !addr.Addr().IsLoopback() {
		return errors.New("明文服务限于受信私网")
	}
	demo := args[0] == "demo"
	if demo && !addr.Addr().IsLoopback() {
		return errors.New("演练服务只能监听回环地址")
	}
	var control *server.Server
	var secret string
	if demo {
		control, secret, err = server.Demo(ctx, cfg.BaseURL, count)
	} else {
		control, err = server.New(ctx, cfg)
	}
	if err != nil {
		return err
	}
	closed := false
	defer func() {
		if !closed {
			_ = control.Close()
		}
	}()
	ln, err := net.Listen("tcp4", listen)
	if err != nil {
		return err
	}
	defer ln.Close()
	if demo {
		if demoKey != "" {
			if err = server.WriteDemoToken(demoKey, secret); err != nil {
				return err
			}
			fmt.Fprintln(out, "演练口令已保存至", demoKey)
		} else {
			fmt.Fprintln(out, "本次演练管理员口令为")
			fmt.Fprintln(out, secret)
		}
	} else if strings.HasPrefix(cfg.BaseURL, "http://") && !addr.Addr().IsLoopback() {
		fmt.Fprintln(out, "注意：当前使用明文 HTTP。只可在可信、隔离的装机网段运行。")
	}
	fmt.Fprintln(out, "装机控制台", cfg.BaseURL)
	h := &http.Server{
		Handler: control.Handler(), ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second,
		IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10,
		TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12},
	}
	finished := make(chan error, 1)
	go func() {
		if cert != "" {
			finished <- h.ServeTLS(ln, cert, tlsKey)
		} else {
			finished <- h.Serve(ln)
		}
	}()
	select {
	case err = <-finished:
	case <-ctx.Done():
		grace, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if e := h.Shutdown(grace); e != nil {
			_ = h.Close()
		}
		err = <-finished
	}
	if errors.Is(err, http.ErrServerClosed) {
		err = nil
	}
	closed = true
	return errors.Join(err, control.Close())
}
