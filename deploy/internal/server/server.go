package server

import (
	"context"
	"errors"
	"log"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"sort"
	"sync"
	"time"

	"hcb/deploy/internal/model"
	"hcb/deploy/internal/pxe"
)

type Config struct {
	Data, BaseURL, BootDir, Interface string
	Images                            []string
	TrustedLAN                        bool
	Log                               *log.Logger
}

// Server owns an exclusive ledger lock and the descriptors of the approved images.
// The caller must drain its HTTP server before closing the controller.
type Server struct {
	mu        sync.Mutex
	db        state
	cfg       Config
	ctx       context.Context
	cancel    context.CancelFunc
	workers   sync.WaitGroup
	now       func() int64
	log       *log.Logger
	storage   *journal
	adminHash string
	resources map[string]resource
	catalog   []model.CatalogImage
	boot      http.Handler
	demo      bool
	closed    bool
	firstJoin map[string]int64
	downloads httpQueue
	cache     struct {
		rev, refreshAt int64
		body           []byte
	}
	epoch string
}

func newServer(ctx context.Context, cfg Config) *Server {
	ctx, cancel := context.WithCancel(ctx)
	s := &Server{cfg: cfg, db: newState(), ctx: ctx, cancel: cancel, log: cfg.Log,
		resources: map[string]resource{}, boot: http.NotFoundHandler(), epoch: key(8),
		firstJoin: map[string]int64{}, now: func() int64 { return time.Now().UnixMilli() }}
	if s.log == nil {
		s.log = log.Default()
	}
	return s
}

func validateURL(cfg Config) error {
	if err := pxe.ValidateOrigin(cfg.BaseURL); err != nil {
		return err
	}
	u, _ := url.Parse(cfg.BaseURL)
	if u.Scheme == "http" && !netip.MustParseAddr(u.Hostname()).IsLoopback() && !cfg.TrustedLAN {
		return errors.New("内网明文服务必须在隔离装机网段显式指定 --trusted-lan")
	}
	return nil
}

// New validates boot assets, holds image descriptors, and reopens the
// encrypted history. A restart never resumes an outstanding erase grant.
func New(ctx context.Context, cfg Config) (*Server, error) {
	if err := validateURL(cfg); err != nil {
		return nil, err
	}
	s := newServer(ctx, cfg)
	success := false
	defer func() {
		if !success {
			s.dispose()
		}
	}()
	store, err := openJournal(cfg.Data, &s.db)
	if err != nil {
		return nil, err
	}
	s.storage = store
	secret, err := readKey(cfg.Data, "admin.key")
	if err != nil {
		return nil, err
	}
	s.adminHash = fingerprint(secret)
	var meta pxe.Metadata
	if cfg.BootDir != "" {
		s.boot, meta, err = pxe.Open(pxe.Config{Dir: cfg.BootDir, BaseURL: cfg.BaseURL, CanBoot: s.canBoot})
		if err != nil {
			return nil, err
		}
	}
	if len(cfg.Images) > 0 {
		if cfg.BootDir == "" {
			return nil, errors.New("请同时指定配套的 --boot 启动目录")
		}
		for _, path := range cfg.Images {
			if err = s.addImage(ctx, path, meta); err != nil {
				return nil, err
			}
		}
		sort.Slice(s.catalog, func(i, j int) bool { return s.catalog[i].Name < s.catalog[j].Name })
	}
	var c change
	for _, b := range s.db.batches {
		if b.State == "active" || b.State == "paused" {
			b.State = "paused"
			if b.Stream == "sending" {
				b.Stream = "fallback"
				b.StreamError = "服务重启，恢复后从 HTTP 补齐"
			}
			c.Batches = append(c.Batches, b)
			c.Log = append(c.Log, s.event("pause", "控制器重启，重新核对后恢复", b.ID))
		}
	}
	if len(c.Batches) > 0 {
		if err = s.commit(c); err != nil {
			return nil, err
		}
	}
	s.run()
	success = true
	return s, nil
}

// AdminToken reads the local operator token. It is never included in a URL.
func AdminToken(dir string) (string, error) { return readKey(dir, "admin.key") }

func (s *Server) run() {
	s.workers.Add(1)
	go func() {
		defer s.workers.Done()
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		n := 0
		for {
			select {
			case <-s.ctx.Done():
				return
			case <-tick.C:
				s.mu.Lock()
				if s.closed {
					s.mu.Unlock()
					return
				}
				n++
				s.tick()
				if n%60 == 0 && s.storage != nil && !s.storage.broken {
					if f, err := s.storage.file.Stat(); err == nil && f.Size() > 32<<20 && s.storage.count > 1 {
						if err = s.storage.compact(&s.db); err != nil {
							s.log.Printf("压缩部署记录失败: %v", err)
						}
					}
				}
				s.mu.Unlock()
			}
		}
	}()
}
func (s *Server) canBoot(mac string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.db.stations[machineID(mac)]
	return !s.demo && !s.closed && !s.storage.broken && ((!ok && len(s.db.stations) < maxMachines) || (m.State == "reset" && m.BootHash == ""))
}
func (s *Server) dispose() {
	s.cancel()
	for _, r := range s.resources {
		if r.file != nil {
			r.file.Close()
		}
	}
	if s.storage != nil {
		s.storage.close()
	}
}
func (s *Server) Close() error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	s.cancel()
	s.mu.Unlock()
	s.workers.Wait()
	s.mu.Lock()
	defer s.mu.Unlock()
	defer s.dispose()
	if s.storage != nil {
		return s.storage.compact(&s.db)
	}
	return nil
}

// Private startup files use a mode restricted to the operator.
func WriteDemoToken(path, secret string) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	if _, err = f.WriteString(secret + "\n"); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
