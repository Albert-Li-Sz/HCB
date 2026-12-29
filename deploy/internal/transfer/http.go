package transfer

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"time"
)

// Keep range requests bounded so a timeout cannot force a full image retry.
const maxRange = 32 << 20

// A shared venue can give a healthy client only one 32 KiB turn every few
// seconds. Time out silence, never the sum of waits for a 32 MiB range.
// Five minutes covers a turn for 8192 receivers at 1 MiB/s.
const httpIdle = 5 * time.Minute

type progressReader struct {
	body    io.Reader
	timer   *time.Timer
	timeout time.Duration
}

func (r progressReader) Read(p []byte) (int, error) {
	n, err := r.body.Read(p)
	if n > 0 {
		r.timer.Reset(r.timeout)
	}
	return n, err
}

func (cfg *Receiver) httpPhase() string {
	if cfg.Stream.Group == "" {
		return "unicast"
	}
	return "repair"
}

func repair(ctx context.Context, dst *os.File, cfg Receiver, seen coverage, o *observer) error {
	if err := o.check(ctx, cfg.httpPhase()); err != nil {
		return err
	}
	if cfg.URL == "" {
		return errors.New("incomplete multicast image and no HTTP repair source")
	}
	client := http.Client{}
	if cfg.Client != nil {
		client = *cfg.Client
	}
	if client.Transport == nil {
		// Bypass ambient proxies for the installation network.
		tr := &http.Transport{ResponseHeaderTimeout: 15 * time.Second}
		defer tr.CloseIdleConnections()
		client.Transport = tr
	}
	// Never forward a per-machine token, even to a related hostname.
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	client.Jar = nil
	block := int64(256 << 10)
	if cfg.BytesPerSecond > 0 {
		// Keep progress and pause responsive even on a slow unicast link.
		block = min(block, max(1, cfg.BytesPerSecond/8))
	}
	buf := make([]byte, block)
	p := newPacer(cfg.BytesPerSecond)
	return seen.gaps(o.Total, func(start, end int64) error {
		for start < end {
			until := min(start+maxRange, end)
			for attempt := 0; ; attempt++ {
				if err := o.check(ctx, cfg.httpPhase()); err != nil {
					return err
				}
				next, retry, err := fetch(ctx, &client, dst, cfg, o, &p, buf, start, until)
				if err == nil {
					start = until
					break
				}
				if ctx.Err() != nil {
					return ctx.Err()
				}
				if !retry || attempt+1 >= cfg.Attempts {
					return fmt.Errorf("image range %d-%d: %w", start, until-1, err)
				}
				if err := delay(ctx, 100*time.Millisecond<<attempt); err != nil {
					return err
				}
				start = next
			}
		}
		return nil
	})
}

// fetch returns the first unwritten byte, whether retrying is useful, and
// any error. Never include server response bodies, URLs or tokens in errors.
func fetch(ctx context.Context, client *http.Client, dst *os.File, cfg Receiver, o *observer, p *pacer, buf []byte, start, end int64) (int64, bool, error) {
	// A long pause can expire this request. The control callback uses the
	// parent context so a resume still retries from the last saved offset.
	reqCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	timer := time.AfterFunc(httpIdle, cancel)
	defer timer.Stop()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, cfg.URL, nil)
	if err != nil {
		return start, false, errors.New("invalid image request")
	}
	if cfg.Header != nil {
		req.Header = cfg.Header.Clone()
	}
	req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", start, end-1))
	req.Header.Set("Accept-Encoding", "identity")
	res, err := client.Do(req)
	if err != nil {
		return start, true, errors.New("HTTP image request failed")
	}
	defer res.Body.Close()
	body := progressReader{res.Body, timer, httpIdle}
	switch res.StatusCode {
	case http.StatusPartialContent:
		want := fmt.Sprintf("bytes %d-%d/%d", start, end-1, o.Total)
		if res.Header.Get("Content-Range") != want {
			return start, false, errors.New("unexpected image range")
		}
	case http.StatusOK:
		if start != 0 || end != o.Total {
			return start, false, errors.New("image source ignored Range")
		}
	default:
		retry := res.StatusCode == 408 || res.StatusCode == 429 || res.StatusCode >= 500
		return start, retry, fmt.Errorf("image source returned HTTP %d", res.StatusCode)
	}
	if res.ContentLength >= 0 && res.ContentLength != end-start {
		return start, false, errors.New("unexpected image length")
	}
	if enc := res.Header.Get("Content-Encoding"); res.Uncompressed || (enc != "" && enc != "identity") {
		return start, false, errors.New("unexpected image encoding")
	}
	for start < end {
		if err := o.check(ctx, cfg.httpPhase()); err != nil {
			return start, false, err
		}
		b := buf[:min(int64(len(buf)), end-start)]
		if _, err := io.ReadFull(body, b); err != nil {
			return start, true, errors.New("interrupted image body")
		}
		if err := p.charge(ctx, len(b)); err != nil {
			return start, false, err
		}
		if _, err := dst.WriteAt(b, start); err != nil {
			return start, false, err
		}
		start += int64(len(b))
		o.HTTP += int64(len(b))
		o.Bytes += int64(len(b))
	}
	if res.ContentLength < 0 {
		if _, err := io.ReadFull(body, buf[:1]); err != io.EOF {
			return start, false, errors.New("image body exceeds requested range")
		}
	}
	return end, false, nil
}
