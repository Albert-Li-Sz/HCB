package labremote

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
)

const handshakeTimeout = 15 * time.Second

type connection interface {
	Session() (session, error)
	Filesystem() (remoteFS, error)
	Close() error
}

type session interface {
	Output(stdout, stderr io.Writer)
	Start(string) error
	RequestPty(string, int, int, ssh.TerminalModes) error
	StdinPipe() (io.WriteCloser, error)
	Shell() error
	Wait() error
	WindowChange(int, int) error
	Close() error
}

type sshConnection struct {
	*ssh.Client
	stop func() bool
}

func (c *sshConnection) Session() (session, error) {
	s, err := c.NewSession()
	if err != nil {
		return nil, err
	}
	return &sshSession{s}, nil
}

func (c *sshConnection) Filesystem() (remoteFS, error) {
	client, err := sftp.NewClient(c.Client)
	if err != nil {
		return nil, err
	}
	return &sftpFS{client}, nil
}

func (c *sshConnection) Close() error {
	c.stop()
	return c.Client.Close()
}

type sshSession struct{ *ssh.Session }

func (s *sshSession) Output(stdout, stderr io.Writer) {
	s.Stdout, s.Stderr = stdout, stderr
}

func newConnector(knownHostsFile string) (connector, error) {
	if knownHostsFile == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, fmt.Errorf("locate SSH known_hosts: %w", err)
		}
		knownHostsFile = filepath.Join(home, ".ssh", "known_hosts")
	}
	if !filepath.IsAbs(knownHostsFile) {
		return nil, errors.New("SSH known_hosts path must be absolute")
	}
	if _, err := knownhosts.New(knownHostsFile); err != nil {
		return nil, fmt.Errorf("load SSH known_hosts: %w", err)
	}
	return func(ctx context.Context, asset Asset) (connection, error) {
		// A locally approved key change or revocation applies to the next direct connection.
		hostKeys, err := knownhosts.New(knownHostsFile)
		if err != nil {
			return nil, &operationError{code: "known_hosts_unavailable", err: fmt.Errorf("load SSH known_hosts: %w", err)}
		}
		return dialSSH(ctx, asset, hostKeys, dialAgent)
	}, nil
}

func dialSSH(ctx context.Context, asset Asset, hostKeys ssh.HostKeyCallback, localAgent func(context.Context) (net.Conn, error)) (connection, error) {
	handshake, cancel := context.WithTimeout(ctx, handshakeTimeout)
	defer cancel()
	address := net.JoinHostPort(asset.Host, strconv.Itoa(asset.Port))
	raw, err := (&net.Dialer{}).DialContext(handshake, "tcp", address)
	if err != nil {
		if handshake.Err() == context.DeadlineExceeded && ctx.Err() == nil {
			return nil, tagged("connection_timeout", "timed out connecting to SSH")
		}
		return nil, &operationError{code: "unreachable", err: err}
	}
	stop := context.AfterFunc(ctx, func() { _ = raw.Close() })
	success := false
	defer func() {
		if !success {
			stop()
			_ = raw.Close()
		}
	}()
	deadline, _ := handshake.Deadline()
	if err := raw.SetDeadline(deadline); err != nil {
		return nil, err
	}

	var agentConn net.Conn
	var stopAgent func() bool
	defer func() {
		if stopAgent != nil {
			stopAgent()
		}
		if agentConn != nil {
			_ = agentConn.Close()
		}
	}()
	var agentErr error
	usedAgent := false
	config := &ssh.ClientConfig{
		User: asset.User,
		HostKeyCallback: func(host string, peer net.Addr, key ssh.PublicKey) error {
			err := hostKeys(host, peer, key)
			if err == nil {
				return nil
			}
			var unknown *knownhosts.KeyError
			var revoked *knownhosts.RevokedError
			switch {
			case errors.As(err, &revoked):
				return tagged("host_key_revoked", "SSH host key is revoked")
			case errors.As(err, &unknown) && len(unknown.Want) == 0:
				return tagged("host_key_unknown", "SSH host has no approved key in known_hosts")
			case errors.As(err, &unknown):
				return tagged("host_key_changed", "SSH host key differs from known_hosts")
			default:
				return &operationError{code: "host_key_rejected", err: err}
			}
		},
		Auth: []ssh.AuthMethod{ssh.PublicKeysCallback(func() ([]ssh.Signer, error) {
			conn, err := localAgent(handshake)
			if err != nil {
				agentErr = tagged("agent_unavailable", "local SSH identity agent is unavailable")
				return nil, agentErr
			}
			agentConn = conn
			stopAgent = context.AfterFunc(handshake, func() { _ = conn.Close() })
			signers, err := agent.NewClient(conn).Signers()
			if err != nil {
				agentErr = tagged("agent_unavailable", "could not read identities from the local SSH agent")
				return nil, agentErr
			}
			if len(signers) == 0 {
				agentErr = tagged("agent_empty", "local SSH agent contains no identities")
				return nil, agentErr
			}
			usedAgent = true
			return signers, nil
		})},
	}

	conn, requests, channels, err := ssh.NewClientConn(raw, address, config)
	if err != nil {
		if agentErr != nil {
			return nil, agentErr
		}
		if handshake.Err() == context.DeadlineExceeded && ctx.Err() == nil {
			return nil, tagged("connection_timeout", "SSH handshake timed out")
		}
		if strings.Contains(err.Error(), "unable to authenticate") {
			return nil, tagged("auth_failed", "SSH server did not accept an agent identity")
		}
		return nil, err
	}
	if !usedAgent {
		_ = conn.Close()
		return nil, tagged("auth_failed", "SSH server did not require public-key authentication")
	}
	if err := raw.SetDeadline(time.Time{}); err != nil {
		_ = conn.Close()
		return nil, err
	}
	success = true
	return &sshConnection{Client: ssh.NewClient(conn, requests, channels), stop: stop}, nil
}

type limitedOutput struct {
	data      []byte
	truncated bool
}

func (o *limitedOutput) Write(p []byte) (int, error) {
	retained := min(len(p), outputLimit-len(o.data))
	o.data = append(o.data, p[:retained]...)
	o.truncated = o.truncated || retained != len(p)
	return len(p), nil
}

func runCommand(ctx context.Context, conn connection, asset Asset, command string) Result {
	s, err := conn.Session()
	if err != nil {
		return failure(ctx, asset.ID, "session_failed", err)
	}
	defer s.Close()
	var stdout, stderr limitedOutput
	s.Output(&stdout, &stderr)
	if err := ctx.Err(); err != nil {
		return failure(ctx, asset.ID, "canceled", err)
	}
	// SSH passes this exact string to the authorized remote account's configured shell.
	err = s.Start(command)
	if err == nil {
		err = s.Wait()
	}
	res := sessionResult(ctx, asset.ID, err)
	res.Stdout, res.Stderr = string(stdout.data), string(stderr.data)
	res.Truncated = stdout.truncated || stderr.truncated
	return res
}

func sessionResult(ctx context.Context, assetID string, err error) Result {
	if err == nil {
		code := 0
		return Result{AssetID: assetID, Status: "ok", ExitCode: &code}
	}
	var exited *ssh.ExitError
	if errors.As(err, &exited) {
		code := exited.ExitStatus()
		return Result{AssetID: assetID, Status: "failed", Code: "remote_exit", Message: err.Error(), ExitCode: &code}
	}
	res := failure(ctx, assetID, "session_interrupted", err)
	res.Status = "outcome_unknown"
	return res
}
