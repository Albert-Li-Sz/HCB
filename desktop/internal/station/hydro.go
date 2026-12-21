// Package station owns pairing, printing and recovery. No credentials or
// contestant source files cross the snapshot returned to the WebView.
package station

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"strings"
	"time"

	"github.com/Albert-Li-Sz/HCB/print-client/engine"
	"github.com/zalando/go-keyring"
)

const Version = "HCB Desktop/0.8.0-rc.1"

var revoked = errors.New("打印授权已失效，请在 Desktop 的打印机管理中重新接入")
var offline = errors.New("暂时无法连接 Hydro，后台将自动重试")
var rejected = errors.New("Hydro 拒绝了这次操作")
var invalid = errors.New("Hydro 响应不符合桌面打印协议")
var vaultError = errors.New("无法访问系统凭据库，请检查登录会话及凭据库权限")

type Vault interface {
	Load() (engine.Connection, error)
	Save(engine.Connection) error
	Delete() error
}
type Keyring struct{}

const keyringName = "org.hcb.desktop"
const keyringAccount = "print-station"

func (Keyring) Load() (engine.Connection, error) {
	v, err := keyring.Get(keyringName, keyringAccount)
	if errors.Is(err, keyring.ErrNotFound) {
		return engine.Connection{}, nil
	}
	var c engine.Connection
	if err != nil || json.Unmarshal([]byte(v), &c) != nil || !allowed(c) {
		return engine.Connection{}, vaultError
	}
	return c, nil
}
func (Keyring) Save(c engine.Connection) error {
	b, _ := json.Marshal(c)
	if keyring.Set(keyringName, keyringAccount, string(b)) != nil {
		return vaultError
	}
	return nil
}
func (Keyring) Delete() error {
	if err := keyring.Delete(keyringName, keyringAccount); err != nil && !errors.Is(err, keyring.ErrNotFound) {
		return vaultError
	}
	return nil
}

type heart struct {
	Name        string                       `json:"name"`
	Enabled     bool                         `json:"enabled"`
	PollMS      int                          `json:"pollMs"`
	Guard       int                          `json:"guardVersion"`
	Preferences map[string]engine.Preference `json:"preferences"`
	Prefixes    []string                     `json:"seatPrefixes"`
	Contests    []string                     `json:"contests"`
}
type hydro struct {
	conn   engine.Connection
	client *http.Client
}

func allowed(c engine.Connection) bool {
	u, err := url.Parse(c.URL)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || strings.Contains(c.URL, "#") || c.ID == "" || strings.ContainsAny(c.ID, "/?#") || c.Token == "" {
		return false
	}
	return u.Scheme == "https" || u.Scheme == "http"
}
func newHydro(c engine.Connection) *hydro {
	return &hydro{conn: c, client: &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}
func parsePair(raw string) (engine.Connection, error) {
	raw = strings.TrimSpace(raw)
	if len(raw) > 8192 || !strings.HasPrefix(raw, "hcb-pair:") {
		return engine.Connection{}, errors.New("请从打印服务器管理页复制 hcb-pair: 开头的配对码")
	}
	c, err := engine.ParseCode("hydro-print:" + strings.TrimPrefix(raw, "hcb-pair:"))
	if err != nil || !allowed(c) {
		return engine.Connection{}, errors.New("配对码格式有误，请使用 HTTP 或 HTTPS 站点生成的完整配对码")
	}
	return c, nil
}

// PairTarget identifies the destination before any network call. The UI never
// needs the decoded token or the server's full path.
func PairTarget(raw string) (View, error) {
	c, err := parsePair(raw)
	if err != nil {
		return View{}, err
	}
	u, _ := url.Parse(c.URL)
	return View{Host: u.Host, PlainHTTP: u.Scheme == "http"}, nil
}

func exchange(ctx context.Context, raw string) (*hydro, error) {
	c, err := parsePair(raw)
	if err != nil {
		return nil, err
	}
	h := newHydro(c)
	var reply struct{ Token string }
	if err = h.post(ctx, "pair", struct{}{}, &reply); err != nil {
		return nil, err
	}
	if reply.Token == "" {
		return nil, invalid
	}
	h.conn.Token = reply.Token
	return h, nil
}
func (h *hydro) post(ctx context.Context, action string, input, output any) error {
	data, err := json.Marshal(input)
	if err != nil {
		return invalid
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, fmt.Sprintf("%s/xcpcio-print/%s/%s", h.conn.URL, h.conn.ID, action), bytes.NewReader(data))
	if err != nil {
		return invalid
	}
	req.Header.Set("Authorization", "Bearer "+h.conn.Token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", Version)
	res, err := h.client.Do(req)
	if err != nil {
		return offline
	}
	defer res.Body.Close()
	switch {
	case res.StatusCode == 401:
		return revoked
	case res.StatusCode == 429 || res.StatusCode >= 500:
		return offline
	case res.StatusCode != http.StatusOK:
		return rejected
	}
	data, err = io.ReadAll(io.LimitReader(res.Body, 64<<20))
	if err != nil {
		return offline
	}
	if json.Unmarshal(data, output) != nil {
		return invalid
	}
	return nil
}
func (h *hydro) ok(ctx context.Context, action string, body any) error {
	var r struct{ OK bool }
	if err := h.post(ctx, action, body, &r); err != nil {
		return err
	}
	if !r.OK {
		return invalid
	}
	return nil
}
func (h *hydro) beat(ctx context.Context, ps []engine.SysPrinter, paused bool) (heart, error) {
	host, _ := os.Hostname()
	advertised := append([]engine.SysPrinter{}, ps...)
	if paused {
		for i := range advertised {
			advertised[i].Status = "paused"
		}
	}
	var r heart
	err := h.post(ctx, "heartbeat", map[string]any{"host": host, "version": Version, "os": runtime.GOOS + "/" + runtime.GOARCH, "printers": advertised, "capabilities": []string{"receipt", "guard-v1"}}, &r)
	if err == nil && (r.Guard != 1 || r.Preferences == nil) {
		err = errors.New("服务端缺少开印保护，请升级 HCB 插件")
	}
	return r, err
}
