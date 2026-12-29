package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"hcb/deploy/internal/model"
)

type controller struct {
	origin, mac, token string
	http               *http.Client
}

func newController(origin, mac, token string) (*controller, error) {
	t := &http.Transport{
		DialContext:           model.DialContextFor(origin, net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}),
		TLSHandshakeTimeout:   8 * time.Second,
		ResponseHeaderTimeout: 40 * time.Second,
		IdleConnTimeout:       45 * time.Second,
		DisableCompression:    true,
	}
	if b, err := os.ReadFile(runDir + "/ca.pem"); err == nil {
		roots, err := model.ParseDeployCA(b)
		if err != nil || !strings.HasPrefix(origin, "https://") {
			return nil, errors.New("deployment CA requires valid public CA certificates and HTTPS")
		}
		t.TLSClientConfig = &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	client := &http.Client{Transport: t, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return &controller{origin: origin, mac: mac, token: token, http: client}, nil
}

func (c *controller) machine() string {
	return "PC-" + strings.ToUpper(strings.ReplaceAll(c.mac, ":", ""))
}

func (c *controller) header() http.Header {
	return http.Header{"Authorization": {"Bearer " + c.token}, "Content-Type": {"application/json"}}
}

// Only idempotent queries and registration are retried. A claim whose
// response is lost must never be sent a second time.
func (c *controller) call(ctx context.Context, action string, in any, out *model.Plan) error {
	path := "/v1/boot/" + c.machine() + "/" + action
	var free *int64
	if action == "register" {
		path = "/v1/boot/register"
		if inv, ok := in.(model.Inventory); ok {
			free, inv.AvailableRAM = inv.AvailableRAM, nil
			in = inv
		}
	} else if action == "plan" {
		if total, available := memory(read("/proc/meminfo")); total > 0 {
			free = &available
		}
	}
	method := http.MethodGet
	var body []byte
	if in != nil {
		method = http.MethodPost
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = b
	}
	attempts := 1
	timeout := 10 * time.Second
	if action == "claim" {
		timeout = 45 * time.Second
	}
	if action == "register" || action == "plan" {
		attempts = 3
	}
	for try := 0; try < attempts; try++ {
		if try > 0 {
			if err := delay(ctx, time.Second*time.Duration(try)); err != nil {
				return err
			}
		}
		op, cancel := context.WithTimeout(ctx, timeout)
		req, err := http.NewRequestWithContext(op, method, c.origin+path, bytes.NewReader(body))
		if err != nil {
			cancel()
			return errors.New("malformed controller request")
		}
		req.Header = c.header()
		if free != nil {
			req.Header.Set(model.AvailableRAMHeader, strconv.FormatInt(*free, 10))
		}
		resp, err := c.http.Do(req)
		if err != nil {
			cancel()
			if ctx.Err() != nil {
				return ctx.Err()
			}
			continue
		}
		data, err := io.ReadAll(io.LimitReader(resp.Body, 65537))
		resp.Body.Close()
		cancel()
		if resp.StatusCode >= 500 || err != nil {
			continue
		}
		if out == nil && resp.StatusCode == http.StatusNoContent {
			return nil
		}
		if out == nil || resp.StatusCode != http.StatusOK {
			return fmt.Errorf("controller rejected %s (HTTP %d)", action, resp.StatusCode)
		}
		if len(data) > 65536 || json.Unmarshal(data, out) != nil || out.MachineID != c.machine() || out.MAC != c.mac {
			return errors.New("unexpected machine identity or invalid plan")
		}
		return nil
	}
	return fmt.Errorf("controller unavailable for %s", action)
}

func (c *controller) get(ctx context.Context) (model.Plan, error) {
	var p model.Plan
	err := c.call(ctx, "plan", nil, &p)
	return p, err
}

func (c *controller) report(ctx context.Context, batch, phase, message string, n, total int64) error {
	r := model.Report{BatchID: batch, Phase: phase, Message: message, Bytes: n, Total: total}
	return c.call(ctx, "report", r, nil)
}

func (c *controller) imageURL(raw string) bool {
	return raw == c.origin+"/v1/boot/"+c.machine()+"/image"
}

func delay(ctx context.Context, d time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}
