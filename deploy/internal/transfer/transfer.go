// Package transfer stages a known image on a workstation. One multicast sender
// serves a batch; receivers repair their own missing ranges over HTTP. The
// expected size and SHA-256 come from the approved plan, never from a datagram.
package transfer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"time"
)

// MaxImageSize limits coverage tracking to less than 24 MiB even for a full
// 256 GiB archive. The HCB installer ISO needs about 660 KiB of coverage bits.
const MaxImageSize int64 = 256 << 30

// ErrDigest indicates that the image differed from the approved content.
// The destination must be discarded on any error, including ErrDigest.
var ErrDigest = errors.New("image does not match the approved SHA-256")

type Stream struct {
	ID     string // distinct for every multicast batch, optional for HTTP-only
	SHA256 string // lowercase hex
	Size   int64
	Group  string // 239.x.x.x:port, empty selects HTTP-only
}

// Validate checks the stream without opening any sockets.
func Validate(s Stream) error {
	if s.Size < 1 || s.Size > MaxImageSize {
		return fmt.Errorf("image size must be between 1 and %d bytes", MaxImageSize)
	}
	if len(s.SHA256) != sha256.Size*2 {
		return errors.New("expected a SHA-256 digest")
	}
	for _, c := range s.SHA256 {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return errors.New("SHA-256 must be lowercase hexadecimal")
		}
	}
	if s.Group != "" {
		if s.ID == "" || len(s.ID) > 256 {
			return errors.New("missing or oversized multicast stream ID")
		}
		group, err := netip.ParseAddrPort(s.Group)
		if err != nil || !group.Addr().Is4() || group.Addr().As4()[0] != 239 || group.Port() == 0 {
			return errors.New("use a 239.x.x.x multicast group and a nonzero port")
		}
	}
	return nil
}

// Progress counts unique image bytes. Multicast includes bytes recovered
// with parity; HTTP includes bytes obtained via repair or HTTP-only delivery.
type Progress struct {
	Phase     string // multicast, unicast, repair, verify, done
	Bytes     int64
	Total     int64
	Multicast int64
	HTTP      int64
	Verified  int64
}

// Progress and Wait run synchronously. Keep callbacks short. Wait may block
// during a pause and should return ctx.Err() on cancellation.
type Sender struct {
	Stream         Stream
	Interface      string // OS interface name; empty uses the system route
	BytesPerSecond int64  // total UDP payload rate including parity, zero for no limit
	Progress       func(Progress)
	Wait           func(context.Context) error
}

type Receiver struct {
	Stream         Stream
	Interface      string // OS interface name
	URL            string // HTTP(S) image URL supporting a single byte range
	Header         http.Header
	Client         *http.Client
	BytesPerSecond int64         // HTTP body rate only, zero for no limit
	IdleTimeout    time.Duration // inactivity after first packet, defaults to 5s
	JoinTimeout    time.Duration // first valid packet, defaults to IdleTimeout
	Attempts       int           // HTTP attempts per range, defaults to 3
	OnJoin         func() error  // after joining the group, before receiving
	Progress       func(Progress)
	Wait           func(context.Context) error
}

type observer struct {
	Progress
	report func(Progress)
	wait   func(context.Context) error
	last   time.Time
}

// Sample hooks on phase changes and periodically, never once per packet.
func (o *observer) check(ctx context.Context, phase string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if o.Phase == phase && time.Since(o.last) < 250*time.Millisecond {
		return nil
	}
	if o.wait != nil && phase != "done" {
		if err := o.wait(ctx); err != nil {
			return err
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	o.Phase = phase
	if o.report != nil {
		o.report(o.Progress)
	}
	o.last = time.Now()
	return ctx.Err()
}

// Receive requires a new empty regular file opened for reading and writing.
// It never opens a disk device or installs the image. Only after a nil return
// may the caller use the file. The caller owns cleanup and the file handle.
func Receive(ctx context.Context, dst *os.File, cfg Receiver) error {
	if err := Validate(cfg.Stream); err != nil {
		return err
	}
	if cfg.BytesPerSecond < 0 || cfg.IdleTimeout < 0 || cfg.JoinTimeout < 0 || cfg.Attempts < 0 || cfg.Attempts > 8 {
		return errors.New("invalid receive rate, timeout or attempt count")
	}
	if cfg.URL != "" || cfg.Stream.Group == "" {
		u, err := url.Parse(cfg.URL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
			return errors.New("expected an HTTP(S) image URL without credentials or fragment")
		}
	}
	info, err := dst.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() != 0 {
		return errors.New("image destination must be an empty regular file")
	}
	if cfg.IdleTimeout == 0 {
		cfg.IdleTimeout = 5 * time.Second
	}
	if cfg.JoinTimeout == 0 {
		cfg.JoinTimeout = cfg.IdleTimeout
	}
	if cfg.Attempts == 0 {
		cfg.Attempts = 3
	}
	o := &observer{Progress: Progress{Total: cfg.Stream.Size}, report: cfg.Progress, wait: cfg.Wait}
	var received coverage
	if cfg.Stream.Group != "" {
		received = newCoverage(cfg.Stream.Size)
		if err := listen(ctx, dst, cfg, received, o); err != nil {
			return err
		}
	}
	if o.Bytes < o.Total {
		if err := repair(ctx, dst, cfg, received, o); err != nil {
			return err
		}
	}
	if err := o.check(ctx, "verify"); err != nil {
		return err
	}
	if err := dst.Sync(); err != nil {
		return err
	}
	info, err = dst.Stat()
	if err != nil {
		return err
	}
	if info.Size() != o.Total || o.Bytes != o.Total {
		return errors.New("incomplete image")
	}
	// Verify in file order, independent of packet ordering and HTTP repairs.
	digest := sha256.New()
	buf := make([]byte, 256<<10)
	for o.Verified < o.Total {
		if err := o.check(ctx, "verify"); err != nil {
			return err
		}
		block := buf[:min(int64(len(buf)), o.Total-o.Verified)]
		if _, err := dst.ReadAt(block, o.Verified); err != nil {
			return err
		}
		digest.Write(block)
		o.Verified += int64(len(block))
	}
	if hex.EncodeToString(digest.Sum(nil)) != cfg.Stream.SHA256 {
		return ErrDigest
	}
	return o.check(ctx, "done")
}

// A pacer amortizes timer overhead across short bursts. Never accumulate
// unbounded credit while the user pauses a batch or a source blocks.
type pacer struct {
	rate, burst, bytes int64
	next               time.Time
}

func newPacer(rate int64) pacer {
	return pacer{rate: rate, burst: min(64<<10, max(1, rate/500)), next: time.Now()}
}

func (p *pacer) charge(ctx context.Context, n int) error {
	if p.rate == 0 {
		return ctx.Err()
	}
	p.bytes += int64(n)
	if p.bytes < p.burst {
		return ctx.Err()
	}
	now := time.Now()
	if now.Sub(p.next) > 5*time.Millisecond {
		p.next = now
	}
	p.next = p.next.Add(time.Duration(p.bytes * int64(time.Second) / p.rate))
	p.bytes = 0
	return delay(ctx, p.next.Sub(now))
}

func delay(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return ctx.Err()
	}
}
