// Standalone media node. Only /v1/upload and /v1/media are browser-facing.
package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type server struct {
	panel panel
	*router
	*storage
	key    []byte
	origin string
}
type grant struct {
	Op      string `json:"op"`
	ID      string `json:"id"`
	Expires int64  `json:"exp"`
	Size    int64  `json:"size"`
	Mime    string `json:"mime"`
	Device  string `json:"device,omitempty"`
	Hash    string `json:"hash,omitempty"`
}

var idFormat = regexp.MustCompile("^[a-f0-9]{32}$")

func validID(id string) bool { return idFormat.MatchString(id) }
func (s *server) verify(ticket, op string) (g grant, ok bool) {
	if len(ticket) > 4096 {
		return
	}
	data, sig, found := strings.Cut(ticket, ".")
	if !found {
		return
	}
	mac := hmac.New(sha256.New, s.key)
	mac.Write([]byte(data))
	hash, err := hex.DecodeString(sig)
	if err != nil || !hmac.Equal(hash, mac.Sum(nil)) {
		return
	}
	raw, err := base64.RawURLEncoding.DecodeString(data)
	if err != nil || json.Unmarshal(raw, &g) != nil {
		return
	}
	return g, g.Op == op && validID(g.ID) && g.Expires > time.Now().Unix()
}
func respond(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}
func bad(w http.ResponseWriter, status int, msg string) {
	respond(w, status, map[string]string{"error": msg})
}
func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if strings.HasPrefix(r.URL.Path, "/admin/") {
		s.servePanel(w, r)
		return
	}
	if (r.URL.Path == "/" || r.URL.Path == "/relay-status.js") && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
		if s.panel.base != "" && !s.panel.enabled.Load() {
			http.NotFound(w, r)
			return
		}
		s.statusWeb(w, r)
		return
	}
	if r.URL.Path == "/healthz" && r.Method == "GET" {
		respond(w, 200, true)
		return
	}
	if r.URL.Path == "/v1/pair" {
		s.pair(w, r)
		return
	}
	auth := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if r.URL.Path == "/v1/upload" || r.URL.Path == "/v1/media" {
		if origin := r.Header.Get("Origin"); origin != "" {
			if s.origin != "" && origin != s.origin {
				bad(w, 403, "来源不匹配")
				return
			}
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Range")
			w.Header().Set("Access-Control-Allow-Methods", "POST, GET, HEAD, OPTIONS")
			w.Header().Set("Access-Control-Max-Age", "600")
		}
		if r.Method == "OPTIONS" {
			w.WriteHeader(204)
			return
		}
		if r.URL.Path == "/v1/upload" && r.Method == "POST" {
			g, ok := s.verify(auth, "upload")
			if !ok {
				bad(w, 401, "上传凭证已过期")
				return
			}
			s.upload(w, r, g)
			return
		}
		if r.URL.Path == "/v1/media" && (r.Method == "GET" || r.Method == "HEAD") {
			g, ok := s.verify(r.URL.Query().Get("ticket"), "read")
			if !ok {
				bad(w, 403, "无效播放凭证")
				return
			}
			s.serve(w, r, g)
			return
		}
		bad(w, 405, "method")
		return
	}
	if !hmac.Equal([]byte(auth), s.key) || r.Method != "POST" {
		bad(w, 403, "denied")
		return
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	switch r.URL.Path {
	case "/v1/authorize":
		s.panel.authorize(w, decoder)
	case "/v1/control":
		var c command
		if decoder.Decode(&c) != nil || len(c.SDP) > 65536 {
			bad(w, 400, "bad signal")
			return
		}
		result, err := s.control(r.Context(), c)
		if err != nil {
			bad(w, 409, "会话未建立或已失效")
			return
		}
		respond(w, 200, result)
	case "/v1/seal":
		var req struct{ Ticket string }
		if decoder.Decode(&req) != nil {
			bad(w, 400, "bad request")
			return
		}
		g, ok := s.verify(req.Ticket, "upload")
		if !ok {
			bad(w, 403, "上传凭证无效")
			return
		}
		if err := s.seal(g); err != nil {
			bad(w, 409, "分片尚未就绪")
			return
		}
		sha, err := os.ReadFile(s.file(g.ID) + ".sha")
		if err != nil || len(sha) != 64 {
			bad(w, 503, "校验值不可用")
			return
		}
		respond(w, 200, map[string]string{"sha256": string(sha)})
	case "/v1/delete":
		var req struct{ IDs []string }
		if decoder.Decode(&req) != nil || len(req.IDs) > 1000 {
			bad(w, 400, "bad request")
			return
		}
		for _, id := range req.IDs {
			if !validID(id) {
				bad(w, 400, "bad id")
				return
			}
		}
		for _, id := range req.IDs {
			if err := s.erase(id); err != nil {
				bad(w, 503, "清理尚未完成")
				return
			}
		}
		respond(w, 200, true)
	case "/v1/status":
		if s.activate() != nil {
			bad(w, 503, "pairing unavailable")
			return
		}
		pub, sub, rx, tx := s.totals()
		free, reserved, issue := s.recordingStatus()
		respond(w, 200, map[string]any{"publishers": pub, "viewers": sub, "ingress": rx, "forwarded": tx,
			"recordable": issue == "", "recordingIssue": issue, "reserved": reserved,
			"free": free, "reserve": s.reserve, "pending": s.pending.Load(), "failed": s.failed.Load(), "uploaded": s.written.Load(), "replicated": s.copied.Load(), "remote": s.target() != "", "restored": s.restored.Load()})
	case "/v1/probe":
		data, err := s.probe()
		if err != nil {
			bad(w, 503, "存储读写测试失败")
			return
		}
		respond(w, 200, data)
	default:
		bad(w, 404, "not found")
	}
}
func value(k, def string) string {
	if v := strings.TrimSpace(os.Getenv("HCB_RELAY_" + k)); v != "" {
		return v
	}
	return def
}
func number(k string, def int) int {
	v, err := strconv.Atoi(value(k, fmt.Sprint(def)))
	if err != nil || v < 1 {
		log.Fatal("invalid ", k)
	}
	return v
}
func run() error {
	key := value("KEY", "")
	if len(key) < 32 {
		return errors.New("set a random HCB_RELAY_KEY of at least 32 characters")
	}
	origin := strings.TrimRight(value("ORIGIN", ""), "/")
	if origin == "" || origin == "*" {
		return errors.New("set HCB_RELAY_ORIGIN to the Hydro origin")
	}
	store, err := newStorage(value("DIR", "./recordings"), value("REMOTE", ""), int64(number("RESERVE_MB", 1024))<<20)
	if err != nil {
		return err
	}
	rt, err := newRouter(value("UDP", ":8190"), number("MAX_PEERS", 4096))
	if err != nil {
		return err
	}
	defer rt.mux.Close()
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	store.proxies, err = trustedProxies(os.Getenv("HCB_RELAY_TRUSTED_PROXIES"))
	if err != nil {
		return err
	}
	s := &server{router: rt, storage: store, key: []byte(key), origin: origin}
	if err := s.initPanel(value("URL", "")); err != nil {
		return err
	}
	srv := &http.Server{Addr: value("ADDR", "127.0.0.1:8189"), Handler: s, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 6 * time.Minute, WriteTimeout: 7 * time.Minute, IdleTimeout: 65 * time.Second, MaxHeaderBytes: 16384}
	go store.worker(ctx)
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				stop, done := context.WithTimeout(context.Background(), 12*time.Second)
				defer done()
				_ = srv.Shutdown(stop)
				return
			case now := <-ticker.C:
				rt.sweep(now)
			}
		}
	}()
	log.Printf("Hydro video relay HTTP %s UDP %s", srv.Addr, value("UDP", ":8190"))
	err = srv.ListenAndServe()
	if errors.Is(err, http.ErrServerClosed) {
		<-stopped
		return nil
	}
	return err
}
func main() {
	if len(os.Args) == 2 && os.Args[1] == "token" {
		token, err := newPairing(time.Now())
		if err != nil {
			log.Fatal(err)
		}
		fmt.Println(token)
		return
	}
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
