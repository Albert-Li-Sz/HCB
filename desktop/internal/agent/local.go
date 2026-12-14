// Package agent keeps the UI and print worker in independent processes.
// The endpoint is local, uses a per-start secret in a private profile, and
// rejects browser origins. Only snapshots and named operations cross it.
package agent

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/Albert-Li-Sz/HCB/desktop/internal/station"
	"github.com/gofrs/flock"
)

type endpoint struct {
	Port   int
	Secret string
}
type request struct {
	Action   string
	Argument string
}
type reply struct {
	View  station.View
	Error string
}

const descriptor = "worker.json"

var unavailable = errors.New("后台未连接，请重新启动 HCB Desktop")

func Profile() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, "HCB Desktop")
	if err = os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	return dir, nil
}
func (e endpoint) address() string { return fmt.Sprintf("127.0.0.1:%d", e.Port) }
func (e endpoint) handler(s *station.Station, stop func()) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != e.address() || r.Method != http.MethodPost || r.URL.Path != "/station" || r.Header.Get("Origin") != "" ||
			subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+e.Secret)) != 1 {
			http.NotFound(w, r)
			return
		}
		var req request
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req) != nil {
			w.WriteHeader(400)
			return
		}
		var err error
		switch req.Action {
		case "snapshot":
		case "stop":
			defer stop()
		default:
			err = s.Command(r.Context(), req.Action, req.Argument)
		}
		resp := reply{View: s.Snapshot()}
		if err != nil {
			resp.Error = err.Error()
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(resp)
	})
}
func Serve(ctx context.Context, dir string, keys station.Vault, hw station.Drivers) error {
	lock := flock.New(filepath.Join(dir, "station.lock"))
	ok, err := lock.TryLock()
	if err != nil {
		return err
	}
	if !ok {
		return nil
	}
	defer lock.Close()
	s, err := station.Open(filepath.Join(dir, "station.db"), keys, hw)
	if err != nil {
		return err
	}
	defer s.Close()
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer ln.Close()
	secret := make([]byte, 32)
	if _, err = rand.Read(secret); err != nil {
		return err
	}
	ep := endpoint{ln.Addr().(*net.TCPAddr).Port, hex.EncodeToString(secret)}
	raw, _ := json.Marshal(ep)
	file := filepath.Join(dir, descriptor)
	if err = os.WriteFile(file+".tmp", raw, 0600); err != nil {
		return err
	}
	if err = os.Rename(file+".tmp", file); err != nil {
		return err
	}
	run, cancel := context.WithCancel(ctx)
	defer cancel()
	server := http.Server{Handler: ep.handler(s, cancel), ReadHeaderTimeout: time.Second, ReadTimeout: 3 * time.Second, IdleTimeout: 2 * time.Second, MaxHeaderBytes: 8 << 10}
	done := make(chan error, 1)
	go func() { done <- server.Serve(ln); cancel() }()
	timer := time.NewTimer(0)
	defer timer.Stop()
	for run.Err() == nil {
		select {
		case <-run.Done():
		case <-timer.C:
			timer.Reset(s.Poll(run))
		}
	}
	// Withdraw the endpoint before waiting for idle keep-alive clients.
	_ = os.Remove(file)
	timeout, closeCtx := context.WithTimeout(context.Background(), 15*time.Second)
	defer closeCtx()
	if err := server.Shutdown(timeout); err != nil {
		_ = server.Close()
	}
	err = <-done
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

var transport = &http.Transport{Proxy: nil, IdleConnTimeout: 15 * time.Second}

func Request(ctx context.Context, dir, action, arg string) (station.View, error) {
	var resp reply
	var ep endpoint
	raw, err := os.ReadFile(filepath.Join(dir, descriptor))
	if err != nil || json.Unmarshal(raw, &ep) != nil || ep.Port < 1 || len(ep.Secret) != 64 {
		return resp.View, unavailable
	}
	b, _ := json.Marshal(request{Action: action, Argument: arg})
	req, err := http.NewRequestWithContext(ctx, "POST", "http://"+ep.address()+"/station", bytes.NewReader(b))
	if err != nil {
		return resp.View, unavailable
	}
	req.Header.Set("Authorization", "Bearer "+ep.Secret)
	req.Header.Set("Content-Type", "application/json")
	client := http.Client{Transport: transport, Timeout: 90 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return resp.View, unavailable
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&resp) != nil {
		return resp.View, unavailable
	}
	if resp.Error != "" {
		return resp.View, errors.New(resp.Error)
	}
	return resp.View, nil
}

func Ensure(ctx context.Context, dir string) error {
	if _, err := Request(ctx, dir, "snapshot", ""); err == nil {
		return nil
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.Command(exe, "--service")
	detach(cmd)
	// Keep renderer/dev environment overrides out of the long-running process.
	for _, v := range os.Environ() {
		if !strings.HasPrefix(v, "WAILS_") {
			cmd.Env = append(cmd.Env, v)
		}
	}
	if err = cmd.Start(); err != nil {
		return unavailable
	}
	_ = cmd.Process.Release()
	timeout, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	for timeout.Err() == nil {
		if _, err = Request(timeout, dir, "snapshot", ""); err == nil {
			return nil
		}
		select {
		case <-timeout.Done():
		case <-time.After(100 * time.Millisecond):
		}
	}
	return unavailable
}
