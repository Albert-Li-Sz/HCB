// Package desk keeps staff authorization in memory, separate from print pairing.
// A single private pipe belongs to one UI process. No listener or ambient cookies.
package desk

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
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
	"time"

	"github.com/gofrs/flock"
)

type client struct {
	renderer renderer
	http     *http.Client
	base     string
	secret   string
	lab      labBridge
}
type input struct {
	Control    string
	Site       string
	SiteID     string
	Domain     string
	Path       string
	Body       json.RawMessage
	NativePick string
	NativePath string
	// Never decoded from the renderer pipe. Only the native Deploy handoff
	// may ask Hydro for raw, one-use Agent tickets.
	deployIssue bool
}
type response struct {
	Data  json.RawMessage `json:"data,omitempty"`
	Error string          `json:"error,omitempty"`
	Code  int             `json:"code,omitempty"`
}

var domainPattern = regexp.MustCompile(`^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,95}$`)
var apiPath = regexp.MustCompile(`^/(?:contest/[0-9a-f]{24}/[a-zA-Z0-9_/-]+|hcb-desktop/contests)$`)
var exportPath = regexp.MustCompile(`^/contest/[0-9a-f]{24}/results/export/(standings|awards|cdp|code|bundle|reconcile)$`)
var stationPath = regexp.MustCompile(`^/contest/[0-9a-f]{24}/station$`)
var stationID = regexp.MustCompile(`^[0-9a-f]{24}$`)
var stationToken = regexp.MustCompile(`^[A-Za-z0-9_-]{32}$`)

// Only automatic enrollment has a trusted destination. Older plugins can
// return an empty URL, a proxy's HTTP address or a different default domain.
// Keep the one-use grant on the exact base that issued it. Pasted codes go
// directly to the print worker and never use this fallback.
func stationCode(body []byte, base string) string {
	const prefix = "hcb-pair:"
	var reply struct{ Code string }
	if json.Unmarshal(body, &reply) != nil || len(reply.Code) > 8192 || !strings.HasPrefix(reply.Code, prefix) {
		return ""
	}
	payload, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(reply.Code, prefix))
	var grant struct {
		Version int    `json:"v"`
		URL     string `json:"url"`
		ID      string `json:"id"`
		Token   string `json:"token"`
	}
	if err != nil || json.Unmarshal(payload, &grant) != nil || grant.Version != 1 ||
		!stationID.MatchString(grant.ID) || !stationToken.MatchString(grant.Token) {
		return ""
	}
	grant.URL = base
	payload, _ = json.Marshal(grant)
	return prefix + base64.RawURLEncoding.EncodeToString(payload)
}

func site(raw, domain string) (string, error) {
	u, e := url.Parse(strings.TrimRight(strings.TrimSpace(raw), "/"))
	bad := errors.New("请输入 HTTP 或 HTTPS 站点地址和 Hydro 域 ID，也可以粘贴 /d/域ID 地址")
	if e != nil || u.User != nil || u.Hostname() == "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || strings.ContainsAny(u.Host, " \r\n\\") {
		return "", bad
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return "", bad
	}
	if strings.HasPrefix(u.Path, "/d/") {
		domain = strings.TrimPrefix(u.Path, "/d/")
	} else if u.Path != "" {
		return "", bad
	}
	if !domainPattern.MatchString(domain) {
		return "", bad
	}
	return u.Scheme + "://" + u.Host + "/d/" + domain, nil
}
func fail(message string, code int) response { return response{Error: message, Code: code} }
func data(v any) response                    { b, _ := json.Marshal(v); return response{Data: b} }
func (c *client) run(ctx context.Context, action string, in input) response {
	if strings.HasPrefix(action, "lab") {
		return c.runLab(ctx, action, in)
	}
	if action == "renderStart" || action == "renderStop" || action == "renderState" {
		return c.rendering(ctx, action, in.Path)
	}
	if action == "expire" {
		c.lab.clear()
		c.renderer.stop()
		c.secret = ""
		c.base = ""
		return data(map[string]bool{"ok": true})
	}
	if action == "end" {
		c.lab.clear()
		c.renderer.stop()
	}
	p := in.Path
	// Pairing is provisional until the server returns a valid challenge. A failed
	// attempt must not block retries or reuse its proof on another site.
	base, secret := c.base, c.secret
	if action == "start" {
		if c.secret != "" {
			return fail("请先断开当前连接", 400)
		}
		var e error
		base, e = site(in.Site, in.Domain)
		if e != nil {
			return fail(e.Error(), 400)
		}
		b := make([]byte, 32)
		if _, e = rand.Read(b); e != nil {
			return fail("无法生成设备密钥", 500)
		}
		secret = hex.EncodeToString(b)
	}
	if secret == "" {
		return fail("请重新授权桌面端", 401)
	}
	var exportKind string
	var publicLab bool
	switch action {
	case "start", "poll", "end", "lens":
		p = "/hcb-desktop/device"
		in.Body, _ = json.Marshal(map[string]string{"action": action, "contest": in.Path})
	case "api", "export":
		u, e := url.ParseRequestURI(p)
		if e != nil || u.Host != "" || u.Scheme != "" || u.RawPath != "" || !apiPath.MatchString(u.Path) || strings.Contains(u.Path, "//") {
			return fail("无效的赛事接口", 400)
		}
		publicLab = !in.deployIssue && action == "api" &&
			strings.HasSuffix(strings.ToLower(strings.TrimSuffix(u.Path, "/")), "/workstations/lab")
		if publicLab && len(in.Body) > 0 && requestsDeployTickets(in.Body) {
			return fail("请在批量装机面板选择设备并转交授权", 403)
		}
		// Match the relative route once. The Hydro domain itself can be named "contest".
		if match := exportPath.FindStringSubmatch(u.Path); match != nil {
			exportKind = match[1]
		}
		if (exportKind != "") != (action == "export") {
			return fail("无效的赛事接口", 400)
		}
	default:
		return fail("不支持此操作", 400)
	}
	if action == "end" {
		defer func() { c.secret = ""; c.base = "" }()
	}
	method := "GET"
	if len(in.Body) > 0 {
		method = "POST"
	}
	req, e := http.NewRequestWithContext(ctx, method, base+p, bytes.NewReader(in.Body))
	if e != nil {
		return fail("请求地址错误", 400)
	}
	if in.Control != "" && strings.Contains(p, "/resolver/sessions/") {
		req.Header.Set("X-Resolver-Control", in.Control)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-HCB-Desktop", secret)
	req.Header.Set("X-Requested-With", "XMLHttpRequest")
	req.Header.Set("Referer", base+"/hcb-desktop")
	if method == "POST" {
		req.Header.Set("Content-Type", "application/json")
	}
	if action == "export" {
		req.Header.Set("Accept", "*/*")
	}
	t := time.Now()
	r, e := c.http.Do(req)
	if e != nil {
		return fail("连接失败，请检查站点地址、网络和服务器配置", 0)
	}
	defer r.Body.Close()
	if r.StatusCode < 200 || r.StatusCode > 299 {
		if action == "poll" && (r.StatusCode == 401 || r.StatusCode == 403) {
			c.lab.clear()
		}
		msg := map[int]string{401: "请重新授权", 403: "没有操作权限或授权已失效", 404: "未启用此功能或服务器版本过旧", 409: "状态已变化，刷新后再操作", 429: "操作频繁，请稍后重试"}[r.StatusCode]
		var detail struct {
			Error   string `json:"error"`
			Message string `json:"message"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&detail) == nil {
			if detail.Error == "" {
				detail.Error = detail.Message
			}
			if len(detail.Error) > 0 && len(detail.Error) < 400 {
				msg = detail.Error
			}
		}
		if msg == "" {
			msg = fmt.Sprintf("Hydro 请求失败（%d）", r.StatusCode)
		}
		return fail(msg, r.StatusCode)
	}
	if action == "export" {
		return saveExport(r, exportKind)
	}
	const max = 12 << 20
	body, e := io.ReadAll(io.LimitReader(r.Body, max+1))
	if e != nil || len(body) > max {
		return fail("响应过大或传输中断，请重试", 0)
	}
	if len(body) == 0 && method == "POST" {
		body = []byte("{}")
	}
	if !json.Valid(body) {
		return fail("站点未返回 HCB 数据，请检查域和插件版本", 0)
	}
	if publicLab && containsDeployTickets(body) {
		return fail("已阻止将装机凭据返回界面，请核对并撤销未使用的授权", 403)
	}
	if action == "api" && method == "POST" && stationPath.MatchString(p) {
		var command struct{ Action string }
		if json.Unmarshal(in.Body, &command) == nil && command.Action == "connect" {
			return data(map[string]string{"code": stationCode(body, base)})
		}
	}
	if action == "start" {
		var x map[string]any
		if json.Unmarshal(body, &x) != nil || x == nil {
			return fail("站点不支持桌面授权", 0)
		}
		code, ok := x["code"].(string)
		expires, _ := x["expires"].(float64)
		if !ok || !regexp.MustCompile("^[0-9]{8}$").MatchString(code) || expires <= 0 {
			return fail("站点不支持桌面授权", 0)
		}
		c.base, c.secret = base, secret
		x["base"] = base
		x["ms"] = time.Since(t).Milliseconds()
		return data(x)
	}
	if action == "poll" {
		var poll struct{ Active bool }
		if json.Unmarshal(body, &poll) != nil || !poll.Active {
			c.lab.clear()
		}
	}
	return response{Data: body}
}

// All desk workers for this OS account share the same download directory.
// Serialize the accounting through rename (including after a worker restart).
const exportBudget int64 = 4 << 30
const exportReserve = 256 << 20

func exportLimit(kind string) int64 {
	switch kind {
	case "standings", "awards", "reconcile":
		return 32 << 20
	case "cdp":
		return 512 << 20
	case "code", "bundle":
		return 2 << 30
	}
	return 0
}

func saveExport(r *http.Response, kind string) response {
	return saveWithBudget(r, kind, exportBudget)
}

func saveWithBudget(r *http.Response, kind string, left int64) response {
	limit := exportLimit(kind)
	tooLarge := fail("导出超过单文件或本机下载限额，请清理 Downloads/HCB 或缩小范围", 413)
	if limit == 0 || r.ContentLength > limit {
		return tooLarge
	}
	ext := "csv"
	if kind == "reconcile" {
		ext = "json"
	}
	if kind == "code" || kind == "cdp" || kind == "bundle" {
		ext = "zip"
	}
	ct := strings.ToLower(r.Header.Get("Content-Type"))
	if (ext == "json" && !strings.Contains(ct, "application/json")) || (ext == "zip" && !strings.Contains(ct, "application/zip")) || (ext == "csv" && !strings.Contains(ct, "text/csv")) {
		return fail("导出格式异常，已取消保存", 0)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return fail("无法访问用户目录", 0)
	}
	dir := filepath.Join(home, "Downloads", "HCB")
	if os.MkdirAll(dir, 0700) != nil {
		return fail("无法创建下载目录", 0)
	}
	lock := flock.New(filepath.Join(filepath.Dir(dir), ".hcb-export.lock"))
	held, err := lock.TryLock()
	if err != nil || !held {
		return fail("本机正在导出或无法锁定下载目录，请稍后重试", 409)
	}
	defer lock.Unlock()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return fail("无法检查下载目录", 0)
	}
	for _, entry := range entries {
		if !entry.Type().IsRegular() {
			continue
		}
		info, e := entry.Info()
		if e != nil {
			return fail("无法核对已有导出大小", 0)
		}
		if info.Size() >= left {
			return tooLarge
		}
		left -= info.Size()
	}
	free, err := availableBytes(dir)
	if err != nil || free <= exportReserve {
		return fail("下载盘可用空间不足或无法检查，需预留 256 MiB", 0)
	}
	limit = min(limit, left, int64(min(free-exportReserve, uint64(exportBudget))))
	if r.ContentLength > limit {
		return tooLarge
	}
	f, err := os.CreateTemp(dir, "HCB-"+kind+"-"+time.Now().Format("20060102-150405")+"-*.part")
	if err != nil {
		return fail("无法写入下载目录", 0)
	}
	defer os.Remove(f.Name())
	n, err := io.Copy(f, io.LimitReader(r.Body, limit+1))
	closed := f.Close()
	if n > limit {
		return tooLarge
	}
	if r.ContentLength >= 0 && n != r.ContentLength {
		return fail("导出长度不符，请重试", 0)
	}
	// Streamed responses usually lack Content-Length. Don't rename a truncated
	// archive as a completed delivery. Verify all entries before committing the download.
	if kind == "bundle" && !completeBundle(f.Name()) {
		return fail("归档未完整接收或校验失败，请重新下载", 0)
	}
	if kind == "reconcile" {
		raw, err := os.ReadFile(f.Name())
		var report struct {
			Contest string
			At      int64
			Grades  *struct{ Total int }
		}
		if err != nil || json.Unmarshal(raw, &report) != nil || !stationID.MatchString(report.Contest) || report.At <= 0 || report.Grades == nil {
			return fail("核对报告未完整接收，请重新下载", 0)
		}
	}
	name := strings.TrimSuffix(f.Name(), ".part") + "." + ext
	if err != nil || closed != nil || n == 0 || os.Rename(f.Name(), name) != nil {
		return fail("导出未完成，请检查网络和磁盘空间", 0)
	}
	return data(map[string]any{"path": name, "size": n})
}

func Serve(ctx context.Context, in io.Reader, out io.Writer, profile ...string) error {
	c := client{http: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	c.lab.ctx = ctx
	if len(profile) != 0 {
		c.lab.profile = profile[0]
	}
	defer c.lab.shutdown()
	defer c.renderer.stop()
	scan := bufio.NewScanner(in)
	scan.Buffer(make([]byte, 8192), 2<<20)
	enc := json.NewEncoder(out)
	for scan.Scan() {
		var cmd struct{ Action, Argument string }
		var q input
		if json.Unmarshal(scan.Bytes(), &cmd) != nil || json.Unmarshal([]byte(cmd.Argument), &q) != nil {
			return errors.New("invalid message")
		}
		timeout := 20 * time.Second
		if cmd.Action == "export" {
			timeout = 15 * time.Minute
		}
		if cmd.Action == "api" && strings.HasSuffix(q.Path, "/live/capture/tests") {
			timeout = 75 * time.Second
		}
		if cmd.Action == "end" {
			timeout = 4 * time.Second
		}
		sub, cancel := context.WithTimeout(ctx, timeout)
		r := c.run(sub, cmd.Action, q)
		cancel()
		if cmd.Action == "start" && r.Error != "" {
			c.secret = ""
		}
		if err := enc.Encode(r); err != nil {
			return err
		}
	}
	return scan.Err()
}
