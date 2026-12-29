package seatnetwork

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestLinuxUnixPeerUID(t *testing.T) {
	addr := &net.UnixAddr{Net: "unix", Name: filepath.Join(t.TempDir(), "control.sock")}
	server, err := net.ListenUnix("unix", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	peer, err := net.DialUnix("unix", nil, addr)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	conn, err := server.AcceptUnix()
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if !peerIs(conn, os.Geteuid()) || peerIs(conn, os.Geteuid()+1) {
		t.Fatal("peer credentials not enforced")
	}
}

func TestLinuxSocketLifecycle(t *testing.T) {
	f := newFixture(t)
	w := worker{service: f.service}
	dir := t.TempDir()
	path := filepath.Join(dir, "control.sock")
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- w.serve(ctx, dir, os.Geteuid(), os.Getegid()) }()
	for {
		if st, err := os.Lstat(path); err == nil && st.Mode()&os.ModeSocket != 0 && st.Mode().Perm() == 0660 {
			break
		}
		select {
		case err := <-done:
			t.Fatal("early termination", err)
		case <-ctx.Done():
			t.Fatal("missing control socket")
		case <-time.After(5 * time.Millisecond):
		}
	}
	if st, err := os.Stat(dir); err != nil || st.Mode().Perm() != 0750 {
		t.Fatal("unsafe control directory permissions")
	}
	poll := func() result {
		t.Helper()
		conn, err := net.DialTimeout("unix", path, time.Second)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(time.Second))
		if err := json.NewEncoder(conn).Encode(f.req); err != nil {
			t.Fatal(err)
		}
		var reply struct {
			State result `json:"state"`
		}
		if err := json.NewDecoder(conn).Decode(&reply); err != nil {
			t.Fatal(err)
		}
		return reply.State
	}
	if got := poll(); got != pending {
		t.Fatal("missing pending state", got)
	}
	for {
		got := poll()
		if got == ready {
			break
		}
		if got != pending || ctx.Err() != nil {
			t.Fatal("unexpected activation result", got)
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Error(err)
		}
	case <-time.After(time.Second):
		t.Fatal("listener did not stop")
	}
	if _, err := os.Lstat(path); !os.IsNotExist(err) {
		t.Fatal("stale socket")
	}
}
