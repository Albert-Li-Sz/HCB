package main

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"net/http"
	"testing"
)

// A 108 MiB working set cannot fit in the 64 MiB replay cache. Every seek
// must therefore verify a different file, including when cycling back.
func BenchmarkRangeRotation(b *testing.B) {
	s := fixture(b)
	segments := make([]grant, 12)
	const size = 9 << 20
	for i := range segments {
		head, g := sample()
		data := bytes.Repeat([]byte{byte(i)}, size)
		copy(data, head)
		g.Size = size
		g.ID = fmt.Sprintf("%032x", i)
		if s.send("/v1/upload", data, s.token(g)).Code != 200 || s.seal(g) != nil {
			b.Fatal("upload")
		}
		g.Op = "read"
		g.Hash = fmt.Sprintf("%x", sha256.Sum256(data))
		segments[i] = g
	}
	read := func(i int) {
		w := s.get(segments[i], "bytes=65536-131071")
		out := w.Body.Bytes()
		if w.Code != http.StatusPartialContent || len(out) != 65536 || out[0] != byte(i) || out[len(out)-1] != byte(i) {
			b.Fatal("incorrect segment")
		}
	}
	for i := range segments {
		read(i)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		read(i % len(segments))
	}
}
