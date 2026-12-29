package transfer

import (
	"bytes"
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"sync"
	"testing"
	"time"
)

// Run with go test -run '^$' -bench BenchmarkDistribution -benchtime=3x .
// Four receivers share one source capped at 8 MiB/s. Count the HTTP bodies,
// UDP headers belonging to our protocol, parity and end markers. TCP, HTTP,
// UDP, IP and link layer headers are excluded. Timings include file sync and
// final SHA-256 verification by every receiver.
func BenchmarkDistribution(b *testing.B) {
	const receivers = 4
	data, image := fixture(2<<20 + 19)
	for _, mode := range []string{"unicast", "multicast"} {
		b.Run(mode, func(b *testing.B) {
			var files [receivers]*os.File
			for i := range files {
				files[i] = target(b)
			}
			var nic string
			stream := image
			if mode == "multicast" {
				nic, stream.Group = loopback(b)
			}
			b.SetBytes(stream.Size * receivers)
			b.ReportAllocs()
			b.ResetTimer()
			var sent, httpBytes int64
			for i := 0; i < b.N; i++ {
				budget := &sharedBudget{pacer: newPacer(8 << 20)}
				runBatch(b, files[:], data, stream, nic, budget)
				sent += budget.sent
				httpBytes += budget.httpBytes
			}
			b.StopTimer()
			b.ReportMetric(float64(sent)/float64(b.N), "source-B/op")
			b.ReportMetric(float64(httpBytes)/float64(b.N), "HTTP-B/op")
		})
	}
}

type sharedBudget struct {
	mu              sync.Mutex
	pacer           pacer
	sent, httpBytes int64
}

func (s *sharedBudget) charge(ctx context.Context, n int, http bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sent += int64(n)
	if http {
		s.httpBytes += int64(n)
	}
	return s.pacer.charge(ctx, n)
}

type budgetWriter struct {
	http.ResponseWriter
	ctx    context.Context
	budget *sharedBudget
}

func (w budgetWriter) Write(p []byte) (int, error) {
	if err := w.budget.charge(w.ctx, len(p), true); err != nil {
		return 0, err
	}
	return w.ResponseWriter.Write(p)
}

func runBatch(b *testing.B, files []*os.File, data []byte, stream Stream, nic string, budget *sharedBudget) {
	b.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.ServeContent(budgetWriter{w, r.Context(), budget}, r, "image", time.Time{}, bytes.NewReader(data))
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	ready := make(chan struct{}, len(files))
	result := make(chan error, len(files))
	for _, dst := range files {
		if err := dst.Truncate(0); err != nil {
			b.Fatal(err)
		}
		go func() {
			var p Progress
			err := Receive(ctx, dst, Receiver{
				Stream: stream, URL: server.URL, Interface: nic,
				Progress: func(v Progress) { p = v },
				OnJoin:   func() error { ready <- struct{}{}; return nil },
			})
			if err == nil && (p.Phase != "done" || p.Verified != stream.Size) {
				b.Errorf("incomplete delivery: %+v", p)
			}
			result <- err
		}()
	}
	if stream.Group != "" {
		for range files {
			select {
			case <-ready:
			case err := <-result:
				b.Fatalf("failed to join multicast: %v", err)
			case <-ctx.Done():
				b.Fatal(ctx.Err())
			}
		}
		conn, err := net.ListenUDP("udp4", &net.UDPAddr{})
		if err != nil {
			b.Fatal(err)
		}
		defer conn.Close()
		if err := configureSender(conn, nic); err != nil {
			b.Fatal(err)
		}
		group := netip.MustParseAddrPort(stream.Group)
		err = sendFrames(ctx, bytes.NewReader(data), Sender{Stream: stream}, func(packet []byte) error {
			if err := budget.charge(ctx, len(packet), false); err != nil {
				return err
			}
			_, err := conn.WriteToUDPAddrPort(packet, group)
			return err
		})
		if err != nil {
			b.Fatal(err)
		}
	}
	for range files {
		if err := <-result; err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkFrameWrites isolates receiver file writes for an ordered stream
// after packet validation. Both paths write identical data to a regular file.
// The full delivery benchmark above also measures sync and SHA-256.
func BenchmarkFrameWrites(b *testing.B) {
	data, image := fixture(stripeSize * 16)
	for _, mode := range []string{"per-packet", "coalesced"} {
		b.Run(mode, func(b *testing.B) {
			f := target(b)
			s := sink{dst: f, seen: newCoverage(image.Size), progress: &observer{}}
			b.SetBytes(image.Size)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				clear(s.seen)
				s.progress.Progress = Progress{Total: image.Size}
				for off := 0; off < len(data); off += frameSize {
					p := data[off : off+frameSize]
					var err error
					if mode == "per-packet" {
						_, err = f.WriteAt(p, int64(off))
					} else {
						_, err = s.accept(dataFrame, uint32(off/frameSize), p)
					}
					if err != nil {
						b.Fatal(err)
					}
				}
				if err := s.flush(); err != nil {
					b.Fatal(err)
				}
			}
			b.StopTimer()
			got := make([]byte, len(data))
			if _, err := f.ReadAt(got, 0); err != nil || !bytes.Equal(got, data) {
				b.Fatal("incorrect staged bytes")
			}
		})
	}
}
