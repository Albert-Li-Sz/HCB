package labremote

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"net"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
)

func makeTestKey(t *testing.T) (ssh.Signer, ed25519.PrivateKey) {
	t.Helper()
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	return signer, private
}

func TestSSHRequiresPinnedHostAndAgentAuthentication(t *testing.T) {
	hostKey, _ := makeTestKey(t)
	otherKey, _ := makeTestKey(t)
	identity, private := makeTestKey(t)
	keyring := agent.NewKeyring()
	if err := keyring.Add(agent.AddedKey{PrivateKey: private}); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name, code string
		key        ssh.PublicKey
		allowNone  bool
	}{
		{name: "approved key and identity", key: hostKey.PublicKey()},
		{name: "unknown host", code: "host_key_unknown"},
		{name: "key changed", key: otherKey.PublicKey(), code: "host_key_changed"},
		{name: "authentication bypass rejected", key: hostKey.PublicKey(), allowNone: true, code: "auth_failed"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			server := &ssh.ServerConfig{
				NoClientAuth: tt.allowNone,
				PublicKeyCallback: func(meta ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
					if meta.User() != "technician" || !bytes.Equal(identity.PublicKey().Marshal(), key.Marshal()) {
						return nil, errors.New("agent identity not approved")
					}
					return nil, nil
				},
			}
			server.AddHostKey(hostKey)
			listener, err := net.Listen("tcp4", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = listener.Close() })
			go func() {
				conn, err := listener.Accept()
				if err != nil {
					return
				}
				defer conn.Close()
				s, channels, requests, err := ssh.NewServerConn(conn, server)
				if err != nil {
					return
				}
				go ssh.DiscardRequests(requests)
				go func() {
					for channel := range channels {
						_ = channel.Reject(ssh.Prohibited, "test requires only the handshake")
					}
				}()
				_ = s.Wait()
			}()
			addr := listener.Addr().(*net.TCPAddr)
			file := filepath.Join(t.TempDir(), "known_hosts")
			known := ""
			if tt.key != nil {
				known = knownhosts.Line([]string{addr.String()}, tt.key) + "\n"
			}
			if err := os.WriteFile(file, []byte(known), 0600); err != nil {
				t.Fatal(err)
			}
			callback, err := knownhosts.New(file)
			if err != nil {
				t.Fatal(err)
			}
			var agentCalls atomic.Int32
			conn, err := dialSSH(t.Context(), Asset{Host: addr.IP.String(), Port: addr.Port, User: "technician"}, callback, func(context.Context) (net.Conn, error) {
				agentCalls.Add(1)
				client, server := net.Pipe()
				go func() {
					defer server.Close()
					_ = agent.ServeAgent(keyring, server)
				}()
				return client, nil
			})
			if tt.code == "" {
				if err != nil || conn == nil || agentCalls.Load() != 1 {
					t.Fatalf("SSH failed: %v", err)
				}
				_ = conn.Close()
				return
			}
			var failure *operationError
			if !errors.As(err, &failure) || failure.code != tt.code || agentCalls.Load() != 0 {
				t.Fatalf("want %q before agent use, received %v", tt.code, err)
			}
		})
	}
}
