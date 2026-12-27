package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

const roomHandoffEnv = "HCB_ROOM_HANDOFF"
const roomHandoffTimeout = 5 * time.Second
const roomHandoffMaxReceipt = 2048

var roomHandoffSessionPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)

type roomHandoffScope struct {
	Site            string `json:"site"`
	Contest         string `json:"contest"`
	Device          string `json:"device"`
	Seat            string `json:"seat"`
	BindingRevision string `json:"bindingRevision"`
}

type roomHandoffRequest struct {
	roomHandoffScope
	Version   int    `json:"version"`
	Action    string `json:"action"`
	Operation string `json:"operation"`
	Attempt   string `json:"attempt"`
	ExpiresAt int64  `json:"expiresAt"`
	EntryURL  string `json:"entryUrl"`
}

type roomHandoffReceipt struct {
	Version        int    `json:"version"`
	Operation      string `json:"operation"`
	Attempt        string `json:"attempt"`
	State          string `json:"state"`
	WaitingSession string `json:"waitingSession"`
	ContestSession string `json:"contestSession"`
}

type roomHandoff func(context.Context, roomHandoffRequest) error

func configuredRoomHandoff(explicitSite, explicitContest, site string) (roomHandoff, error) {
	setting, enabled := os.LookupEnv(roomHandoffEnv)
	if !enabled {
		return nil, nil
	}
	parsed, err := url.Parse(site)
	if err != nil || explicitSite == "" || explicitContest == "" || parsed.Scheme != "https" {
		return nil, errors.New("受管交接需要显式指定 HTTPS 比赛站点和比赛编号")
	}
	executable, err := roomHandoffExecutable(setting)
	if err != nil {
		return nil, err
	}
	return func(ctx context.Context, request roomHandoffRequest) error {
		return runRoomHandoff(ctx, executable, request)
	}, nil
}

func roomHandoffExecutable(setting string) (string, error) {
	if runtime.GOOS != "linux" && runtime.GOOS != "windows" {
		return "", errors.New("校方机房交接仅面向 Linux 和 Windows 受管工作站")
	}
	if !filepath.IsAbs(setting) || !localRoomHandoffPath(setting) {
		return "", errors.New("请为 HCB_ROOM_HANDOFF 指定本机校方交接程序的绝对路径")
	}
	resolved, err := filepath.EvalSymlinks(setting)
	if err != nil || !localRoomHandoffPath(resolved) {
		return "", errors.New("本机校方交接程序不可用")
	}
	file, err := os.Stat(resolved)
	if err != nil || !file.Mode().IsRegular() {
		return "", errors.New("本机校方交接程序不可用")
	}
	if !trustedRoomHandoffFile(resolved, file) {
		return "", errors.New("本机校方交接程序须可执行，由校方维护且以当前用户权限运行")
	}
	return resolved, nil
}

func (scope roomHandoffScope) request(entryURL string) (roomHandoffRequest, error) {
	if !contestIDPattern.MatchString(scope.Contest) || !roomShortIDPattern.MatchString(scope.Device) ||
		!roomSeatPattern.MatchString(scope.Seat) || !roomSecretPattern.MatchString(scope.BindingRevision) {
		return roomHandoffRequest{}, errors.New("无法核对机位绑定代次，请联系技术组")
	}
	attempt, err := newRoomSecret()
	if err != nil {
		return roomHandoffRequest{}, errors.New("无法生成本机交接请求，请联系技术组")
	}
	// This stable key lets the school adapter reconcile repeated requests for the
	// same binding while requiring a fresh receipt for every invocation.
	scopeJSON, _ := json.Marshal(scope)
	return roomHandoffRequest{roomHandoffScope: scope, Version: 1, Action: "open-contest-session",
		Operation: roomDigest(string(scopeJSON)), Attempt: attempt, EntryURL: entryURL}, nil
}

func runRoomHandoff(ctx context.Context, executable string, request roomHandoffRequest) error {
	ctx, cancel := context.WithTimeout(ctx, roomHandoffTimeout)
	defer cancel()
	deadline, _ := ctx.Deadline()
	request.ExpiresAt = deadline.UnixMilli()
	input, err := json.Marshal(request)
	if err != nil {
		return errors.New("无法编码本机交接请求")
	}
	cmd := exec.CommandContext(ctx, executable)
	cmd.Dir = filepath.Dir(executable)
	cmd.Stdin = bytes.NewReader(append(input, '\n'))
	var output roomHandoffOutput
	cmd.Stdout = &output
	// A helper may delegate to a service. An inherited output handle must not
	// let that service keep the waiting Agent blocked after the helper exits.
	cmd.WaitDelay = 250 * time.Millisecond
	if err := cmd.Run(); err != nil || ctx.Err() != nil {
		return errors.New("校方交接程序失败或超时，请联系技术组核对实际会话")
	}
	if !validRoomHandoffReceipt(output.buffer.Bytes(), request) {
		return errors.New("未收到有效的校方比赛会话回执，请联系技术组")
	}
	return nil
}

type roomHandoffOutput struct{ buffer bytes.Buffer }

func (output *roomHandoffOutput) Write(data []byte) (int, error) {
	if output.buffer.Len()+len(data) > roomHandoffMaxReceipt {
		return 0, errors.New("校方交接回执过长")
	}
	return output.buffer.Write(data)
}

func validRoomHandoffReceipt(data []byte, request roomHandoffRequest) bool {
	decoder := json.NewDecoder(bytes.NewReader(data))
	first, err := decoder.Token()
	if err != nil || first != json.Delim('{') {
		return false
	}
	var receipt roomHandoffReceipt
	fields := map[string]any{"version": &receipt.Version, "operation": &receipt.Operation, "attempt": &receipt.Attempt,
		"state": &receipt.State, "waitingSession": &receipt.WaitingSession, "contestSession": &receipt.ContestSession}
	for decoder.More() {
		token, err := decoder.Token()
		field, ok := token.(string)
		if err != nil || !ok || fields[field] == nil || decoder.Decode(fields[field]) != nil {
			return false
		}
		delete(fields, field)
	}
	last, err := decoder.Token()
	return err == nil && last == json.Delim('}') && len(fields) == 0 && decoder.Decode(new(any)) == io.EOF &&
		receipt.Version == request.Version && receipt.Operation == request.Operation && receipt.Attempt == request.Attempt &&
		receipt.State == "contest-session-opened" && !strings.EqualFold(receipt.WaitingSession, receipt.ContestSession) &&
		roomHandoffSessionPattern.MatchString(receipt.WaitingSession) && roomHandoffSessionPattern.MatchString(receipt.ContestSession)
}
