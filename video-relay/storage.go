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
	"net/netip"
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
	uploads                                    uploads
	proxies                                    []netip.Prefix
	seeks                                      seekCache
	dir, remote, tool                          string
	managed                                    atomic.Pointer[destination]
	configuring                                atomic.Bool
	rescan                                     chan struct{}
	reserve                                    int64
	reserved                                   atomic.Int64
	pending, failed, written, copied, restored atomic.Int64
	mu                                         sync.Mutex
	locks                                      map[string]*segmentLock
	restores                                   chan struct{}
	notify                                     chan struct{}
	busy                                       atomic.Bool
	readiness                                  diskReadiness
}

func newStorage(dir, remote string, reserve int64) (*storage, error) {
	s := &storage{dir: dir, rescan: make(chan struct{}, 1), remote: strings.TrimRight(remote, "/"), reserve: reserve, tool: value("RCLONE", "rclone"), notify: make(chan struct{}, 1)}
	s.locks = make(map[string]*segmentLock)
	s.restores = make(chan struct{}, min(8, number("WORKERS", 4)))
	if err := s.loadDestination(); err != nil {
		return nil, err
	}
	if s.target() != "" {
		if _, err := exec.LookPath(s.tool); err != nil {
			return nil, err
		}
	}
	for _, f := range []string{"stage", "data", "queue"} {
		if err := os.MkdirAll(filepath.Join(dir, f), 0700); err != nil {
			return nil, err
		}
	}
	// Count durable jobs once, before any workers can change the queue.
	queue, err := os.Open(filepath.Join(dir, "queue"))
	if err != nil {
		return nil, err
	}
	defer queue.Close()
	var pending int64
	for {
		names, err := queue.Readdirnames(256)
		for _, name := range names {
			if validID(name) {
				pending++
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
	}
	s.pending.Store(pending)
	return s, nil
}

// A slow restore must not hold up the next recording for an unrelated team.
// Count waiters too, so a new lock is never created while an old one is in use.
type segmentLock struct {
	sync.Mutex
	refs int
}

func (s *storage) lock(id string) func() {
	s.mu.Lock()
	l := s.locks[id]
	if l == nil {
		l = &segmentLock{}
		s.locks[id] = l
	}
	l.refs++
	s.mu.Unlock()
	l.Lock()
	return func() {
		l.Unlock()
		s.mu.Lock()
		l.refs--
		if l.refs == 0 {
			delete(s.locks, id)
		}
		s.mu.Unlock()
	}
}
func (s *storage) file(id string) string  { return filepath.Join(s.dir, "data", id[:2], id) }
func (s *storage) stage(id string) string { return filepath.Join(s.dir, "stage", id) }
func (s *storage) job(id string) string   { return filepath.Join(s.dir, "queue", id) }
func (s *storage) free() (int64, error) {
	var stat syscall.Statfs_t
	err := syscall.Statfs(s.dir, &stat)
	return int64(stat.Bavail) * int64(stat.Bsize), err
}

// A signing or WebRTC session can still work when the recording volume is
// read-only. Check the directories used by upload, seal and remote replication.
// Unlink immediately so a crash cannot leave probes in the recording tree.
func checkRecordingDirectory(dir string) error {
	f, err := os.CreateTemp(dir, ".writing-")
	if err != nil {
		return err
	}
	if err = os.Remove(f.Name()); err == nil {
		if _, err = f.Write([]byte{1}); err == nil {
			err = f.Sync()
		}
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	return err
}

type diskReadiness struct {
	sync.Mutex
	sample *diskSample
}
type diskSample struct {
	done  chan struct{}
	at    time.Time
	free  int64
	issue string
}

// Coalesce bursts of device and staff requests. A stuck volume gets one
// outstanding check, never a goroutine per request. Keep the control endpoint
// responsive even when the volume cannot complete a stat or a write.
func (s *storage) recordingDisk() (int64, string) {
	cache := &s.readiness
	cache.Lock()
	current := cache.sample
	if current != nil {
		select {
		case <-current.done:
			if time.Since(current.at) >= 2*time.Second {
				current = nil
			}
		default:
		}
	}
	if current == nil {
		current = &diskSample{done: make(chan struct{})}
		cache.sample = current
		go func(p *diskSample) {
			defer close(p.done)
			p.at = time.Now()
			free, err := s.free()
			if err != nil {
				p.issue = "disk"
				return
			}
			p.free = free
			dirs := []string{"stage", "data"}
			if s.target() != "" {
				dirs = append(dirs, "queue")
			}
			for _, dir := range dirs {
				if checkRecordingDirectory(filepath.Join(s.dir, dir)) != nil {
					p.issue = "write"
					return
				}
			}
		}(current)
	}
	cache.Unlock()
	select {
	case <-current.done:
		return current.free, current.issue
	case <-time.After(500 * time.Millisecond):
		return 0, "disk"
	}
}

const maxSegmentBytes = 20 << 20

// Keep room for at least one complete segment beyond the stop-write reserve.
// The actual upload still reserves its exact size atomically in admit.
func (s *storage) recordingStatus() (free int64, reserved int64, issue string) {
	free, issue = s.recordingDisk()
	reserved = s.reserved.Load()
	if issue != "disk" && free-reserved-s.reserve < maxSegmentBytes {
		issue = "space"
	}
	return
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
type segmentBuffer [256 << 10]byte

var segmentBuffers = make(chan *segmentBuffer, 32)

func borrowBuffer() *segmentBuffer {
	select {
	case b := <-segmentBuffers:
		return b
	default:
		return new(segmentBuffer)
	}
}

func recycleBuffer(b *segmentBuffer) {
	select {
	case segmentBuffers <- b:
	default:
	}
}

func writeSegment(dst io.Writer, head []byte, src io.Reader, size int64) error {
	buf := borrowBuffer()
	defer recycleBuffer(buf)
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
	if g.Size < 12 || g.Size > maxSegmentBytes || r.ContentLength != g.Size {
		bad(w, 413, "分片大小不符")
		return
	}
	if !validID(g.ID) || (g.Device != "" && !hexSecret.MatchString(g.Device)) {
		bad(w, 401, "无效上传凭证")
		return
	}
	release, code := s.uploads.claim(g, sourceAddress(r, s.proxies))
	if code != 0 {
		bad(w, code, "分片正在上传或已达到并发上限")
		return
	}
	defer release()
	// Serialize this check with seal/remove, but never hold an object lock
	// across an untrusted request body. Retain the check before publishing.
	unlock := s.lock(g.ID)
	used := !s.uploads.active(g.ID) || exists(s.stage(g.ID)) || exists(s.file(g.ID)) || exists(s.job(g.ID))
	unlock()
	if used {
		bad(w, 409, "已使用的分片凭证")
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
	if g.Expires <= time.Now().Unix() {
		bad(w, 401, "上传凭证已过期")
		return
	}
	if !s.uploads.active(g.ID) || exists(target) || exists(s.file(g.ID)) || exists(s.job(g.ID)) {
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

// A commit may be retried after a crash, or a remote copy resumed hours
// later. Check the actual bytes before confirming or replacing a backup.
func verifiedSegment(path string, expected int64) (int64, string, error) {
	digest, err := os.ReadFile(path + ".sha")
	if err != nil || len(digest) != sha256.Size*2 {
		return 0, "", errors.New("invalid segment checksum")
	}
	f, err := os.Open(path)
	if err != nil {
		return 0, "", err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() < 12 || info.Size() > maxSegmentBytes ||
		(expected != 0 && expected != info.Size()) {
		return 0, "", errors.New("invalid segment size")
	}
	hash := sha256.New()
	buf := borrowBuffer()
	defer recycleBuffer(buf)
	n, err := io.CopyBuffer(hash, io.LimitReader(f, info.Size()+1), buf[:])
	if err != nil || n != info.Size() || hex.EncodeToString(hash.Sum(nil)) != string(digest) {
		return 0, "", errors.New("segment checksum mismatch")
	}
	return n, string(digest), nil
}

// Only an absent job means the queue is clear. A damaged marker could be
// a pending deletion, so neither confirmation nor playback can ignore it.
func (s *storage) pendingAction(id string) (string, error) {
	data, err := os.ReadFile(s.job(id))
	if os.IsNotExist(err) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	switch string(data) {
	case "delete", "copy":
		return string(data), nil
	default:
		return "", errors.New("invalid queue operation")
	}
}

// Only Hydro, after a second authorization and quota check, can move a temporary upload to the archive.
func (s *storage) seal(g grant) error {
	defer s.lock(g.ID)()
	if g.Expires <= time.Now().Unix() {
		return errors.New("upload grant expired")
	}
	if g.Size < 12 || g.Size > maxSegmentBytes {
		return errors.New("invalid segment size")
	}
	job, err := s.pendingAction(g.ID)
	if err != nil || job == "delete" {
		return errors.New("segment pending removal or queue unavailable")
	}
	dest := s.file(g.ID)
	staged := s.stage(g.ID)
	if err := os.MkdirAll(filepath.Dir(dest), 0700); err != nil {
		return err
	}
	if exists(dest) {
		if _, _, err := verifiedSegment(dest, g.Size); err != nil {
			return err
		}
	} else {
		_, digest, e := verifiedSegment(staged, g.Size)
		if e != nil {
			return e
		}
		// Keep the durable stage checksum until the archive move succeeds.
		// Reuse its inode where supported. Retry and non-linking volumes
		// use the atomic replacement path (including stale checksum files).
		if e = os.Link(staged+".sha", dest+".sha"); e == nil {
			if e = syncDir(filepath.Dir(dest)); e != nil {
				return e
			}
		} else {
			if err = marker(dest+".sha", digest); err != nil {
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
	if s.target() != "" && job == "" && !exists(dest+".synced") {
		return s.enqueue(g.ID, "copy")
	}
	return nil
}
func (s *storage) enqueue(id, action string) error {
	// The caller holds the per-object lock. Replacing a pending copy with
	// a delete must not double count it.
	queued := exists(s.job(id))
	if e := marker(s.job(id), action); e != nil {
		return e
	}
	if !queued {
		s.pending.Add(1)
	}
	select {
	case s.notify <- struct{}{}:
	default:
	}
	return nil
}
func (s *storage) erase(id string) error {
	defer s.lock(id)()
	if s.target() != "" {
		if err := s.enqueue(id, "delete"); err != nil {
			return err
		}
	}
	if s.target() == "" && (exists(s.file(id)+".synced") || exists(s.job(id))) {
		return errors.New("remote not configured")
	}
	return s.eraseLocal(id)
}

// Hold the per-object lock. Recovery must remove both a partial upload and
// any committed copy before the durable delete marker can disappear.
func (s *storage) eraseLocal(id string) error {
	// A writer may still be receiving its request body outside the object lock.
	// Invalidate its reservation before removing files or clearing a delete job.
	s.uploads.cancel(id)
	s.seeks.forget(id)
	path := s.file(id)
	for _, p := range []string{path, path + ".sha", path + ".synced", s.stage(id), s.stage(id) + ".sha"} {
		if err := drop(p); err != nil {
			return err
		}
	}
	if err := syncDir(filepath.Dir(path)); err != nil && !os.IsNotExist(err) {
		return err
	}
	return syncDir(filepath.Dir(s.stage(id)))
}
func (s *storage) remoteFile(id string) string { return s.target() + "/" + id[:2] + "/" + id }
func (s *storage) run(ctx context.Context, w io.Writer, args ...string) error {
	c, stop := context.WithTimeout(ctx, 90*time.Second)
	defer stop()
	if s.managed.Load() != nil {
		args = append([]string{"--config", s.managedFile()}, args...)
	}
	cmd := exec.CommandContext(c, s.tool, append([]string{"--retries", "1", "--low-level-retries", "2", "--timeout", "30s"}, args...)...)
	cmd.Stdout = w
	return cmd.Run()
}

type segmentSink struct {
	dst  io.Writer
	left int64
}

func (w *segmentSink) Write(p []byte) (int, error) {
	if int64(len(p)) > w.left {
		return 0, errors.New("remote segment exceeds reservation")
	}
	n, err := w.dst.Write(p)
	w.left -= int64(n)
	return n, err
}

func (s *storage) readBack(ctx context.Context, id string, size int64, digest string, dst io.Writer) error {
	hash := sha256.New()
	sink := &segmentSink{io.MultiWriter(hash, dst), size}
	if e := s.run(ctx, sink, "cat", s.remoteFile(id)); e != nil {
		return e
	}
	if sink.left != 0 || hex.EncodeToString(hash.Sum(nil)) != digest {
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
		size, digest, err := verifiedSegment(s.file(id), 0)
		if err != nil {
			return err
		}
		if err = s.run(ctx, io.Discard, "copyto", "--ignore-times", s.file(id), dest); err != nil {
			return err
		}
		if err = s.readBack(ctx, id, size, digest, io.Discard); err != nil {
			return err
		}
	case "delete":
		// Filter by the full, generated object name. Deleting an already absent file is a success.
		if err = s.run(ctx, io.Discard, "delete", s.target()+"/"+id[:2], "--include", "/"+id, "--max-depth", "1"); err != nil {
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
	} else if err := s.eraseLocal(id); err != nil {
		return err
	}
	if err := drop(s.job(id)); err != nil {
		return err
	}
	s.pending.Add(-1)
	return nil
}

// TLS and some reverse proxy wrappers do not expose a native ReaderFrom.
// Reuse a bounded buffer in that case, retaining the standard Range/HEAD logic.
type bufferedPlayback struct{ http.ResponseWriter }

func (w bufferedPlayback) ReadFrom(src io.Reader) (int64, error) {
	buf := borrowBuffer()
	defer recycleBuffer(buf)
	return io.CopyBuffer(w.ResponseWriter, src, buf[:])
}

func (s *storage) serve(w http.ResponseWriter, r *http.Request, g grant) {
	if g.Size < 12 || g.Size > maxSegmentBytes {
		bad(w, 400, "分片大小不符")
		return
	}
	p := s.file(g.ID)
	unlock := s.lock(g.ID)
	if g.Expires <= time.Now().Unix() {
		unlock()
		bad(w, 403, "播放凭证已过期")
		return
	}
	op, err := s.pendingAction(g.ID)
	if err != nil {
		unlock()
		bad(w, 503, "暂时无法确认录像状态")
		return
	}
	if op == "delete" {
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
	digest := ""
	if missing && s.target() != "" && op == "" {
		digest = g.Hash
		if digest == "" && exists(p+".synced") {
			saved, _ := os.ReadFile(p + ".sha")
			digest = string(saved)
		}
	}
	if len(digest) == 64 {
		select {
		case s.restores <- struct{}{}:
		default:
			unlock()
			w.Header().Set("Retry-After", "2")
			bad(w, 503, "录像正在恢复，请稍后重试")
			return
		}
		if os.MkdirAll(filepath.Dir(p), 0700) != nil || !s.admit(g.Size) {
			<-s.restores
			unlock()
			bad(w, 507, "中转磁盘空间不足，暂时无法恢复录像")
			return
		}
		// An unsuccessful restore must leave the previous trusted digest intact.
		if atomicFile(p, func(dst io.Writer) error { return s.readBack(r.Context(), g.ID, g.Size, digest, dst) }) == nil &&
			marker(p+".sha", digest) == nil {
			_ = marker(p+".synced", "ok")
			file = s.openPlayback(g, partial)
			missing = file == nil
			if !missing {
				s.restored.Add(1)
			}
		}
		s.reserved.Add(-g.Size)
		<-s.restores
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
	if g.Expires <= time.Now().Unix() {
		bad(w, 403, "播放凭证已过期")
		return
	}
	w.Header().Set("Content-Type", g.Mime)
	if r.URL.Query().Get("download") == "1" {
		w.Header().Set("Content-Disposition", "attachment")
	}
	if _, native := w.(io.ReaderFrom); !native {
		w = bufferedPlayback{w}
	}
	http.ServeContent(w, r, "", file.info.ModTime(), file)
}

// A crash may occur after the data is durably renamed but before the copy
// job is written. Reconcile once on startup, keeping pending deletions intact.
func (s *storage) reconcile(ctx context.Context) {
	if s.target() == "" {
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
	if s.target() == "" || !s.busy.CompareAndSwap(false, true) {
		return
	}
	defer s.busy.Store(false)
	dir, err := os.Open(filepath.Join(s.dir, "queue"))
	if err != nil {
		return
	}
	defer dir.Close()
	jobs, err := dir.Readdirnames(256)
	if len(jobs) == 0 {
		if err == io.EOF {
			s.failed.Store(0)
		}
		return
	}
	q := make(chan string)
	var wg sync.WaitGroup
	var failed atomic.Int64
	for range min(number("WORKERS", 4), len(jobs)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for id := range q {
				if err := s.process(ctx, id); err != nil {
					failed.Add(1)
				}
			}
		}()
	}
	for len(jobs) > 0 && ctx.Err() == nil {
		for _, id := range jobs {
			if ctx.Err() != nil {
				break
			}
			if validID(id) {
				q <- id
			}
		}
		if err != nil {
			break
		}
		jobs, err = dir.Readdirnames(256)
	}
	if err != nil && err != io.EOF {
		failed.Add(1)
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
		case <-s.rescan:
			s.reconcile(ctx)
			s.drain(ctx)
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
	if _, _, issue := s.recordingStatus(); issue != "" {
		return nil, errors.New("recording storage unavailable")
	}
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
