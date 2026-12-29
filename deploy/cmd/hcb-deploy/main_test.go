package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"hcb/deploy/internal/model"
	"hcb/deploy/internal/server"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestOperatorCLIValidation(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "state")
	var out bytes.Buffer
	execute := func(args ...string) error {
		t.Helper()
		out.Reset()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		return run(ctx, args, &out)
	}
	if err := execute(); err != nil || !strings.Contains(out.String(), "--trusted-lan") {
		t.Fatal("incomplete usage")
	}
	for _, action := range []string{"init", "demo", "serve"} {
		if !errors.Is(execute(action, "--help"), flag.ErrHelp) || out.Len() == 0 {
			t.Fatal("missing help")
		}
	}
	for _, args := range [][]string{
		{"invalid"}, {"serve", "arg"}, {"init"},
		{"serve", "--listen", ":8090"},
		{"demo", "--listen", "192.0.2.10:8090"},
		{"demo", "--listen", "0.0.0.0:8090"},
		{"serve", "--listen", "10.20.0.2:8090", "--data", dir},
		{"serve", "--listen", "203.0.113.1:8090", "--trusted-lan"},
		{"serve", "--listen", "127.0.0.1:8090", "--url", "http://10.20.0.2:8090"},
		{"serve", "--key", "missing"}, {"serve", "--cert", "missing"},
		{"serve", "--interface", "not-a-real-hcb-interface"},
		{"demo", "--count", "0"}, {"init", "--data", ""},
	} {
		if err := execute(args...); err == nil || errors.Is(err, context.DeadlineExceeded) {
			t.Fatal("unexpected acceptance:", args)
		}
	}
	if err := execute("init", "--data", dir); err != nil {
		t.Fatal(err)
	}
	secret, err := server.AdminToken(dir)
	if err != nil || !strings.Contains(out.String(), secret) {
		t.Fatal("admin token not initialized")
	}
	if execute("init", "--data", dir) == nil {
		t.Fatal("init overwrote data")
	}
	if err := execute("serve", "--data", dir, "--image", "missing.iso"); err == nil {
		t.Fatal("ISO without boot resources")
	}
}

func TestLocalServer(t *testing.T) {
	for _, mode := range []string{"demo", "serve"} {
		t.Run(mode, func(t *testing.T) {
			ln, err := net.Listen("tcp4", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			address := ln.Addr().String()
			_ = ln.Close()
			dir := t.TempDir()
			input := []string{mode, "--listen", address}
			token := filepath.Join(dir, "demo.key")
			if mode == "demo" {
				input = append(input, "--key-file", token, "--count", "4")
			} else {
				dir = filepath.Join(dir, "data")
				if err = server.Init(dir); err != nil {
					t.Fatal(err)
				}
				input = append(input, "--data", dir)
				token = filepath.Join(dir, "admin.key")
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			result := make(chan error, 1)
			go func() { result <- run(ctx, input, io.Discard) }()
			url := "http://" + address + "/v1/admin/state"
			client := &http.Client{Timeout: time.Second}
			until := time.Now().Add(5 * time.Second)
			for {
				value, e := os.ReadFile(token)
				if e == nil && len(value) == 65 {
					r, _ := http.NewRequest("GET", url, nil)
					r.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(value)))
					resp, e := client.Do(r)
					if e == nil {
						var d model.Dashboard
						e = json.NewDecoder(resp.Body).Decode(&d)
						_ = resp.Body.Close()
						if resp.StatusCode != 200 || e != nil || d.Demo != (mode == "demo") || d.Demo && len(d.Machines) != 4 {
							t.Fatal("unexpected dashboard")
						}
						break
					}
				}
				select {
				case err := <-result:
					t.Fatalf("premature exit: %v", err)
				case <-time.After(20 * time.Millisecond):
				}
				if time.Now().After(until) {
					t.Fatal("server did not listen")
				}
			}
			cancel()
			select {
			case err := <-result:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(12 * time.Second):
				t.Fatal("server did not shut down")
			}
		})
	}
}
