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
