// Package labremote connects a Desktop operator to a fixed list of school-managed assets.
package labremote

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	maxAssets      = 512
	maxConcurrency = 16
	maxTimeout     = 1800
	outputLimit    = 64 << 10
)

type Asset struct {
	ID   string `json:"id"`
	Host string `json:"host"`
	Port int    `json:"port"`
	User string `json:"user"`
	OS   string `json:"os"`
	Room string `json:"room,omitempty"`
	Zone string `json:"zone,omitempty"`
	Seat string `json:"seat,omitempty"`
}

type Config struct {
	// Assets is supplied by the Desktop authorization layer, independently of operation requests.
	Assets []Asset
	// KnownHostsFile is trusted local configuration. The default is ~/.ssh/known_hosts.
	KnownHostsFile string
}

type Batch struct {
	Targets        []string `json:"targets"`
	Concurrency    int      `json:"concurrency,omitempty"`
	TimeoutSeconds int      `json:"timeoutSeconds,omitempty"`
}

type CommandRequest struct {
	Batch
	OS      string `json:"os"`
	Command string `json:"command"`
}

type TransferRequest struct {
	Batch
	Direction  string `json:"direction"`
	LocalPath  string `json:"localPath"`
	RemotePath string `json:"remotePath"`
	Overwrite  bool   `json:"overwrite,omitempty"`
	// Contest comes from the local Desktop authorization scope.
	Contest string `json:"-"`
}

// Result reports server-confirmed outcomes separately from transport loss during a remote action.
type Result struct {
	AssetID    string `json:"assetId"`
	Status     string `json:"status"`
	Code       string `json:"code,omitempty"`
	Message    string `json:"message,omitempty"`
	ExitCode   *int   `json:"exitCode,omitempty"`
	Stdout     string `json:"stdout,omitempty"`
	Stderr     string `json:"stderr,omitempty"`
	Truncated  bool   `json:"truncated,omitempty"`
	LocalPath  string `json:"localPath,omitempty"`
	RemotePath string `json:"remotePath,omitempty"`
	Bytes      int64  `json:"bytes,omitempty"`
}

type Client struct {
	assets  map[string]Asset
	connect connector
	ctx     context.Context
	cancel  context.CancelFunc
	workers chan struct{}
}

type connector func(context.Context, Asset) (connection, error)

type operation func(context.Context, connection, Asset) Result

var (
	assetIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$`)
	hostPart       = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)
)

func New(config Config) (*Client, error) {
	connect, err := newConnector(config.KnownHostsFile)
	if err != nil {
		return nil, err
	}
	return newClient(config.Assets, connect)
}

func newClient(assets []Asset, connect connector) (*Client, error) {
	if len(assets) > maxAssets {
		return nil, fmt.Errorf("asset inventory exceeds %d entries", maxAssets)
	}
	index := make(map[string]Asset, len(assets))
	seen := make(map[string]bool, len(assets))
	for _, asset := range assets {
		if !assetIDPattern.MatchString(asset.ID) || strings.HasSuffix(asset.ID, ".") {
			return nil, fmt.Errorf("invalid asset ID %q", asset.ID)
		}
		lowerID := strings.ToLower(asset.ID)
		if seen[lowerID] {
			return nil, fmt.Errorf("duplicate asset ID %q", asset.ID)
		}
		host := strings.ToLower(strings.TrimSuffix(asset.Host, "."))
		if !validHost(host) || asset.Port < 0 || asset.Port > 65535 || !validUser(asset.User) || !validOS(asset.OS) {
			return nil, fmt.Errorf("invalid SSH settings for asset %q", asset.ID)
		}
		asset.Host = host
		if asset.Port == 0 {
			asset.Port = 22
		}
		seen[lowerID], index[asset.ID] = true, asset
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Client{assets: index, connect: connect, ctx: ctx, cancel: cancel, workers: make(chan struct{}, maxConcurrency)}, nil
}

func validHost(host string) bool {
	if addr, err := netip.ParseAddr(host); err == nil {
		return addr.Zone() == ""
	}
	if len(host) > 253 {
		return false
	}
	for _, part := range strings.Split(host, ".") {
		if !hostPart.MatchString(part) {
			return false
		}
	}
	return true
}

func validUser(user string) bool {
	return len(user) > 0 && len(user) <= 128 && utf8.ValidString(user) &&
		!strings.ContainsFunc(user, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) })
}

func validOS(os string) bool {
	return os == "linux" || os == "windows"
}

// Close ends the authorization scope and cancels its in-flight sessions and tasks.
func (c *Client) Close() error {
	c.cancel()
	return nil
}

// Connect verifies network connectivity, the host key and agent authentication.
// Each connection is closed on return. Future operations establish their own connections.
func (c *Client) Connect(ctx context.Context, batch Batch) ([]Result, error) {
	return c.batch(ctx, batch, "", 15, func(_ context.Context, _ connection, asset Asset) Result {
		return Result{AssetID: asset.ID, Status: "ok"}
	})
}

func (c *Client) Run(ctx context.Context, req CommandRequest) ([]Result, error) {
	if !validOS(req.OS) {
		return nil, errors.New("select linux or windows for the command")
	}
	if strings.TrimSpace(req.Command) == "" || len(req.Command) > 8192 ||
		!utf8.ValidString(req.Command) || strings.ContainsRune(req.Command, 0) {
		return nil, errors.New("command must contain 1 to 8192 UTF-8 bytes")
	}
	return c.batch(ctx, req.Batch, req.OS, 60, func(ctx context.Context, conn connection, asset Asset) Result {
		return runCommand(ctx, conn, asset, req.Command)
	})
}

func (c *Client) batch(parent context.Context, batch Batch, targetOS string, defaultSeconds int, run operation) ([]Result, error) {
	if err := c.ctx.Err(); err != nil {
		return nil, errors.New("remote tool authorization scope is closed")
	}
	if len(batch.Targets) == 0 || len(batch.Targets) > maxAssets {
		return nil, fmt.Errorf("select 1 to %d authorized assets", maxAssets)
	}
	n, seconds := batch.Concurrency, batch.TimeoutSeconds
	if n < 0 || n > maxConcurrency || seconds < 0 || seconds > maxTimeout {
		return nil, fmt.Errorf("concurrency must be at most %d and timeout at most %d seconds", maxConcurrency, maxTimeout)
	}
	if n == 0 {
		n = 4
	}
	if seconds == 0 {
		seconds = defaultSeconds
	}
	targets := make([]Asset, len(batch.Targets))
	seen := make(map[string]bool, len(batch.Targets))
	for i, id := range batch.Targets {
		asset, ok := c.assets[id]
		if !ok || seen[id] || targetOS != "" && asset.OS != targetOS {
			return nil, fmt.Errorf("unauthorized, duplicate or incompatible target %q", id)
		}
		seen[id], targets[i] = true, asset
	}

	ctx, cleanup := c.operationContext(parent)
	defer cleanup()
	results := make([]Result, len(targets))
	var workers sync.WaitGroup
	jobs := make(chan int, len(targets))
	for i, asset := range targets {
		jobs <- i
		results[i] = Result{AssetID: asset.ID, Status: "not_started", Code: "canceled"}
	}
	close(jobs)
	for range min(n, len(targets)) {
		workers.Go(func() {
			for i := range jobs {
				if ctx.Err() != nil {
					return
				}
				select {
				case c.workers <- struct{}{}:
				case <-ctx.Done():
					return
				}
				if ctx.Err() == nil {
					results[i] = c.execute(ctx, targets[i], time.Duration(seconds)*time.Second, run)
				}
				<-c.workers
			}
		})
	}
	workers.Wait()
	return results, nil
}

func (c *Client) operationContext(parent context.Context) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(parent)
	stop := context.AfterFunc(c.ctx, cancel)
	if c.ctx.Err() != nil {
		cancel()
	}
	return ctx, func() {
		stop()
		cancel()
	}
}

func (c *Client) execute(parent context.Context, asset Asset, timeout time.Duration, run operation) Result {
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	conn, err := c.connect(ctx, asset)
	if err != nil {
		return failure(ctx, asset.ID, "connection_failed", err)
	}
	defer conn.Close()
	if ctx.Err() != nil {
		return failure(ctx, asset.ID, "canceled", ctx.Err())
	}
	return run(ctx, conn, asset)
}

type operationError struct {
	code string
	err  error
}

func (e *operationError) Error() string { return e.err.Error() }
func (e *operationError) Unwrap() error { return e.err }

func tagged(code, message string) error {
	return &operationError{code: code, err: errors.New(message)}
}

func failure(ctx context.Context, id, code string, err error) Result {
	res := Result{AssetID: id, Status: "failed", Code: code, Message: err.Error()}
	switch ctx.Err() {
	case context.DeadlineExceeded:
		res.Status, res.Code, res.Message = "timeout", "timeout", "operation timed out"
	case context.Canceled:
		res.Status, res.Code, res.Message = "canceled", "canceled", "operation canceled"
	default:
		var detail *operationError
		if errors.As(err, &detail) {
			res.Code = detail.code
		}
	}
	return res
}
