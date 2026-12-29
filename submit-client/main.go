package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unicode/utf8"
)

var version = "dev"

const usage = `HCB Agent · 机位、命令行提交与打印
hcb-agent（Windows / Linux 机房包默认全屏配机，其他安装包默认个人授权）
hcb-agent start [--tid 比赛编号]（个人授权）
hcb-agent doctor [--kiosk] [--tid 比赛编号] [--site-id 考点编号] [--server 比赛站点地址] [--browser 浏览器绝对路径]
hcb-agent room [--kiosk] [--tid 比赛编号] [--site-id 考点编号] [--server 比赛站点地址] [--browser 浏览器绝对路径]
多考点请使用对应考点安装包。技术组也可用 --site-id 或 HCB_SITE_ID 预置考点，配机时只需填写座位号。
--kiosk 仅在授权机房使用。Windows 使用独立候赛桌面，Ubuntu 从 GDM 的 HCB 会话启动。
submit login [--tid 比赛编号] | submit logout
submit 文件 [-p 题号] [-l 语言] [--tid 比赛编号]
printfile 文件 [--tid 比赛编号] | printfile status <回执号>
submit info | submit status [--tid 比赛编号]
submit install [--server 比赛站点地址] [--dir 安装目录]`

type options struct {
	action, file, problem, lang, tid, server, dir, receipt, browser, siteID string
	kiosk                                                                   bool
}

func parseArgs(args []string) (options, error) {
	o := options{action: "submit"}
	if len(args) == 0 {
		return o, errors.New(usage)
	}
	switch args[0] {
	case "print", "printfile", "hcb-print":
		return o, errors.New("请直接运行 printfile 文件或 printfile status <回执号>")
	case "info", "status", "install", "start", "login", "logout", "room", "doctor":
		o.action = args[0]
		args = args[1:]
	case "help", "-h", "--help":
		o.action = "help"
		return o, nil
	case "--version":
		o.action = "version"
		return o, nil
	}
	return parseOptions(o, args)
}

func parsePrintArgs(args []string) (options, error) {
	if len(args) == 0 {
		return options{action: "help"}, nil
	}
	switch args[0] {
	case "help", "-h", "--help", "--version":
		return parseArgs(args)
	case "status":
		return parseOptions(options{action: "print-status"}, args[1:])
	default:
		return parseOptions(options{action: "print"}, args)
	}
}

func parseOptions(o options, args []string) (options, error) {
	flags := map[string]*string{"-p": &o.problem, "-l": &o.lang, "--tid": &o.tid, "--dir": &o.dir, "--server": &o.server, "--browser": &o.browser, "--site-id": &o.siteID}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--kiosk" {
			if o.kiosk || (o.action != "room" && o.action != "doctor") {
				return o, errors.New(usage)
			}
			o.kiosk = true
		} else if flag, ok := flags[arg]; ok {
			if i+1 >= len(args) || args[i+1] == "" || strings.HasPrefix(args[i+1], "-") {
				return o, fmt.Errorf("%s 缺少参数", arg)
			}
			*flag = args[i+1]
			i++
		} else if strings.HasPrefix(arg, "-") {
			return o, fmt.Errorf("未知选项 %s", arg)
		} else if o.file != "" {
			return o, errors.New("每次只能指定一个文件")
		} else {
			o.file = arg
		}
	}
	fileCommand := o.action == "submit" || o.action == "print" || o.action == "print-status"
	if fileCommand != (o.file != "") {
		return o, errors.New(usage)
	}
	if (o.problem != "" || o.lang != "") && o.action != "submit" || o.dir != "" && o.action != "install" || o.tid != "" && (o.action == "info" || o.action == "install") {
		return o, errors.New(usage)
	}
	if (o.browser != "" || o.siteID != "") && o.action != "room" && o.action != "doctor" {
		return o, errors.New(usage)
	}
	if o.siteID != "" && !roomSitePattern.MatchString(o.siteID) {
		return o, errors.New("考点编号无效，请核对考点安装包")
	}
	if o.action == "print-status" {
		if o.tid != "" || !printReceiptPattern.MatchString(o.file) {
			return o, errors.New("请使用 printfile status <完整回执号>，回执号中已包含比赛编号")
		}
		o.receipt, o.file = o.file, ""
	}
	return o, nil
}

func sourceFile(name string) (string, error) {
	f, err := os.Open(name)
	if err != nil {
		return "", err
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil {
		return "", err
	}
	if !stat.Mode().IsRegular() {
		return "", errors.New("请选择普通源文件")
	}
	raw, err := io.ReadAll(f)
	if err != nil {
		return "", err
	}
	if !utf8.Valid(raw) || strings.TrimSpace(string(raw)) == "" {
		return "", errors.New("请使用非空 UTF-8 文本文件")
	}
	return string(raw), nil
}

func run(args []string, out io.Writer) error {
	return runCommand(os.Args[0], args, out)
}

func agentDefaultAction(platform string, cfg config) string {
	// Older site packages carry only siteId. Never infer kiosk permission.
	if (platform == "windows" || platform == "linux") && (cfg.Room || cfg.SiteID != "") {
		return "room"
	}
	return "start"
}

func runCommand(executable string, args []string, out io.Writer) error {
	name := strings.TrimSuffix(strings.ToLower(filepath.Base(executable)), ".exe")
	parse := parseArgs
	switch name {
	case "printfile":
		parse = parsePrintArgs
	case "print", "hcb-print":
		// A stale link must never fall through to code submission.
		return errors.New("打印命令已改为 printfile")
	}
	if len(args) == 0 && strings.HasPrefix(name, "hcb-agent") {
		args = []string{agentDefaultAction(runtime.GOOS, installedConfig())}
	}
	o, err := parse(args)
	if err != nil {
		return err
	}
	switch o.action {
	case "help":
		fmt.Fprintln(out, usage)
		return nil
	case "version":
		fmt.Fprintln(out, version)
		return nil
	case "doctor":
		return roomDoctor(o, out)
	}
	base, err := configuredServer(o.server)
	if err != nil {
		return err
	}
	if o.action == "install" {
		return install(base, o.dir, out)
	}
	if err := checkDeploymentReady(); err != nil {
		return err
	}
	api := newClient(base)
	if err := api.configureLAN(installedConfig()); err != nil {
		return err
	}
	if o.action == "room" {
		return runRoom(api, o, out)
	}
	if o.action == "start" || o.action == "login" || o.action == "logout" {
		return runAgent(api, o, out)
	}
	if o.action == "status" {
		var result records
		if err := api.request("status", o.tid, nil, &result); err != nil {
			return err
		}
		if result.Hidden {
			fmt.Fprintln(out, "本场比赛暂不公开评测记录")
			return nil
		}
		if len(result.Records) == 0 {
			fmt.Fprintln(out, "暂无提交")
			return nil
		}
		for _, r := range result.Records {
			fmt.Fprintf(out, "%s  %s  %s  %s %s\n", r.Rid, r.Problem, r.Lang, r.Code, r.Text)
		}
		return nil
	}
	if o.action == "print" || o.action == "print-status" {
		return runPrint(api, o, out)
	}
	var i info
	if err := api.request("info", "", nil, &i); err != nil {
		return err
	}
	if i.Account.UID <= 0 {
		return errors.New("比赛服务器未确认绑定账号")
	}
	if o.action == "info" {
		fmt.Fprintf(out, "本机账号：%s（%d）\n", i.Account.Name, i.Account.UID)
		if len(i.Contests) == 0 {
			fmt.Fprintln(out, "没有进行中的比赛")
		}
		for _, c := range i.Contests {
			fmt.Fprintf(out, "%s  %s\n", c.Tid, c.Title)
			for _, p := range c.Problems {
				var langs []string
				for _, l := range p.Languages {
					langs = append(langs, l.Key)
				}
				fmt.Fprintf(out, "  %s  %s\n", p.Label, strings.Join(langs, ", "))
			}
		}
		return nil
	}
	c, err := i.choose(o.tid)
	if err != nil {
		return err
	}
	p, l, err := submissionTarget(c, o.file, o.problem, o.lang)
	if err != nil {
		return err
	}
	code, err := sourceFile(o.file)
	if err != nil {
		return err
	}
	var r receipt
	if err := api.request("submit", "", map[string]string{"tid": c.Tid, "problem": p, "lang": l, "filename": filepath.Base(o.file), "code": code}, &r); err != nil {
		return err
	}
	if !r.Submitted {
		return errors.New("评测服务器未返回提交回执")
	}
	fmt.Fprintf(out, "已提交 %s %s\n", r.Problem, r.Rid)
	return nil
}

func main() {
	if runtime.GOOS != "linux" && runtime.GOOS != "windows" {
		fmt.Fprintln(os.Stderr, "HCB Agent 仅支持 Linux 和 Windows")
		os.Exit(1)
	}
	if err := run(os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
