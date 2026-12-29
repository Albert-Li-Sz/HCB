package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/url"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"
)

var printReceiptPattern = regexp.MustCompile(`^[a-f0-9]{24}-[a-f0-9]{32}$`)
var contestIDPattern = regexp.MustCompile(`^[a-f0-9]{24}$`)

type printOutcome struct {
	Receipt, State, TaskStatus, Filename, Team, Seat string
	Queued                                           bool
}

func printText(value string) string {
	return strings.Map(func(ch rune) rune {
		if unicode.IsControl(ch) {
			return -1
		}
		return ch
	}, value)
}

func runPrint(api *apiClient, o options, out io.Writer) error {
	var result printOutcome
	if o.action == "print-status" {
		if err := api.requestQuery("print-status", url.Values{"receipt": {o.receipt}}, nil, &result); err != nil {
			return err
		}
		var status string
		switch result.State {
		case "unknown":
			status = "暂未查到，请稍后查询或联系工作人员"
		case "pending":
			status = "正在确认入队，请稍后查询"
		case "queued":
			switch result.TaskStatus {
			case "pending":
				status = "已入队，等待打印"
			case "printing":
				status = "正在打印"
			case "printed":
				status = "打印服务已报告完成"
			case "failed":
				status = "打印失败，请联系工作人员"
			default:
				status = "已入队，等待状态回报"
			}
		default:
			return errors.New("服务器未返回有效的打印状态")
		}
		_, err := fmt.Fprintf(out, "%s  %s\n", o.receipt, status)
		return err
	}

	code, err := sourceFile(o.file)
	if err != nil {
		return err
	}
	var i info
	if err = api.request("print-info", "", nil, &i); err != nil {
		return err
	}
	selected, err := i.choose(o.tid)
	if err != nil {
		return err
	}
	if !contestIDPattern.MatchString(selected.Tid) || !selected.CanPrint {
		return errors.New("服务器未确认本场打印权限")
	}
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return err
	}
	identifier := hex.EncodeToString(nonce[:])
	receipt := selected.Tid + "-" + identifier
	// Emit the receipt before sending the job, including for a request whose response is lost.
	if _, err := fmt.Fprintf(out, "打印回执：%s\n", receipt); err != nil {
		return err
	}
	data := map[string]string{"tid": selected.Tid, "nonce": identifier, "filename": filepath.Base(o.file), "code": code}
	if err := api.request("print", "", data, &result); err != nil {
		return fmt.Errorf("%w。请先用 printfile status %s 查收", err, receipt)
	}
	if result.Receipt != receipt || !result.Queued {
		return fmt.Errorf("打印队列尚未确认，请先用 printfile status %s 查收", receipt)
	}
	seat := printText(result.Seat)
	if seat == "" {
		seat = "未分配"
	}
	_, err = fmt.Fprintf(out, "已加入打印队列：%s\n队伍：%s · 座位：%s\n", printText(result.Filename), printText(result.Team), seat)
	return err
}
