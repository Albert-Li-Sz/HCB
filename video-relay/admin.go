package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

//go:embed admin.html
var panelHTML []byte

//go:embed admin.css
var panelCSS []byte

//go:embed admin.js
var panelJS []byte

type authorization struct {
	proof, grant string
	until        time.Time
}
type panel struct {
	mu                          sync.Mutex
	consumed, returns, sessions map[string]authorization
	challengeKey                []byte
	logins                      loginWindow
	enabled                     atomic.Bool
	speed                       atomic.Bool
	base                        string
	path                        string
	origin                      string
	metrics                     sampler
}

var hexSecret = regexp.MustCompile("^[a-f0-9]{64}$")

func secret() string {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}
func (s *server) initPanel(base string) error {
	base = strings.TrimRight(base, "/")
	if base == "" {
		return nil
	}
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || adminLink(s.origin) == "" {
		return errors.New("invalid HTTPS management URL")
	}
	a := &s.panel
	a.base = base
	a.path = u.Path + "/admin/"
	a.origin = u.Scheme + "://" + u.Host
	a.consumed = map[string]authorization{}
	a.challengeKey = []byte(secret())
	a.returns = map[string]authorization{}
	a.sessions = map[string]authorization{}
	b, _ := os.ReadFile(filepath.Join(s.dir, ".paired"))
	a.enabled.Store(string(b) == s.pairSignature())
	return nil
}
func (s *server) pairSignature() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(s.panel.base+"\n"+s.origin+"\n"+string(s.key))))
}

// A successful authenticated status request also upgrades existing paired nodes.
func (s *server) activate() error {
	a := &s.panel
	if a.base == "" || a.enabled.Load() {
		return nil
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.enabled.Load() {
		return nil
	}
	if err := atomicFile(filepath.Join(s.dir, ".paired"), func(w io.Writer) error { _, err := io.WriteString(w, s.pairSignature()); return err }); err != nil {
		return err
	}
	a.enabled.Store(true)
	return nil
}
func (a *panel) prune() {
	now := time.Now()
	for _, m := range []map[string]authorization{a.consumed, a.returns, a.sessions} {
		for k, v := range m {
			if !now.Before(v.until) {
				delete(m, k)
			}
		}
	}
}
func (a *panel) cookie(w http.ResponseWriter, name, value string, seconds int) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: value, Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode, Path: a.path, MaxAge: seconds})
}
func cookieValue(r *http.Request, name string) string {
	if c, e := r.Cookie(name); e == nil {
		return c.Value
	}
	return ""
}
func (s *server) login(w http.ResponseWriter, r *http.Request) {
	a := &s.panel
	a.mu.Lock()
	defer a.mu.Unlock()
	now := time.Now()
	if !a.logins.admit(sourceAddress(r, s.proxies), now) {
		if session, ok := a.sessions[cookieValue(r, "hcb_admin")]; ok && session.until.After(now) {
			http.Redirect(w, r, a.base+"/admin/", 303)
			return
		}
		w.Header().Set("Retry-After", "60")
		bad(w, 429, "请稍后登录")
		return
	}
	a.prune()
	state, proof := a.challenge(now)
	a.cookie(w, "hcb_challenge", proof, 300)
	id := fmt.Sprintf("%x", sha256.Sum256([]byte(a.base)))[:24]
	http.Redirect(w, r, adminLink(s.origin)+"?authorize="+id+"&state="+state, 303)
}
func (a *panel) authorize(w http.ResponseWriter, d *json.Decoder) {
	var v struct{ State, Grant string }
	if !a.enabled.Load() || d.Decode(&v) != nil || !hexSecret.MatchString(v.State) || !hexSecret.MatchString(v.Grant) {
		bad(w, 403, "invalid authorization")
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.prune()
	now := time.Now()
	until, ok := a.validState(v.State, now)
	if _, used := a.consumed[v.State]; !ok || used {
		bad(w, 403, "expired authorization")
		return
	}
	if len(a.consumed) >= 1024 || len(a.returns) >= 512 {
		bad(w, 429, "请稍后登录")
		return
	}
	a.consumed[v.State] = authorization{until: until}
	code := secret()
	a.returns[code] = authorization{a.loginMAC("browser", v.State), v.Grant, now.Add(time.Minute)}
	respond(w, 200, map[string]string{"code": code})
}
func (a *panel) callback(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.prune()
	code := r.URL.Query().Get("code")
	session, ok := a.returns[code]
	if !ok || session.proof != cookieValue(r, "hcb_challenge") || len(a.sessions) >= 512 {
		bad(w, 403, "授权已失效，请从节点管理页重新登录")
		return
	}
	delete(a.returns, code)
	id := secret()
	session.until = time.Now().Add(15 * time.Minute)
	delete(a.sessions, cookieValue(r, "hcb_admin"))
	a.sessions[id] = session
	a.cookie(w, "hcb_challenge", "", -1)
	a.cookie(w, "hcb_admin", id, 900)
	http.Redirect(w, r, a.base+"/admin/", 303)
}

var hydroClient = &http.Client{Timeout: 90 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

type panelRequest struct {
	Action       string      `json:"action"`
	Key          string      `json:"key,omitempty"`
	Cursor       string      `json:"cursor,omitempty"`
	Confirmation string      `json:"confirmation,omitempty"`
	Storage      destination `json:"storage,omitempty"`
}

func (s *server) hydro(ctx context.Context, grant string, q panelRequest) (json.RawMessage, int) {
	// Never forward the browser's headers, storage credentials, or a user-supplied destination.
	body, _ := json.Marshal(map[string]string{"action": q.Action, "key": q.Key, "cursor": q.Cursor, "confirmation": q.Confirmation})
	req, err := http.NewRequestWithContext(ctx, "POST", s.origin+"/hcb-relay/session", bytes.NewReader(body))
	if err != nil {
		return nil, 502
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-HCB-Relay-Grant", grant)
	res, err := hydroClient.Do(req)
	if err != nil {
		return nil, 502
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil || !json.Valid(b) || res.StatusCode >= 300 && res.StatusCode < 400 {
		return nil, 502
	}
	return b, res.StatusCode
}
func (s *server) checkAdmin(w http.ResponseWriter, r *http.Request, grant string) bool {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	result, status := s.hydro(ctx, grant, panelRequest{Action: "verify"})
	var verified struct{ OK bool }
	if status == 200 && json.Unmarshal(result, &verified) == nil && verified.OK {
		return true
	}
	if status == 403 || status == 401 {
		bad(w, 403, "Hydro 授权已失效")
	} else {
		bad(w, 502, "无法通过 Hydro 验证管理员权限")
	}
	return false
}

func (s *server) servePanel(w http.ResponseWriter, r *http.Request) {
	a := &s.panel
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'")
	if !a.enabled.Load() {
		http.NotFound(w, r)
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/admin/")
	if r.Method == "GET" {
		switch path {
		case "login":
			s.login(w, r)
			return
		case "callback":
			a.callback(w, r)
			return
		}
	}
	id := cookieValue(r, "hcb_admin")
	a.mu.Lock()
	session := a.sessions[id]
	a.mu.Unlock()
	if !time.Now().Before(session.until) {
		if r.Method == "GET" && path == "" {
			http.Redirect(w, r, a.base+"/admin/login", 303)
			return
		}
		bad(w, 401, "登录已过期，请重新授权")
		return
	}
	if r.Method == "GET" {
		switch path {
		case "":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write(panelHTML)
		case "admin.js":
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			_, _ = w.Write(panelJS)
		case "admin.css":
			w.Header().Set("Content-Type", "text/css")
			_, _ = w.Write(panelCSS)
		default:
			http.NotFound(w, r)
		}
		return
	}
	if r.Method != "POST" || r.Header.Get("Origin") != a.origin || r.Header.Get("X-HCB-Admin") != "1" {
		bad(w, 403, "请求来源不匹配")
		return
	}
	if path == "speed" {
		if s.checkAdmin(w, r, session.grant) {
			a.testSpeed(w, r)
		}
		return
	}
	var q panelRequest
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	d.DisallowUnknownFields()
	if path != "api" || d.Decode(&q) != nil {
		bad(w, 400, "请求格式错误")
		return
	}
	switch q.Action {
	case "logout":
		a.mu.Lock()
		delete(a.sessions, id)
		a.mu.Unlock()
		a.cookie(w, "hcb_admin", "", -1)
		// Local logout always wins, even if Hydro is temporarily unavailable.
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		s.hydro(ctx, session.grant, q)
		respond(w, 200, true)
		return
	case "recordings", "files", "preview", "cleanup":
		result, status := s.hydro(r.Context(), session.grant, q)
		if result == nil {
			bad(w, 502, "无法连接 Hydro，请检查节点到 Hydro 的网络")
			return
		}
		respond(w, status, result)
		return
	case "metrics", "token", "test", "save", "diagnose":
		if !s.checkAdmin(w, r, session.grant) {
			return
		}
	default:
		bad(w, 400, "未知操作")
		return
	}
	switch q.Action {
	case "metrics":
		data, err := s.snapshot()
		if err != nil {
			bad(w, 503, "系统采样失败，请稍后重试")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(data)
	case "token":
		token, err := newPairing(time.Now())
		if err != nil {
			bad(w, 503, "生成失败，请检查节点地址")
			return
		}
		respond(w, 200, map[string]string{"token": token})
	case "diagnose":
		_, _, issue := s.recordingStatus()
		respond(w, 200, map[string]any{"hydro": s.origin, "node": a.base, "disk": issue != "disk",
			"recordable": issue == "", "recordingIssue": issue, "udp": s.mux != nil})
	case "test", "save":
		if err := s.configure(r.Context(), q.Storage, q.Action == "save"); err != nil {
			bad(w, 400, err.Error())
			return
		}
		if q.Action == "save" {
			a.metrics.Lock()
			a.metrics.last = time.Time{}
			a.metrics.Unlock()
		}
		respond(w, 200, true)
	}
}

func (a *panel) testSpeed(w http.ResponseWriter, r *http.Request) {
	if !a.speed.CompareAndSwap(false, true) {
		bad(w, 429, "已有带宽测试正在运行")
		return
	}
	defer a.speed.Store(false)
	const size = 2 << 20
	n, err := io.Copy(io.Discard, http.MaxBytesReader(w, r.Body, size))
	if err != nil || n != 0 && n != size {
		bad(w, 400, "无效的测速数据")
		return
	}
	if n != 0 {
		respond(w, 200, true)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	_, _ = io.CopyN(w, rand.Reader, size)
}
