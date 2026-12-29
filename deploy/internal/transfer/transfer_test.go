package transfer

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func fixture(size int) ([]byte, Stream) {
	data := make([]byte, size)
	_, _ = rand.New(rand.NewSource(2026)).Read(data)
	return data, Stream{ID: "batch-1", Size: int64(size), SHA256: fmt.Sprintf("%x", sha256.Sum256(data))}
}

func target(t testing.TB) *os.File {
	t.Helper()
	f, err := os.CreateTemp(t.TempDir(), "image-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { f.Close() })
	return f
}

func checkFile(t *testing.T, f *os.File, want []byte) {
	t.Helper()
	got, err := io.ReadAll(f)
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("incorrect stored image, len %d expected %d: %v", len(got), len(want), err)
	}
}

// Never send test traffic on the host's default route.
func loopback(t testing.TB) (string, string) {
	t.Helper()
	nics, err := net.Interfaces()
	if err != nil {
		t.Fatal(err)
	}
	for _, nic := range nics {
		if nic.Flags&net.FlagLoopback == 0 || nic.Flags&net.FlagUp == 0 {
			continue
		}
		addrs, _ := nic.Addrs()
		for _, addr := range addrs {
			ip, ok := addr.(*net.IPNet)
			if !ok || !ip.IP.IsLoopback() || ip.IP.To4() == nil {
				continue
			}
			sock, err := net.ListenUDP("udp4", &net.UDPAddr{IP: ip.IP})
			if err != nil {
				t.Fatal(err)
			}
			defer sock.Close()
			return nic.Name, fmt.Sprintf("239.240.1.2:%d", sock.LocalAddr().(*net.UDPAddr).Port)
		}
	}
	t.Skip("no IPv4 loopback interface")
	return "", ""
}

func TestLoopbackMulticast(t *testing.T) {
	const receivers = 3
	data, stream := fixture(3*stripeSize + 17)
	nic, group := loopback(t)
	stream.Group = group
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	joined := make(chan struct{}, receivers)
	result := make(chan error, receivers)
	var files [receivers]*os.File
	var progress [receivers]Progress
	var httpBytes atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.ServeContent(w, r, "image", time.Time{}, bytes.NewReader(data))
	}))
	defer server.Close()
	for i := range files {
		files[i] = target(t)
		go func() {
			err := Receive(ctx, files[i], Receiver{
				Stream: stream, Interface: nic, URL: server.URL,
				JoinTimeout: 5 * time.Second, IdleTimeout: time.Second,
				OnJoin:   func() error { joined <- struct{}{}; return nil },
				Progress: func(p Progress) { progress[i] = p },
			})
			httpBytes.Add(progress[i].HTTP)
			result <- err
		}()
	}
	for range files {
		select {
		case <-joined:
		case err := <-result:
			t.Fatalf("multicast join failed on %s: %v", nic, err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	var sent Progress
	err := Send(ctx, bytes.NewReader(data), Sender{
		Stream: stream, Interface: nic, BytesPerSecond: 2 << 20,
		Progress: func(p Progress) { sent = p },
	})
	if err != nil || sent.Phase != "done" || sent.Bytes != stream.Size {
		t.Fatalf("send: %v, %+v", err, sent)
	}
	for range files {
		if err := <-result; err != nil {
			t.Fatal(err)
		}
	}
	for i, f := range files {
		p := progress[i]
		if p.Phase != "done" || p.Multicast < stream.Size/2 || p.Verified != stream.Size || p.Multicast+p.HTTP != stream.Size {
			t.Fatalf("receiver %d did not use loopback multicast: %+v", i, p)
		}
		checkFile(t, f, data)
	}
	t.Logf("%d loopback receivers, %d source bytes per receiver, %d HTTP repair bytes total", receivers, stream.Size, httpBytes.Load())
}

func TestJoinAndStallWindows(t *testing.T) {
	data, stream := fixture(2*stripeSize + 1)
	nic, group := loopback(t)
	stream.Group = group
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.ServeContent(w, r, "image", time.Time{}, bytes.NewReader(data))
	}))
	defer server.Close()
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := configureSender(conn, nic); err != nil {
		t.Fatal(err)
	}
	f := target(t)
	var got Progress
	heartbeat := make(chan struct{}, 2)
	result := make(chan error, 1)
	go func() {
		result <- Receive(ctx, f, Receiver{
			Stream: stream, Interface: nic, URL: server.URL,
			JoinTimeout: time.Minute, IdleTimeout: 100 * time.Millisecond,
			Progress: func(p Progress) {
				got = p
				if p.Phase == "multicast" && p.Bytes == 0 {
					select {
					case heartbeat <- struct{}{}:
					default:
					}
				}
			},
		})
	}()
	// The sender can start later than the stall timeout without triggering a
	// fallback. There should be periodic progress while waiting for the batch.
	for range 2 {
		select {
		case <-heartbeat:
		case err := <-result:
			t.Fatalf("unexpected exit before batch start: %v", err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	packet := streamTag(stream).packet(make([]byte, wireSize), dataFrame, 0, data[:frameSize])
	addr := netip.MustParseAddrPort(group)
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	// Send only duplicates. These must not extend the stall timeout.
	for {
		select {
		case <-ticker.C:
			if _, err := conn.WriteToUDPAddrPort(packet, addr); err != nil {
				t.Fatal(err)
			}
		case err := <-result:
			if err != nil || got.Multicast != frameSize || got.HTTP != stream.Size-frameSize || got.Phase != "done" {
				t.Fatalf("failed to repair stalled transfer: %v, %+v", err, got)
			}
			checkFile(t, f, data)
			return
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
}

func TestMulticastLossRepair(t *testing.T) {
	// A late join, duplicate and reordered data, one missing frame, one
	// corrupted frame, a lost short tail and two adjacent losses in one stripe.
	data, stream := fixture(6*stripeSize + 7)
	stream.Group = "239.254.1.1:4567"
	f := target(t)
	o := &observer{Progress: Progress{Total: stream.Size}}
	s := sink{dst: f, progress: o, seen: newCoverage(stream.Size)}
	key := streamTag(stream)
	var delayed []byte
	deliver := func(b []byte) error {
		kind, seq, payload := key.decode(b, stream.Size)
		if kind == 0 || kind == endFrame {
			return nil
		}
		_, err := s.accept(kind, seq, payload)
		return err
	}
	err := sendFrames(context.Background(), bytes.NewReader(data), Sender{Stream: stream}, func(b []byte) error {
		kind, seq, _ := key.decode(b, stream.Size)
		if seq < 64 {
			return nil
		}
		if kind == dataFrame {
			switch seq {
			case 88, 216, 217, 384:
				return nil
			case 129:
				b[len(b)-1] ^= 1
			case 257:
				delayed = bytes.Clone(b)
				return nil
			case 322:
				if err := deliver(delayed); err != nil {
					return err
				}
				if err := deliver(b); err != nil {
					return err
				}
			}
		}
		return deliver(b)
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.flush(); err != nil {
		t.Fatal(err)
	}
	var ranges []string
	var mu sync.Mutex
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-only" || r.Header.Get("Accept-Encoding") != "identity" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		mu.Lock()
		ranges = append(ranges, r.Header.Get("Range"))
		mu.Unlock()
		http.ServeContent(w, r, "image", time.Time{}, bytes.NewReader(data))
	}))
	defer server.Close()
	cfg := Receiver{Stream: stream, URL: server.URL, Header: http.Header{"Authorization": {"Bearer test-only"}}}
	if err := repair(context.Background(), f, cfg, s.seen, o); err != nil {
		t.Fatal(err)
	}
	// Parity also restores a stripe containing just one short final frame.
	want := []string{
		fmt.Sprintf("bytes=0-%d", stripeSize-1),
		fmt.Sprintf("bytes=%d-%d", 216*frameSize, 218*frameSize-1),
	}
	mu.Lock()
	defer mu.Unlock()
	if !reflect.DeepEqual(want, ranges) || o.HTTP != stripeSize+2*frameSize || o.Bytes != stream.Size {
		t.Fatalf("ranges %v, expected %v, progress %+v", ranges, want, o.Progress)
	}
	checkFile(t, f, data)
}

func TestUnicastFallbackAndRetry(t *testing.T) {
	data, stream := fixture(650001)
	for _, mode := range []string{"unicast", "interface unavailable", "no sender"} {
		t.Run(mode, func(t *testing.T) {
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch n := requests.Add(1); n {
				case 1:
					w.WriteHeader(http.StatusServiceUnavailable)
				case 2:
					w.Header().Set("Content-Range", "bytes 0-650000/650001")
					w.Header().Set("Content-Length", "650001")
					w.WriteHeader(http.StatusPartialContent)
					_, _ = w.Write(data[:300000]) // only one complete 256 KiB buffer persisted
				case 3:
					if r.Header.Get("Range") != "bytes=262144-650000" {
						t.Errorf("did not resume at saved offset: %s", r.Header.Get("Range"))
					}
					http.ServeContent(w, r, "image", time.Time{}, bytes.NewReader(data))
				default:
					t.Errorf("unexpected retry %d", n)
				}
			}))
			defer server.Close()
			var got Progress
			var httpPhase string
			cfg := Receiver{Stream: stream, URL: server.URL, Client: server.Client(), Progress: func(p Progress) {
				if p.Phase == "unicast" || p.Phase == "repair" {
					httpPhase = p.Phase
				}
				if got.Bytes > p.Bytes || p.Bytes > p.Total {
					t.Errorf("non-monotonic progress %+v -> %+v", got, p)
				}
				got = p
			}}
			if mode != "unicast" {
				cfg.Interface, cfg.Stream.Group = loopback(t)
				cfg.JoinTimeout = 40 * time.Millisecond
				if mode == "interface unavailable" {
					cfg.Interface = "no-such-hcb-nic"
				}
			}
			f := target(t)
			if err := Receive(context.Background(), f, cfg); err != nil {
				t.Fatal(err)
			}
			wantPhase := "repair"
			if mode == "unicast" {
				wantPhase = "unicast"
			}
			if httpPhase != wantPhase {
				t.Fatalf("expected %s, got %s", wantPhase, httpPhase)
			}
			if got.Phase != "done" || got.HTTP != stream.Size || got.Verified != stream.Size {
				t.Fatal(got)
			}
			checkFile(t, f, data)
		})
	}
}

func TestRejectBadResponses(t *testing.T) {
	data, stream := fixture(4000)
	for _, mode := range []string{"digest", "range", "size", "redirect", "surplus", "denied", "encoding", "retry limit"} {
		t.Run(mode, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				switch mode {
				case "digest":
					_, _ = w.Write(bytes.Repeat([]byte{1}, len(data)))
				case "range":
					w.Header().Set("Content-Range", "bytes 1-4000/4001")
					w.WriteHeader(http.StatusPartialContent)
					_, _ = w.Write(data)
				case "size":
					_, _ = w.Write(data[:100])
				case "redirect":
					http.Redirect(w, r, "/new", http.StatusFound)
				case "surplus":
					w.(http.Flusher).Flush()
					_, _ = w.Write(data)
					_, _ = w.Write([]byte("surplus"))
				case "denied":
					http.Error(w, "private-data", http.StatusForbidden)
				case "encoding":
					w.Header().Set("Content-Encoding", "gzip")
					_, _ = w.Write(data)
				case "retry limit":
					w.WriteHeader(http.StatusInternalServerError)
				}
			}))
			defer server.Close()
			got := Progress{}
			err := Receive(context.Background(), target(t), Receiver{Stream: stream, URL: server.URL + "/private-data", Attempts: 2,
				Progress: func(p Progress) { got = p }})
			if err == nil || strings.Contains(err.Error(), "private-data") || got.Phase == "done" {
				t.Fatalf("bad response %s: %v, %+v", mode, err, got)
			}
			if mode == "digest" && !errors.Is(err, ErrDigest) {
				t.Fatal(err)
			}
			want := int32(1)
			if mode == "retry limit" {
				want = 2
			}
			if calls.Load() != want {
				t.Fatalf("requests %d, want %d", calls.Load(), want)
			}
		})
	}
}

func TestControlHooksAndGuardrails(t *testing.T) {
	data, stream := fixture(120003)
	var called atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called.Store(true)
		_, _ = w.Write(data)
	}))
	defer server.Close()
	cfg := Receiver{URL: server.URL, Stream: stream}
	ctx := context.Background()
	f := target(t)
	if _, err := f.WriteString("keep"); err != nil {
		t.Fatal(err)
	}
	if Receive(ctx, f, cfg) == nil {
		t.Fatal("overwrote existing file")
	}
	device, err := os.OpenFile(os.DevNull, os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer device.Close()
	if Receive(ctx, device, cfg) == nil {
		t.Fatal("accepted a device")
	}
	cfg.Wait = func(context.Context) error { return context.Canceled }
	if !errors.Is(Receive(ctx, target(t), cfg), context.Canceled) || called.Load() {
		t.Fatal("ignored pause callback")
	}
	cfg.Wait = nil
	cfg.BytesPerSecond = 1
	cancelCtx, cancel := context.WithTimeout(ctx, 150*time.Millisecond)
	defer cancel()
	if !errors.Is(Receive(cancelCtx, target(t), cfg), context.DeadlineExceeded) {
		t.Fatal("context did not interrupt rate limiter")
	}
	cfg.Interface, cfg.Stream.Group = loopback(t)
	active, stop := context.WithCancel(ctx)
	defer stop()
	cfg.OnJoin = func() error { stop(); return nil }
	if !errors.Is(Receive(active, target(t), cfg), context.Canceled) {
		t.Fatal("context did not interrupt multicast")
	}
	cfg.Stream.SHA256 = strings.Repeat("0", 64)
	if !errors.Is(sendFrames(ctx, bytes.NewReader(data), Sender{Stream: cfg.Stream}, func([]byte) error { return nil }), ErrDigest) {
		t.Fatal("unexpected digest accepted")
	}
}

func TestPreflight(t *testing.T) {
	data, stream := fixture(2200)
	nic, group := loopback(t)
	stream.Group = group
	ctx := context.Background()
	abort, cancel := context.WithCancel(ctx)
	cancel()
	stopped := errors.New("stopped")
	sender := Sender{Stream: stream, Interface: nic}
	if err := Send(abort, bytes.NewReader(data), sender); !errors.Is(err, context.Canceled) {
		t.Fatal("cancelled batch not stopped")
	}
	if Send(ctx, target(t), sender) == nil || Send(ctx, nil, sender) == nil {
		t.Fatal("accepted an invalid source")
	}
	if err := Send(ctx, bytes.NewReader(data[:100]), sender); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("short source: %v", err)
	}
	sender.Wait = func(context.Context) error { return stopped }
	if err := Send(ctx, bytes.NewReader(data), sender); !errors.Is(err, stopped) {
		t.Fatal("send control ignored")
	}
	f := target(t)
	for _, cfg := range []Receiver{
		{Stream: stream, Interface: nic, Attempts: 9},
		{Stream: stream, Interface: nic, IdleTimeout: -1},
		{Stream: stream, Interface: nic, BytesPerSecond: -1},
		{Stream: stream, Interface: nic, URL: "file:///tmp/example"},
		{Stream: stream, Interface: nic, URL: "https://test@localhost/"},
		{Stream: stream, Interface: nic, URL: "http://localhost/#fragment"},
	} {
		if err := Receive(abort, f, cfg); err == nil || errors.Is(err, context.Canceled) {
			t.Fatalf("invalid receiver configuration accepted: %+v", cfg)
		}
	}
	cfg := Receiver{Stream: stream, Interface: nic, OnJoin: func() error { return stopped }}
	if err := Receive(ctx, f, cfg); !errors.Is(err, stopped) {
		t.Fatalf("failed readiness was ignored: %v", err)
	}
}

type zeroImage struct{}

func (zeroImage) ReadAt(p []byte, offset int64) (int, error) {
	clear(p)
	return len(p), nil
}

func TestBoundedRangeSplit(t *testing.T) {
	const size = maxRange + 17
	h := sha256.New()
	if _, err := io.Copy(h, io.NewSectionReader(zeroImage{}, 0, size)); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ranges := []string{fmt.Sprintf("bytes=0-%d", maxRange-1), fmt.Sprintf("bytes=%d-%d", maxRange, size-1)}
		i := calls.Add(1) - 1
		if i > 1 || r.Header.Get("Range") != ranges[i] {
			t.Errorf("unexpected request %d: %s", i, r.Header.Get("Range"))
			w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
			return
		}
		http.ServeContent(w, r, "image", time.Time{}, io.NewSectionReader(zeroImage{}, 0, size))
	}))
	defer server.Close()
	err := Receive(context.Background(), target(t), Receiver{
		URL: server.URL, Stream: Stream{Size: size, SHA256: fmt.Sprintf("%x", h.Sum(nil))},
	})
	if err != nil || calls.Load() != 2 {
		t.Fatalf("bounded range request count %d: %v", calls.Load(), err)
	}
}

func TestHTTPIdleWatchdog(t *testing.T) {
	// A positive partial read must re-arm the deadline even before a
	// complete write buffer has arrived. EOF must not re-arm it.
	timer := time.NewTimer(time.Hour)
	defer timer.Stop()
	r := progressReader{body: strings.NewReader("x"), timer: timer, timeout: 10 * time.Millisecond}
	var dst [2]byte
	if n, err := io.ReadFull(r, dst[:]); n != 1 || !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatal("unexpected partial response", n, err)
	}
	select {
	case <-timer.C:
	case <-time.After(time.Second):
		t.Fatal("response did not reset watchdog to the inactivity timeout")
	}
	if _, err := r.Read(dst[:]); err != io.EOF || timer.Stop() {
		t.Fatal("empty response incorrectly extended the timeout")
	}
}
