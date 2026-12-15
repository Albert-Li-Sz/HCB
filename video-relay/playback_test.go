package main

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func playbackSegment(t testing.TB, s *server, size int) ([]byte, grant) {
	t.Helper()
	d, g := sample()
	for i := len(d); i < size; i++ {
		d = append(d, byte(i*37+i/257))
	}
	g.Size = int64(len(d))
	if s.send("/v1/upload", d, s.token(g)).Code != 200 || s.seal(g) != nil {
		t.Fatal("stage/seal")
	}
	g.Op = "read"
	g.Hash = fmt.Sprintf("%x", sha256.Sum256(d))
	return d, g
}

// Exercise the real signed request handler and byte comparison. The first
// request is untimed so this specifically measures subsequent seeks.
func BenchmarkVerifiedRange(b *testing.B) {
	s := fixture(b)
	d, g := playbackSegment(b, s, 9<<20)
	const span = 64 << 10
	read := func(i int) {
		start := (i * 37123) % (len(d) - span)
		res := s.get(g, fmt.Sprintf("bytes=%d-%d", start, start+span-1))
		if res.Code != http.StatusPartialContent || !bytes.Equal(res.Body.Bytes(), d[start:start+span]) {
			b.Fatal("bad range", res.Code)
		}
	}
	read(0)
	b.ReportAllocs()
	b.SetBytes(span)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		read(i)
	}
}

func TestSeekCacheRechecksClaimsAndDisk(t *testing.T) {
	s := fixture(t)
	data, g := playbackSegment(t, s, 300000)
	get := func() {
		w := s.get(g, "bytes=777-131072")
		if w.Code != 206 || !bytes.Equal(w.Body.Bytes(), data[777:131073]) {
			t.Fatal(w.Code)
		}
	}
	get()
	entry := s.seeks.entries[g.ID]
	get()
	if entry == nil || s.seeks.entries[g.ID] != entry || s.seeks.used != g.Size || entry.readers != 0 {
		t.Fatal("cache reuse")
	}
	bad := g
	bad.Expires = 1
	if s.get(bad, "bytes=0-10").Code != 403 {
		t.Fatal("expired grant")
	}
	bad = g
	bad.Hash = fmt.Sprintf("%064d", 1)
	if s.get(bad, "bytes=0-10").Code != 503 {
		t.Fatal("wrong hash served")
	}
	get()
	s.seeks.expire(time.Now().Add(seekLifetime))
	if s.seeks.used != 0 || s.seeks.slots != 0 {
		t.Fatal("unused snapshots kept")
	}
	get()
	// A same-size replacement with the same mtime must not hit the old entry.
	path := s.file(g.ID)
	when := s.seeks.entries[g.ID].info.ModTime()
	if err := os.WriteFile(path+".new", make([]byte, len(data)), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path+".new", when, when); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path+".new", path); err != nil {
		t.Fatal(err)
	}
	if s.get(g, "bytes=0-10").Code != 503 {
		t.Fatal("bad file served")
	}
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	get()
	if err := s.erase(g.ID); err != nil {
		t.Fatal(err)
	}
	if s.get(g, "bytes=0-10").Code != 404 || s.seeks.used != 0 {
		t.Fatal("deleted file reused")
	}
}

func TestBoundedSeekCacheAndContendedReaders(t *testing.T) {
	s := fixture(t)
	d, g := playbackSegment(t, s, 128<<10)
	hold := s.openPlayback(g, true)
	if hold == nil {
		t.Fatal("open")
	}
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res := s.get(g, "bytes=512-2099")
			if res.Code != 206 || !bytes.Equal(res.Body.Bytes(), d[512:2100]) {
				t.Error("corrupt seek")
			}
		}()
	}
	wg.Wait()
	s.seeks.forget(g.ID)
	if s.seeks.used != g.Size || s.seeks.slots != 1 {
		t.Fatal("active reader not accounted for")
	}
	hold.close()
	if s.seeks.used != 0 || s.seeks.slots != 0 {
		t.Fatal("leaked snapshot")
	}
	s.seeks.used = seekBudget
	if w := s.get(g, "bytes=0-99"); w.Code != 206 || !bytes.Equal(w.Body.Bytes(), d[:100]) || len(s.seeks.entries) != 0 {
		t.Fatal("streaming fallback failed")
	}
}

func TestSegmentWriteBoundaries(t *testing.T) {
	s := fixture(t)
	for i, n := range []int{12, 13, (128 << 10) - 1, 128 << 10, (128 << 10) + 1, 512 << 10} {
		d, g := sample()
		data := make([]byte, n)
		copy(data, d)
		g.ID = fmt.Sprintf("%032x", i)
		g.Size = int64(n)
		if s.send("/v1/upload", data, s.token(g)).Code != 200 {
			t.Fatal("write", n)
		}
		if i == 1 {
			// Stale checksum left by an interrupted seal, before the data moved.
			if err := os.MkdirAll(filepath.Dir(s.file(g.ID)), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(s.file(g.ID)+".sha", []byte("stale"), 0600); err != nil {
				t.Fatal(err)
			}
		}
		if err := s.seal(g); err != nil {
			t.Fatal(err)
		}
		checksum, err := os.ReadFile(s.file(g.ID) + ".sha")
		if err != nil || string(checksum) != fmt.Sprintf("%x", sha256.Sum256(data)) {
			t.Fatal("digest", n)
		}
		if err := s.seal(g); err != nil {
			t.Fatal("retry", err)
		}
	}
	if writeSegment(io.Discard, make([]byte, 12), bytes.NewReader([]byte{1, 2}), 17) == nil {
		t.Fatal("accepted truncated upload")
	}
}

func TestRotationNeverRecyclesAReaderOrReturnsPadding(t *testing.T) {
	s := fixture(t)
	data, g := playbackSegment(t, s, (1<<20)+37)
	// Force eviction on every new object while leaving exactly one slot.
	s.seeks.slots = seekSlots - 1
	first := s.openPlayback(g, true)
	if first == nil {
		t.Fatal("open")
	}
	previous := s.seeks.entries[g.ID]
	next := g
	next.ID = fmt.Sprintf("%032x", 2)
	nextData := bytes.Repeat([]byte{42}, len(data)+73)
	next.Size = int64(len(nextData))
	next.Hash = fmt.Sprintf("%x", sha256.Sum256(nextData))
	path := s.file(next.ID)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, nextData, 0600); err != nil {
		t.Fatal(err)
	}
	if w := s.get(next, "bytes=0-99"); w.Code != 206 || !bytes.Equal(w.Body.Bytes(), nextData[:100]) {
		t.Fatal("busy fallback")
	}
	if !bytes.Equal(previous.data, data) || previous.retired {
		t.Fatal("in-flight data overwritten")
	}
	first.close()
	if w := s.get(next, "bytes=0-"); w.Code != 206 || !bytes.Equal(w.Body.Bytes(), nextData) {
		t.Fatal("stale bytes or padding")
	}
	replacement := s.seeks.entries[next.ID]
	if !previous.retired || replacement == nil || &previous.data[0] != &replacement.data[0] {
		t.Fatal("idle buffer not reused")
	}
	if s.seeks.used != int64(cap(replacement.data)) || s.seeks.used > seekBudget {
		t.Fatal("capacity accounting")
	}
}
