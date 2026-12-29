package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A venue with 800 contestants publishing a screen and a camera. Addresses
// and labels stay fixed while the transfer counters advance.
func venueRouter() (*router, []*peer) {
	r := &router{peers: make(map[string]*peer)}
	peers := make([]*peer, 0, 1600)
	for i := range 800 {
		for _, stream := range []string{"screen", "webcam"} {
			p := &peer{contest: fmt.Sprintf("venue/%024x", i/400), device: fmt.Sprintf("%032x", i),
				title: "校际程序设计竞赛", label: fmt.Sprintf("机位 %c-%03d", 'A'+i/100, i%100+1), stream: stream}
			p.rx.Store(uint64(4<<30 + i))
			p.tx.Store(uint64(2<<30 + i))
			r.peers[fmt.Sprintf("%032x", len(peers))] = p
			peers = append(peers, p)
		}
	}
	return r, peers
}

func BenchmarkVenueStreams(b *testing.B) {
	r, peers := venueRouter()
	b.ReportAllocs()
	for b.Loop() {
		peers[1].rx.Add(1000)
		if rows := r.streams(); len(rows) != len(peers) || rows[1].RX != peers[1].rx.Load() {
			b.Fatal("missing or stale stream")
		}
	}
}

// Different operators poll in succession within the same sample window.
// Every request passes through the real session check and contacts a loopback
// Hydro endpoint. Each iteration forces a fresh sample, without a timed sleep.
func BenchmarkVenuePanel(b *testing.B) {
	var verified atomic.Int64
	grant := secret()
	hydro := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var q panelRequest
		if json.NewDecoder(r.Body).Decode(&q) != nil || q.Action != "verify" || r.Header.Get("X-HCB-Relay-Grant") != grant {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		verified.Add(1)
		respond(w, http.StatusOK, map[string]bool{"ok": true})
	}))
	defer hydro.Close()
	for _, operators := range []int{1, 4} {
		b.Run(fmt.Sprintf("Operators%d", operators), func(b *testing.B) {
			r, peers := venueRouter()
			store, err := newStorage(b.TempDir(), "", 1)
			if err != nil {
				b.Fatal(err)
			}
			s := &server{router: r, storage: store, origin: hydro.URL}
			if err := s.initPanel("https://relay.example.org"); err != nil {
				b.Fatal(err)
			}
			s.panel.enabled.Store(true)
			cookies := make([]*http.Cookie, operators)
			for i := range cookies {
				cookies[i] = &http.Cookie{Name: "hcb_admin", Value: secret()}
				s.panel.sessions[cookies[i].Value] = authorization{grant: grant, until: time.Now().Add(time.Hour)}
			}
			before := verified.Load()
			b.ReportAllocs()
			for b.Loop() {
				s.panel.metrics.last = time.Time{}
				for _, p := range peers {
					p.rx.Add(128000)
					p.tx.Add(192000)
				}
				for _, cookie := range cookies {
					req := httptest.NewRequest("POST", "/admin/api", strings.NewReader(`{"action":"metrics"}`))
					req.Header.Set("X-HCB-Admin", "1")
					req.Header.Set("Origin", s.panel.origin)
					req.AddCookie(cookie)
					res := httptest.NewRecorder()
					s.ServeHTTP(res, req)
					if res.Code != http.StatusOK || res.Body.Len() < len(peers)*100 {
						b.Fatal("missing response")
					}
				}
			}
			if n := verified.Load() - before; n != int64(b.N*operators) {
				b.Fatalf("expected one grant check per request, got %d", n)
			}
		})
	}
}

// Isolate control-plane work from ICE setup, networking and codec costs.
func BenchmarkRouter(b *testing.B) {
	r := &router{peers: make(map[string]*peer)}
	c := command{Op: "lease"}
	for i := range 1000 {
		id := fmt.Sprintf("%032x", i)
		r.peers[id] = &peer{}
		c.IDs = append(c.IDs, id)
	}
	b.Run("Count1000", func(b *testing.B) {
		for b.Loop() {
			if pub, sub := r.count(); pub != 1000 || sub != 0 {
				b.Fatal(pub, sub)
			}
		}
	})
	b.Run("Lease1000", func(b *testing.B) {
		for b.Loop() {
			if _, err := r.control(context.Background(), c); err != nil {
				b.Fatal(err)
			}
		}
	})
}

// Measure only byte accounting for one received and one forwarded packet.
// Run with -cpu=1,8 to compare a single publisher to contending publishers.
func BenchmarkPacketCounters(b *testing.B) {
	for _, shared := range []bool{true, false} {
		name := "PerPublisher"
		if shared {
			name = "Shared"
		}
		b.Run(name, func(b *testing.B) {
			var r router
			b.ReportAllocs()
			b.RunParallel(func(pb *testing.PB) {
				var p peer
				rx, tx := &p.rx, &p.tx
				if shared {
					rx, tx = &r.rx, &r.tx
				}
				for pb.Next() {
					rx.Add(1200)
					tx.Add(1200)
				}
			})
		})
	}
}
