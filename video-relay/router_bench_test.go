package main

import (
	"context"
	"fmt"
	"testing"
)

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
