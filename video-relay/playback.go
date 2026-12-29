package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"sync"
	"time"
)

// One verified snapshot can serve many browser seeks. Never cache permissions,
// file handles or a boolean "hash OK" for bytes we might later read from disk.
const (
	seekBudget   = 64 << 20
	seekSlots    = 128
	seekLifetime = 30 * time.Second
)

type snapshot struct {
	id, hash      string
	info          os.FileInfo
	data          []byte
	created, last time.Time
	readers       int
	retired       bool
}

type seekCache struct {
	mu      sync.Mutex
	entries map[string]*snapshot
	used    int64 // Includes in-flight reads, including readers of retired snapshots.
	slots   int
}

func (c *seekCache) retire(e *snapshot) {
	delete(c.entries, e.id)
	e.retired = true
	if e.readers == 0 {
		c.used -= int64(cap(e.data))
		c.slots--
	}
}
func (c *seekCache) release(e *snapshot) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e.readers--
	if e.retired && e.readers == 0 {
		c.used -= int64(cap(e.data))
		c.slots--
	}
}

func (c *seekCache) forget(id string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if item := c.entries[id]; item != nil {
		c.retire(item)
	}
}

func (c *seekCache) expire(now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, item := range c.entries {
		if now.Sub(item.created) >= seekLifetime {
			c.retire(item)
		}
	}
}

// The caller holds the object lock. No global mutex is held during file IO or
// hashing. A busy cache falls back to streaming verification with bounded RAM.
func (c *seekCache) acquire(g grant, info os.FileInfo, f *os.File) (item *snapshot, invalid bool) {
	now := time.Now()
	c.mu.Lock()
	if e := c.entries[g.ID]; e != nil {
		if now.Sub(e.created) < seekLifetime && e.hash == g.Hash && e.info.Size() == g.Size &&
			os.SameFile(e.info, info) && e.info.ModTime().Equal(info.ModTime()) {
			e.last = now
			e.readers++
			c.mu.Unlock()
			return e, false
		}
		c.retire(e)
	}
	// Charge the full capacity, including padding. On rotation, recycle
	// an idle victim of the same size class, never a buffer still serving a reader.
	capacity := g.Size
	if capacity >= 1<<20 {
		const unit = 256 << 10
		capacity = (capacity + unit - 1) / unit * unit
	}
	var data []byte
	for c.used+capacity > seekBudget || c.slots >= seekSlots {
		var oldest *snapshot
		for _, e := range c.entries {
			if e.readers == 0 && (oldest == nil || e.last.Before(oldest.last)) {
				oldest = e
			}
		}
		if oldest == nil {
			c.mu.Unlock()
			return nil, false
		}
		c.retire(oldest)
		if int64(cap(oldest.data)) == capacity {
			data = oldest.data[:g.Size]
		}
	}
	c.used += capacity
	c.slots++
	c.mu.Unlock()

	if data == nil {
		data = make([]byte, g.Size, capacity)
	}
	_, err := io.ReadFull(f, data)
	sum := sha256.Sum256(data)
	c.mu.Lock()
	defer c.mu.Unlock()
	if err != nil || hex.EncodeToString(sum[:]) != g.Hash {
		c.used -= capacity
		c.slots--
		return nil, true
	}
	e := &snapshot{id: g.ID, hash: g.Hash, info: info, data: data, created: now, last: now, readers: 1}
	if c.entries == nil {
		c.entries = make(map[string]*snapshot)
	}
	c.entries[g.ID] = e
	return e, false
}

type playback struct {
	io.ReadSeeker
	info  os.FileInfo
	close func()
}

func (s *storage) openPlayback(g grant, partial bool) *playback {
	path := s.file(g.ID)
	file, err := os.Open(path)
	if err != nil {
		return nil
	}
	info, err := file.Stat()
	if err != nil || info.Size() != g.Size || !info.Mode().IsRegular() {
		file.Close()
		return nil
	}
	// Older Hydro indexes omit the digest in the play grant. Verify those
	// segments against the checksum saved at seal time before returning bytes.
	if g.Hash == "" {
		digest, err := os.ReadFile(path + ".sha")
		if err != nil || len(digest) != sha256.Size*2 {
			file.Close()
			return nil
		}
		g.Hash = string(digest)
	}
	if partial && len(g.Hash) == 64 && g.Size > 0 && g.Size <= maxSegmentBytes {
		item, invalid := s.seeks.acquire(g, info, file)
		if item != nil {
			file.Close()
			return &playback{bytes.NewReader(item.data), item.info, func() { s.seeks.release(item) }}
		}
		if invalid {
			file.Close()
			return nil
		}
	}
	h := sha256.New()
	// SectionReader leaves the verified descriptor positioned at byte zero.
	buf := borrowBuffer()
	n, e := io.CopyBuffer(h, io.NewSectionReader(file, 0, g.Size), buf[:])
	recycleBuffer(buf)
	if e != nil || n != g.Size || hex.EncodeToString(h.Sum(nil)) != g.Hash {
		file.Close()
		return nil
	}
	return &playback{file, info, func() { _ = file.Close() }}
}
