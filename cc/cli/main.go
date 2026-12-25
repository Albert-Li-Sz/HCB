// submit and hcb-print only speak to the current user's running HCB CC.
package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const help = "submit info | submit status [回执号] | submit A.cpp [--problem A] [--lang 语言] | submit print 文件 | hcb-print 文件 | hcb-print --status 打印回执号"

var unavailable = errors.New("请先在本机 CC 入场，确认本场已开放命令行")
var label = regexp.MustCompile("^[A-Z]+$")

type endpoint struct {
	Key  string
	Port int
}
type response struct {
	Error, Title, Team, Stage, State, Rid, Reason, Lang, TaskID, TaskStatus string
	Problems                                                                []string
	Cli                                                                     struct{ Submit, Print bool }
	Records                                                                 []struct{ Rid, Problem, Language, Text string }
	Queued                                                                  bool
}

func endpointFile() string {
	if runtime.GOOS == "windows" {
		return filepath.Join(os.Getenv("LOCALAPPDATA"), "HCB CC", "command.json")
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".config", "hcb-cc", "command.json")
}

// Use the same checks on the opened descriptor for the bridge and user files.
// In particular, never send the bridge credentials as source or print content.
func readLocalFile(path string, bridge bool) ([]byte, error) {
	const limit = 1 << 20
	max := int64(limit)
	if bridge {
		dir, err := os.Lstat(filepath.Dir(path))
		if err != nil || !filepath.IsAbs(path) || !dir.IsDir() || (runtime.GOOS != "windows" && dir.Mode().Perm()&0022 != 0) {
			return nil, unavailable
		}
		max = 1024
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, errors.New("无法读取文件，请核对路径和权限")
	}
	if !info.Mode().IsRegular() || info.Size() > max {
		return nil, errors.New("只能读取不超过 1 MiB 的普通文本文件")
	}
	if bridge {
		if runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
			return nil, unavailable
		}
	} else if ep, err := os.Stat(endpointFile()); err == nil && os.SameFile(info, ep) {
		return nil, errors.New("不能提交或打印 CC 的本机会话文件")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, errors.New("无法读取文件，请核对路径和权限")
	}
	defer f.Close()
	unchanged := func(current os.FileInfo, err error) bool {
		return err == nil && os.SameFile(info, current) && current.Mode() == info.Mode() &&
			current.Size() == info.Size() && current.ModTime().Equal(info.ModTime())
	}
	changed := errors.New("文件已改变，请重新核对")
	if !unchanged(f.Stat()) {
		return nil, changed
	}
	data, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil || int64(len(data)) != info.Size() || !unchanged(f.Stat()) || !unchanged(os.Lstat(path)) {
		return nil, changed
	}
	return data, nil
}

func parse(args []string) (map[string]string, error) {
	if len(args) == 0 {
		return nil, errors.New(help)
	}
	req := map[string]string{}
	switch args[0] {
	case "info":
		if len(args) != 1 {
			return nil, errors.New(help)
		}
		req["action"] = "cliInfo"
		return req, nil
	case "status":
		if len(args) == 1 {
			req["action"] = "history"
			return req, nil
		}
		if len(args) != 2 || len(args[1]) != 32 {
			return nil, errors.New(help)
		}
		if _, err := hex.DecodeString(args[1]); err != nil {
			return nil, errors.New("无效回执号")
		}
		req["action"] = "receipt"
		req["nonce"] = strings.ToLower(args[1])
		return req, nil
	}
	printing := args[0] == "print"
	if printing {
		if len(args) == 3 && args[1] == "--status" {
			if _, err := hex.DecodeString(args[2]); len(args[2]) != 32 || err != nil {
				return nil, errors.New("无效的打印回执号")
			}
			req["action"] = "printStatus"
			req["nonce"] = strings.ToLower(args[2])
			return req, nil
		}
		if len(args) != 2 {
			return nil, errors.New(help)
		}
		args = args[1:]
	}
	filename := args[0]
	if strings.HasPrefix(filename, "-") {
		return nil, errors.New(help)
	}
	base := filepath.Base(filename)
	if printing {
		req["action"] = "print"
		req["filename"] = base
	} else {
		ext := filepath.Ext(base)
		req["action"] = "submit"
		req["problem"] = strings.ToUpper(strings.TrimSuffix(base, ext))
		req["ext"] = strings.ToLower(strings.TrimPrefix(ext, "."))
		for i := 1; i < len(args); i += 2 {
			if i+1 == len(args) || args[i+1] == "" {
				return nil, errors.New(help)
			}
			switch args[i] {
			case "--lang":
				req["lang"] = args[i+1]
			case "--problem":
				req["problem"] = strings.ToUpper(args[i+1])
			default:
				return nil, errors.New(help)
			}
		}
		if !label.MatchString(req["problem"]) {
			return nil, errors.New("请用 --problem 指定题号，例如 --problem A")
		}
	}
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	req["nonce"] = hex.EncodeToString(nonce)
	data, err := readLocalFile(filename, false)
	if err != nil {
		return nil, err
	}
	if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 || len(bytes.TrimSpace(data)) == 0 {
		return nil, errors.New("文件必须是非空 UTF-8 文本，且不超过 1 MiB")
	}
	req["code"] = string(data)
	return req, nil
}

func command(ep endpoint, req map[string]string) (response, error) {
	var res response
	key, err := hex.DecodeString(ep.Key)
	if err != nil || len(key) != 32 || ep.Port < 1 || ep.Port > 65535 {
		return res, unavailable
	}
	msg, err := json.Marshal(req)
	if err != nil || len(msg) > 2<<20 {
		return res, errors.New("命令内容过大")
	}
	conn, err := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", ep.Port), 2*time.Second)
	if err != nil {
		return res, unavailable
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	challenge := make([]byte, 32)
	if _, err = rand.Read(challenge); err != nil {
		return res, err
	}
	if _, err = conn.Write(challenge); err != nil {
		return res, unavailable
	}
	reply := make([]byte, 64)
	if _, err = io.ReadFull(conn, reply); err != nil {
		return res, unavailable
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte("cc-server"))
	mac.Write(challenge)
	mac.Write(reply[:32])
	if !hmac.Equal(reply[32:], mac.Sum(nil)) {
		return res, unavailable
	}
	mac.Reset()
	mac.Write([]byte("cc-command"))
	mac.Write(reply[:32])
	mac.Write(msg)
	packet := binary.BigEndian.AppendUint32(mac.Sum(nil), uint32(len(msg)))
	conn.SetDeadline(time.Now().Add(35 * time.Second))
	if _, err = conn.Write(append(packet, msg...)); err == nil {
		err = json.NewDecoder(io.LimitReader(conn, 1<<20)).Decode(&res)
	}
	if err != nil {
		return res, errors.New("未能核对回执，请先查看提交记录或打印队列，勿重复发送")
	}
	if res.Error != "" {
		return res, errors.New(clean(res.Error))
	}
	return res, nil
}

func clean(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, s)
}

func printStatus(state string) string {
	switch state {
	case "pending":
		return "等待打印"
	case "printing", "processing":
		return "正在打印"
	case "printed", "done":
		return "已打印"
	case "failed":
		return "打印失败，请联系打印员核对"
	case "canceled":
		return "已取消，请联系打印员核对"
	}
	return "状态待核对"
}

func run(args []string) error {
	req, err := parse(args)
	if err != nil {
		return err
	}
	data, err := readLocalFile(endpointFile(), true)
	var ep endpoint
	if err != nil || json.Unmarshal(data, &ep) != nil {
		return unavailable
	}
	if req["action"] == "submit" {
		fmt.Println("核对本次提交请用 submit status", req["nonce"])
	} else if req["action"] == "print" {
		fmt.Println("核对本次打印请用 hcb-print --status", req["nonce"])
	}
	res, err := command(ep, req)
	if err != nil {
		return err
	}
	if res.Team != "" {
		fmt.Printf("%s · %s\n", clean(res.Title), clean(res.Team))
	}
	switch req["action"] {
	case "cliInfo":
		fmt.Printf("%s · %s\n", clean(res.Stage), clean(strings.Join(res.Problems, " ")))
		enabled := map[bool]string{true: "已开放", false: "未开放"}
		fmt.Printf("命令行交题 %s · 命令行打印 %s\n", enabled[res.Cli.Submit], enabled[res.Cli.Print])
	case "history":
		if len(res.Records) == 0 {
			fmt.Println("暂无可见记录")
		}
		for _, r := range res.Records {
			fmt.Println(clean(r.Rid), clean(r.Problem), clean(r.Language), clean(r.Text))
		}
	case "print", "printStatus":
		if !res.Queued || res.TaskID == "" {
			if res.State == "unknown" {
				return errors.New("本次未查到打印回执，请与打印员核对后再申请")
			}
			return errors.New("打印尚未确认，请按原回执查收，勿重复发送")
		}
		if req["action"] == "printStatus" {
			fmt.Println("打印任务号", clean(res.TaskID), printStatus(res.TaskStatus))
		} else {
			fmt.Println("已加入打印队列", clean(req["filename"]), clean(res.TaskID))
		}
	default:
		if res.State == "received" {
			fmt.Println("Hydro 已收到", clean(req["problem"]), clean(res.Lang), clean(res.Rid))
			return nil
		}
		if res.State == "rejected" {
			return errors.New("提交被拒绝 " + clean(res.Reason))
		}
		return errors.New("收件尚未确认，请用 submit status 加回执号核对")
	}
	return nil
}
func main() {
	args := os.Args[1:]
	if len(args) == 0 || (len(args) == 1 && args[0] == "--help") {
		fmt.Println(help)
		return
	}
	if strings.EqualFold(strings.TrimSuffix(filepath.Base(os.Args[0]), ".exe"), "hcb-print") {
		args = append([]string{"print"}, args...)
	}
	if err := run(args); err != nil {
		fmt.Fprintln(os.Stderr, clean(err.Error()))
		os.Exit(1)
	}
}
