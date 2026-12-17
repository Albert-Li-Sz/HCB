package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
)

type destination struct {
	Kind     string `json:"kind"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Region   string `json:"region"`
	Root     string `json:"root"`
	User     string `json:"user"`
	Password string `json:"password,omitempty"`
}

var hostPattern = regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$")

func (d destination) validate() error {
	for _, field := range []string{d.Host, d.Region, d.Root, d.User, d.Password} {
		if strings.IndexFunc(field, unicode.IsControl) >= 0 || len(field) > 1024 || strings.TrimSpace(field) != field {
			return errors.New("请检查输入内容，不能包含控制字符或首尾空格")
		}
	}
	if d.Root == "" || d.User == "" || d.Password == "" || strings.ContainsAny(d.Root, ":\\#?*[]") {
		return errors.New("请填写目录、账号和密钥")
	}
	for _, part := range strings.Split(d.Root, "/") {
		if part == "" || part == "." || part == ".." {
			return errors.New("目录必须为相对路径，例如 bucket/hcb")
		}
	}
	switch d.Kind {
	case "s3":
		if d.Host != "" {
			u, err := url.Parse(d.Host)
			if err != nil || u.Scheme != "https" || u.User != nil || !hostPattern.MatchString(u.Hostname()) || u.RawQuery != "" || u.Fragment != "" || u.Path != "" {
				return errors.New("S3 服务地址应为 HTTPS 站点，使用 AWS 可留空")
			}
		}
	case "ftp", "ftps", "smb":
		if !hostPattern.MatchString(d.Host) || d.Port < 1 || d.Port > 65535 {
			return errors.New("请检查主机名及端口")
		}
	default:
		return errors.New("请选择 S3、FTP、FTPS 或 SMB")
	}
	return nil
}

func (s *storage) managedFile() string { return filepath.Join(s.dir, ".hcb-remote.conf") }
func (s *storage) target() string {
	if d := s.managed.Load(); d != nil {
		return "hcb:" + d.Root
	}
	return s.remote
}
func (s *storage) publicDestination() destination {
	if d := s.managed.Load(); d != nil {
		return *d
	}
	if s.remote != "" {
		return destination{Kind: "external"}
	}
	return destination{}
}
func (s *storage) loadDestination() error {
	data, err := os.ReadFile(s.managedFile())
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	header, _, ok := strings.Cut(string(data), "\n")
	var d destination
	if !ok || !strings.HasPrefix(header, "# ") || json.Unmarshal([]byte(header[2:]), &d) != nil || d.Password != "" || d.Kind == "" || d.Root == "" || s.remote != "" {
		return errors.New("invalid or conflicting HCB remote configuration")
	}
	s.managed.Store(&d)
	return nil
}
func (s *storage) configBytes(ctx context.Context, d destination) ([]byte, error) {
	password := d.Password
	d.Password = ""
	public, _ := json.Marshal(d)
	var conf bytes.Buffer
	fmt.Fprintf(&conf, "# %s\n[hcb]\n", public)
	if d.Kind == "s3" {
		provider := "AWS"
		if d.Host != "" {
			provider = "Other"
		}
		fmt.Fprintf(&conf, "type = s3\nprovider = %s\naccess_key_id = %s\nsecret_access_key = %s\nendpoint = %s\nregion = %s\n", provider, d.User, password, d.Host, d.Region)
	} else {
		cmd := exec.CommandContext(ctx, s.tool, "obscure", "-")
		cmd.Stdin = strings.NewReader(password)
		out, e := cmd.Output()
		if e != nil {
			return nil, errors.New("无法准备凭据，请检查 rclone")
		}
		kind := d.Kind
		if kind == "ftps" {
			kind = "ftp"
			conf.WriteString("explicit_tls = true\n")
		}
		fmt.Fprintf(&conf, "type = %s\nhost = %s\nport = %d\nuser = %s\npass = %s\n", kind, d.Host, d.Port, d.User, strings.TrimSpace(string(out)))
	}
	return conf.Bytes(), nil
}

func (s *storage) configure(ctx context.Context, d destination, save bool) error {
	if !s.configuring.CompareAndSwap(false, true) {
		return errors.New("正在检查其他存储设置")
	}
	defer s.configuring.Store(false)
	if s.remote != "" {
		return errors.New("当前远端由安装配置管理，请勿混用两种配置")
	}
	if err := d.validate(); err != nil {
		return err
	}
	previous := s.publicDestination()
	// Never orphan deletion jobs or redirect an existing object's recovery to a new destination.
	if save && previous.Kind != "" && (d.Kind != previous.Kind || d.Host != previous.Host || d.Root != previous.Root || d.Port != previous.Port || d.Region != previous.Region) {
		return errors.New("已有远端关联，请在原目标更新凭据，迁移前需保留历史副本")
	}
	c, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	data, err := s.configBytes(c, d)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp("", "hcb-*.conf")
	if err != nil {
		return errors.New("临时配置不可用")
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(data)
	closeErr := tmp.Close()
	if err != nil || closeErr != nil {
		return errors.New("无法写入临时配置")
	}
	cmd := exec.CommandContext(c, s.tool, "--config", tmp.Name(), "lsf", "hcb:"+d.Root, "--max-depth", "1", "--retries", "1", "--low-level-retries", "1", "--timeout", "10s")
	if cmd.Run() != nil {
		return errors.New("目录读取失败，请检查地址、路径、账号及网络")
	}
	if !save {
		return nil
	}
	if atomicFile(s.managedFile(), func(w io.Writer) error { _, e := w.Write(data); return e }) != nil {
		return errors.New("配置写入失败")
	}
	d.Password = ""
	s.managed.Store(&d)
	if previous.Kind == "" {
		select {
		case s.rescan <- struct{}{}:
		default:
		}
	}
	return nil
}
