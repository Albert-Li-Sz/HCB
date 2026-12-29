package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"path"
	"regexp"
	"strings"
	"time"

	"hcb/deploy/internal/model"
	"hcb/deploy/web"
)

var (
	idFormat    = regexp.MustCompile(`^[a-f0-9]{24}$`)
	tokenFormat = regexp.MustCompile(`^[a-f0-9]{64}$`)
	siteFormat  = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)
	errAuth     = errors.New("凭据无效或已失效")
	errScope    = errors.New("比赛、赛点或设备不在授权范围内")
	errBroken   = errors.New("控制器不可写，已暂停下发")
)

func bearer(r *http.Request) string {
	raw := r.Header.Values("Authorization")
	if len(raw) == 1 {
		secret, ok := strings.CutPrefix(raw[0], "Bearer ")
		if ok && tokenFormat.MatchString(secret) {
			return secret
		}
	}
	return ""
}

func respond(w http.ResponseWriter, code int, v any) {
	if code == 204 || code == 304 {
		w.WriteHeader(code)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, err error) {
	code := http.StatusConflict
	switch {
	case errors.Is(err, errAuth):
		code = http.StatusUnauthorized
	case errors.Is(err, errScope):
		code = http.StatusForbidden
	case errors.Is(err, errBroken):
		code = http.StatusServiceUnavailable
	}
	respond(w, code, map[string]string{"error": err.Error()})
}
func invalid(w http.ResponseWriter, message string) {
	respond(w, 400, map[string]string{"error": message})
}

// Decode before taking the controller lock. A slow request cannot stall PXE,
// status polling or approval of other workstations.
func post[T any](s *Server, fn func(*http.Request, T) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || mt != "application/json" {
			invalid(w, "请提交 JSON 请求")
			return
		}
		limit := int64(2 << 20)
		if strings.HasPrefix(r.URL.Path, "/v1/boot/") {
			limit = 64 << 10
		}
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
		d.DisallowUnknownFields()
		var req *T
		if err := d.Decode(&req); err != nil || req == nil || d.Decode(new(any)) != io.EOF {
			invalid(w, "请求内容、字段或大小不正确")
			return
		}
		s.mu.Lock()
		if s.closed || s.storage != nil && s.storage.broken {
			s.mu.Unlock()
			fail(w, errBroken)
			return
		}
		v, err := fn(r, *req)
		s.mu.Unlock()
		if err != nil {
			fail(w, err)
			return
		}
		if v == nil {
			respond(w, 204, nil)
			return
		}
		respond(w, 200, v)
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /pxe/", s.boot)
	mux.HandleFunc("GET /v1/admin/state", s.dashboard)
	mux.HandleFunc("GET /v1/admin/export", s.export)
	mux.HandleFunc("POST /v1/admin/batches", post(s, s.create))
	mux.HandleFunc("POST /v1/admin/http-budget", post(s, s.setHTTPBudget))
	mux.HandleFunc("POST /v1/admin/preview", post(s, s.stage))
	mux.HandleFunc("POST /v1/admin/stage", post(s, s.stage))
	mux.HandleFunc("POST /v1/admin/unstage", post(s, s.unstage))
	mux.HandleFunc("POST /v1/admin/action", post(s, s.action))
	for _, action := range []string{"reset", "retry", "release", "abandon"} {
		mux.HandleFunc("POST /v1/admin/"+action, post(s, s.machineAction))
	}
	mux.HandleFunc("POST /v1/admin/pair", post(s, s.pair))
	mux.HandleFunc("POST /v1/admin/unpair", post(s, s.unpair))
	mux.HandleFunc("GET /v1/desk/machines", s.desk)
	mux.HandleFunc("POST /v1/desk/enroll", post(s, s.enroll))
	mux.HandleFunc("POST /v1/desk/revoke", post(s, s.revoke))
	if !s.demo {
		mux.HandleFunc("POST /v1/boot/register", post(s, s.register))
		mux.HandleFunc("GET /v1/boot/{id}/plan", s.plan)
		mux.HandleFunc("GET /v1/boot/{id}/image", s.image)
		mux.HandleFunc("POST /v1/boot/{id}/claim", post(s, s.claim))
		mux.HandleFunc("POST /v1/boot/{id}/report", post(s, s.report))
		mux.HandleFunc("POST /v1/boot/{id}/seat", post(s, s.seat))
		mux.HandleFunc("POST /v1/boot/{id}/seat/confirm", post(s, s.seat))
	}
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(r.URL.Path, "/")
		if name == "" {
			name = "index.html"
		}
		if strings.Contains(name, "/") || !(name == "index.html" || name == "brand.png" || path.Ext(name) == ".js" || path.Ext(name) == ".css") {
			http.NotFound(w, r)
			return
		}
		data, err := web.Files.ReadFile(name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cache-Control", "no-store")
		h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
		scheme := "http://"
		if r.TLS != nil {
			scheme = "https://"
		}
		if o := r.Header.Get("Origin"); o != "" && o != scheme+r.Host {
			fail(w, errScope)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/v1/") {
			if r.URL.RawQuery != "" && r.URL.Path != "/v1/desk/machines" {
				invalid(w, "该接口不接受查询参数")
				return
			}
			secret := bearer(r)
			if secret == "" || (strings.HasPrefix(r.URL.Path, "/v1/admin/") && !authorized(s.adminHash, secret)) {
				fail(w, errAuth)
				return
			}
		}
		if r.URL.RawPath != "" || r.URL.Path != path.Clean(r.URL.Path) && r.URL.Path != "/pxe/" {
			invalid(w, "路径不正确")
			return
		}
		mux.ServeHTTP(w, r)
	})
}
func source(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}
func (s *Server) validateScope(scope model.Scope) error {
	if !idFormat.MatchString(scope.Tid) || scope.Tid == strings.Repeat("0", 24) || !siteFormat.MatchString(scope.SiteID) {
		return errors.New("请核对 24 位比赛编号与赛点标识")
	}
	if err := model.ValidateServer(scope.Server, s.cfg.TrustedLAN); err != nil {
		return fmt.Errorf("比赛网址不正确：%w", err)
	}
	return nil
}
