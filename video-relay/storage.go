package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

type storage struct {
	seeks                                      seekCache
	dir, remote, tool                          string
	reserve                                    int64
	reserved                                   atomic.Int64
	pending, failed, written, copied, restored atomic.Int64
	locks                                      [256]sync.Mutex
	notify                                     chan struct{}
	busy                                       atomic.Bool
}

func newStorage(dir, remote string, reserve int64) (*storage, error) {
	s := &storage{dir: dir, remote: strings.TrimRight(remote, "/"), reserve: reserve, tool: value("RCLONE", "rclone"), notify: make(chan struct{}, 1)}
	if remote != "" {
		if _, err := exec.LookPath(s.tool); err != nil {
			return nil, err
		}
	}
	for _, f := range []string{"stage", "data", "queue"} {
		if err := os.MkdirAll(filepath.Join(dir, f), 0700); err != nil {
			return nil, err
		}
	}
	return s, nil
}
func (s *storage) lock(id string) func() {
	l := &s.locks[sha256.Sum256([]byte(id))[0]]
	l.Lock()
	return l.Unlock
}
func (s *storage) file(id string) string  { return filepath.Join(s.dir, "data", id[:2], id) }
func (s *storage) stage(id string) string { return filepath.Join(s.dir, "stage", id) }
func (s *storage) job(id string) string   { return filepath.Join(s.dir, "queue", id) }
func (s *storage) free() (int64, error) {
	var stat syscall.Statfs_t
	err := syscall.Statfs(s.dir, &stat)
	return int64(stat.Bavail) * int64(stat.Bsize), err
}
func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}
func atomicFile(path string, write func(io.Writer) error) error {
	if err := writeRenamed(path, write); err != nil {
		return err
	}
	return syncDir(filepath.Dir(path))
}

// Caller must sync the parent directory after publishing all members of the transaction.
func writeRenamed(path string, write func(io.Writer) error) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".writing-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	err = write(tmp)
	if err == nil {
		err = tmp.Sync()
	}
	if e := tmp.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
func marker(path, text string) error {
	return atomicFile(path, func(w io.Writer) error { _, e := io.WriteString(w, text); return e })
}
func exists(path string) bool { _, err := os.Stat(path); return err == nil }
func drop(path string) error {
	e := os.Remove(path)
	if os.IsNotExist(e) {
		return nil
	}
	return e
}
func matches(header []byte, mime string) bool {
	return (mime == "video/mp4" && string(header[4:8]) == "ftyp") || (mime == "video/webm" && bytes.Equal(header[:4], []byte{26, 69, 223, 163}))
}
func (s *storage) admit(n int64) bool {
	v := s.reserved.Add(n)
	free, e := s.free()
	if e != nil || free-v < s.reserve {
		s.reserved.Add(-n)
		return false
	}
	return true
}

// Coalesce short network reads, including the already checked media header.
// Limit retained buffers so a spike cannot pin one per device indefinitely.
var uploadBuffers = make(chan *[128 << 10]byte, 64)

func writeSegment(dst io.Writer, head []byte, src io.Reader, size int64) error {
	var buf *[128 << 10]byte
	select {
	case buf = <-uploadBuffers:
	default:
		buf = new([128 << 10]byte)
	}
	defer func() {
		select {
		case uploadBuffers <- buf:
		default:
		}
	}()
	offset := copy(buf[:], head)
	for size > 0 {
		n := min(size, int64(len(buf)))
		if _, err := io.ReadFull(src, buf[offset:n]); err != nil {
			return err
		}
		written, err := dst.Write(buf[:n])
		if err != nil {
			return err
		}
		if int64(written) != n {
			return io.ErrShortWrite
		}
		offset = 0
		size -= n
	}
	return nil
}

func (s *storage) upload(w http.ResponseWriter, r *http.Request, g grant) {
	if g.Size < 12 || g.Size > 20<<20 || r.ContentLength != g.Size {
		bad(w, 413, "分片大小不符")
		return
	}
	if !s.admit(g.Size) {
		bad(w, 507, "中转磁盘空间不足")
		return
	}
	defer s.reserved.Add(-g.Size)
	var head [12]byte
	if _, e := io.ReadFull(r.Body, head[:]); e != nil || !matches(head[:], g.Mime) {
		bad(w, 415, "录像格式不符")
		return
	}
	hash := sha256.New()
	// Write the body outside the per-object lock, then publish without clobbering another upload.
	tmp, err := os.CreateTemp(filepath.Join(s.dir, "stage"), ".writing-")
	if err != nil {
		bad(w, 507, "无法创建录像")
		return
	}
	defer os.Remove(tmp.Name())
	err = writeSegment(io.MultiWriter(tmp, hash), head[:], r.Body, g.Size)
	if err == nil {
		err = tmp.Sync()
	}
	if e := tmp.Close(); err == nil {
		err = e
	}
	if err != nil {
		bad(w, 503, "写入未完成")
		return
	}
	defer s.lock(g.ID)()
	target := s.stage(g.ID)
	sum := hex.EncodeToString(hash.Sum(nil))
	if exists(target) || exists(s.file(g.ID)) || exists(s.job(g.ID)) {
		bad(w, 409, "已使用的分片凭证")
		return
	}
	// Both files are fsynced before the single directory barrier. A missing
	// checksum after a crash must always prevent sealing.
	err = writeRenamed(target+".sha", func(w io.Writer) error { _, e := io.WriteString(w, sum); return e })
	if err != nil || os.Rename(tmp.Name(), target) != nil || syncDir(filepath.Dir(target)) != nil {
		bad(w, 507, "录像未保存")
		return
	}
	s.written.Add(g.Size)
	respond(w, 200, map[string]any{"id": g.ID, "sha256": sum})
}

// Only Hydro, after a second authorization and quota check, can move a temporary upload to the archive.
func (s *storage) seal(g grant) error {
	defer s.lock(g.ID)()
	dest := s.file(g.ID)
	staged := s.stage(g.ID)
	if err := os.MkdirAll(filepath.Dir(dest), 0700); err != nil {
		return err
	}
	if !exists(dest) {
		info, e := os.Stat(staged)
		if e != nil || info.Size() != g.Size {
			return errors.New("not staged")
		}
		// Keep the durable stage checksum until the archive move succeeds.
		// Reuse its inode where supported. Retry and non-linking volumes
		// use the atomic replacement path (including stale checksum files).
		if e = os.Link(staged+".sha", dest+".sha"); e == nil {
			if e = syncDir(filepath.Dir(dest)); e != nil {
				return e
			}
		} else {
			sha, err := os.ReadFile(staged + ".sha")
			if err != nil {
				return err
			}
			if err = marker(dest+".sha", string(sha)); err != nil {
				return err
			}
		}
		if e = os.Rename(staged, dest); e != nil {
			return e
		}
		_ = drop(staged + ".sha")
	}
	if e := syncDir(filepath.Dir(dest)); e != nil {
		return e
	}
	if s.remote != "" && !exists(dest+".synced") {
		return s.enqueue(g.ID, "copy")
	}
	return nil
}
func (s *storage) enqueue(id, action string) error {
	if e := marker(s.job(id), action); e != nil {
		return e
	}
	select {
	case s.notify <- struct{}{}:
	default:
	}
	return nil
}
func (s *storage) erase(id string) error {
	defer s.lock(id)()
	s.seeks.forget(id)
	path := s.file(id)
	if s.remote != "" {
		if err := s.enqueue(id, "delete"); err != nil {
			return err
		}
	}
	if s.remote == "" && (exists(path+".synced") || exists(s.job(id))) {
		return errors.New("remote not configured")
	}
	for _, p := range []string{path, path + ".sha", path + ".synced", s.stage(id), s.stage(id) + ".sha"} {
		if err := drop(p); err != nil {
			return err
		}
	}
	return nil
}
func (s *storage) remoteFile(id string) string { return s.remote + "/" + id[:2] + "/" + id }
func (s *storage) run(ctx context.Context, w io.Writer, args ...string) error {
	c, stop := context.WithTimeout(ctx, 90*time.Second)
	defer stop()
	cmd := exec.CommandContext(c, s.tool, append([]string{"--retries", "1", "--low-level-retries", "2", "--timeout", "30s"}, args...)...)
	cmd.Stdout = w
	return cmd.Run()
}
func (s *storage) readBack(ctx context.Context, id string, dst io.Writer) error {
	hash := sha256.New()
	sha, err := os.ReadFile(s.file(id) + ".sha")
	if err != nil {
		return err
	}
	if e := s.run(ctx, io.MultiWriter(hash, dst), "cat", s.remoteFile(id)); e != nil {
		return e
	}
	if hex.EncodeToString(hash.Sum(nil)) != string(sha) {
		return errors.New("remote hash mismatch")
	}
	return nil
}
func (s *storage) process(ctx context.Context, id string) error {
	// Recheck the operation after copying. A concurrent deletion always wins.
	action, err := os.ReadFile(s.job(id))
	if err != nil {
		return err
	}
	dest := s.remoteFile(id)
	switch string(action) {
	case "copy":
		if err = s.run(ctx, io.Discard, "copyto", "--ignore-times", s.file(id), dest); err != nil {
			return err
		}
		if err = s.readBack(ctx, id, io.Discard); err != nil {
			return err
		}
	case "delete":
		// Filter by the full, generated object name. Deleting an already absent file is a success.
		if err = s.run(ctx, io.Discard, "delete", s.remote+"/"+id[:2], "--include", "/"+id, "--max-depth", "1"); err != nil {
			return err
		}
	default:
		return errors.New("bad job")
	}
	defer s.lock(id)()
	current, e := os.ReadFile(s.job(id))
	if e != nil || !bytes.Equal(current, action) {
		return e
	}
	if string(action) == "copy" {
		if err = marker(s.file(id)+".synced", "ok"); err != nil {
			return err
		}
		s.copied.Add(1)
	} else {
		for _, p := range []string{s.file(id), s.file(id) + ".sha", s.file(id) + ".synced"} {
			if e := drop(p); e != nil {
				return e
			}
		}
	}
	return drop(s.job(id))
}
func (s *storage) serve(w http.ResponseWriter, r *http.Request, g grant) {
	p := s.file(g.ID)
	unlock := s.lock(g.ID)
	if op, _ := os.ReadFile(s.job(g.ID)); string(op) == "delete" {
		unlock()
		bad(w, 404, "已清理")
		return
	}
	// A newly provisioned standby can recover even if the original disk,
	// including its hashes, is gone. The hash in the grant comes from Hydro's DB.
	partial := r.Method == http.MethodGet && r.Header.Get("Range") != ""
	file := s.openPlayback(g, partial)
	missing := file == nil
	if missing {
		s.seeks.forget(g.ID)
	}
	clean := false
	if missing && s.remote != "" && !exists(s.job(g.ID)) {
		if len(g.Hash) == 64 {
			_, err := hex.DecodeString(g.Hash)
			clean = err == nil && os.MkdirAll(filepath.Dir(p), 0700) == nil && marker(p+".sha", g.Hash) == nil
		} else {
			clean = exists(p + ".synced")
		}
	}
	if clean && s.admit(g.Size) {
		defer s.reserved.Add(-g.Size)
		if atomicFile(p, func(dst io.Writer) error { return s.readBack(r.Context(), g.ID, dst) }) == nil {
			_ = marker(p+".synced", "ok")
			file = s.openPlayback(g, partial)
			missing = file == nil
			if !missing {
				s.restored.Add(1)
			}
		}
	}
	if missing {
		unlock()
		if exists(p) {
			bad(w, 503, "录像校验未通过")
		} else {
			bad(w, 404, "找不到录像")
		}
		return
	}
	unlock()
	defer file.close()
	w.Header().Set("Content-Type", g.Mime)
	if r.URL.Query().Get("download") == "1" {
		w.Header().Set("Content-Disposition", "attachment")
	}
	http.ServeContent(w, r, "", file.info.ModTime(), file)
}

// A crash may occur after the data is durably renamed but before the copy
// job is written. Reconcile once on startup, keeping pending deletions intact.
func (s *storage) reconcile(ctx context.Context) {
	if s.remote == "" {
		return
	}
	for i := 0; i < 256; i++ {
		dir := filepath.Join(s.dir, "data", fmt.Sprintf("%02x", i))
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if ctx.Err() != nil {
				return
			}
			id := entry.Name()
			if !validID(id) || id[:2] != filepath.Base(dir) {
				continue
			}
			unlock := s.lock(id)
			path := s.file(id)
			if !exists(path+".synced") && !exists(s.job(id)) && exists(path+".sha") && exists(path) {
				if err := s.enqueue(id, "copy"); err != nil {
					s.failed.Add(1)
				}
			}
			unlock()
		}
	}
}

func (s *storage) maintain() {
	for _, dir := range []string{"stage", "queue"} {
		root := filepath.Join(s.dir, dir)
		files, _ := os.ReadDir(root)
		for _, f := range files {
			if dir == "queue" && !strings.HasPrefix(f.Name(), ".writing-") {
				continue
			}
			if info, err := f.Info(); err == nil && time.Since(info.ModTime()) > time.Hour {
				_ = drop(filepath.Join(root, f.Name()))
			}
		}
	}
}
func (s *storage) drain(ctx context.Context) {
	if s.remote == "" || !s.busy.CompareAndSwap(false, true) {
		return
	}
	defer s.busy.Store(false)
	jobs, _ := os.ReadDir(filepath.Join(s.dir, "queue"))
	q := make(chan string)
	var wg sync.WaitGroup
	var failed atomic.Int64
	s.pending.Store(int64(len(jobs)))
	for range number("WORKERS", 4) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for id := range q {
				if err := s.process(ctx, id); err != nil {
					failed.Add(1)
				} else {
					s.pending.Add(-1)
				}
			}
		}()
	}
	for _, j := range jobs {
		if ctx.Err() != nil {
			break
		}
		if validID(j.Name()) {
			q <- j.Name()
		}
	}
	close(q)
	wg.Wait()
	s.failed.Store(failed.Load())
}
func (s *storage) worker(ctx context.Context) {
	fast := time.NewTicker(15 * time.Second)
	defer fast.Stop()
	slow := time.NewTicker(15 * time.Minute)
	defer slow.Stop()
	s.maintain()
	s.reconcile(ctx)
	s.drain(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-slow.C:
			s.maintain()
		case <-fast.C:
			s.seeks.expire(time.Now())
			s.drain(ctx)
		case <-s.notify:
			if s.failed.Load() == 0 {
				s.drain(ctx)
			}
		}
	}
}
func (s *storage) probe() (any, error) {
	const n = 50 << 20
	if !s.admit(n) {
		return nil, errors.New("insufficient free space")
	}
	defer s.reserved.Add(-n)
	path := filepath.Join(s.dir, "stage", fmt.Sprintf(".writing-probe-%d", time.Now().UnixNano()))
	defer os.Remove(path)
	start := time.Now()
	h := sha256.New()
	if e := atomicFile(path, func(w io.Writer) error { _, e := io.CopyN(io.MultiWriter(w, h), rand.Reader, n); return e }); e != nil {
		return nil, e
	}
	mid := time.Now()
	f, e := os.Open(path)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	h2 := sha256.New()
	_, e = io.Copy(h2, f)
	if e != nil || !bytes.Equal(h.Sum(nil), h2.Sum(nil)) {
		return nil, errors.New("probe mismatch")
	}
	return map[string]any{"bytes": n, "writeMBps": float64(n) / mid.Sub(start).Seconds() / 1e6, "readMBps": float64(n) / time.Since(mid).Seconds() / 1e6, "at": time.Now().UnixMilli()}, nil
}
