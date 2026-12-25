package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

func fixture(t testing.TB) *server {
	t.Helper()
	s, err := newStorage(t.TempDir(), "", 1)
	if err != nil {
		t.Fatal(err)
	}
	return &server{storage: s, key: []byte(strings.Repeat("t", 32)), origin: "http://localhost:9999"}
}
func (s *server) token(g grant) string {
	raw, _ := json.Marshal(g)
	b := base64.RawURLEncoding.EncodeToString(raw)
	m := hmac.New(sha256.New, s.key)
	m.Write([]byte(b))
	return b + "." + hex.EncodeToString(m.Sum(nil))
}
func (s *server) send(path string, data []byte, key string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", path, bytes.NewReader(data))
	r.Header.Set("Authorization", "Bearer "+key)
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	return w
}
func (s *server) get(g grant, rg string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", "/v1/media?ticket="+s.token(g), nil)
	r.Header.Set("Range", rg)
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	return w
}
func sample() ([]byte, grant) {
	d := []byte("1234ftypmp42abcdefghijklmnop")
	return d, grant{Op: "upload", ID: strings.Repeat("1", 32), Expires: time.Now().Unix() + 600, Mime: "video/mp4", Size: int64(len(d))}
}
func TestGrantAndMedia(t *testing.T) {
	s := fixture(t)
	d, g := sample()
	key := s.token(g)
	if s.send("/v1/status", nil, key).Code != 403 {
		t.Fatal("upload could control")
	}
	for _, badGrant := range []grant{{ID: "../data", Op: "upload", Expires: g.Expires}, {ID: g.ID, Op: "upload", Expires: 1}, {ID: g.ID, Op: "read", Expires: g.Expires}} {
		if s.send("/v1/upload", d, s.token(badGrant)).Code != 401 {
			t.Fatal("bad grant accepted")
		}
	}
	if s.send("/v1/upload", d, key+"bad").Code != 401 || s.send("/v1/upload", d[1:], key).Code != 413 || s.send("/v1/upload", make([]byte, len(d)), key).Code != 415 {
		t.Fatal("input validation")
	}
	s.reserve = 1 << 60
	if s.send("/v1/upload", d, key).Code != 507 {
		t.Fatal("reserve")
	}
	s.reserve = 1
	if s.send("/v1/upload", d, key).Code != 200 || s.send("/v1/upload", d, key).Code != 409 {
		t.Fatal("write or replay")
	}
	g.Op = "read"
	if s.get(g, "").Code != 404 {
		t.Fatal("read before authorization")
	}
	payload, _ := json.Marshal(map[string]string{"ticket": key})
	if s.send("/v1/seal", payload, string(s.key)).Code != 200 {
		t.Fatal("commit failed")
	}
	if w := s.get(g, "bytes=1-4"); w.Code != 206 || !bytes.Equal(w.Body.Bytes(), d[1:5]) {
		t.Fatal("range read")
	}
	if s.get(g, "bytes=4096-").Code != 416 {
		t.Fatal("bad range")
	}
	if s.erase(g.ID) != nil || s.get(g, "").Code != 404 {
		t.Fatal("delete")
	}
}
func TestQueueCountsSurviveRestart(t *testing.T) {
	dir := t.TempDir()
	s, err := newStorage(dir, "", 1)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 257; i++ {
		id := fmt.Sprintf("%032x", i)
		if err := s.enqueue(id, "copy"); err != nil {
			t.Fatal(err)
		}
		if err := s.enqueue(id, "delete"); err != nil {
			t.Fatal(err)
		}
	}
	if s.pending.Load() != 257 {
		t.Fatal("superseded copies should not count twice")
	}
	s, err = newStorage(dir, "", 1)
	if err != nil || s.pending.Load() != 257 {
		t.Fatal("lost durable queue size across restart", err)
	}
}

func TestRemote(t *testing.T) {
	remote := os.Getenv("HCB_TEST_REMOTE")
	if remote == "" {
		t.Skip("use an isolated rclone target")
	}
	s := fixture(t)
	d, g := sample()
	g.ID = fmt.Sprintf("%032x", time.Now().UnixNano())
	// Repeat the same round trip with the panel's settings when the fixture supplies them.
	profile := os.Getenv("HCB_TEST_MANAGED")
	configure := func() {
		if profile == "" {
			s.remote = remote
			return
		}
		var target destination
		if err := json.Unmarshal([]byte(profile), &target); err != nil {
			t.Fatal(err)
		}
		if err := s.configure(t.Context(), target, true); err != nil {
			t.Fatal(err)
		}
		remote = ""
	}
	configure()
	// Simulate remote downtime during commit, then restart against the same disk.
	s.tool = filepath.Join(s.dir, "no-process")
	if s.send("/v1/upload", d, s.token(g)).Code != 200 || s.seal(g) != nil {
		t.Fatal("write")
	}
	s.drain(context.Background())
	g.Op = "read"
	if s.failed.Load() != 1 || s.get(g, "").Code != 200 {
		t.Fatal("outage must not break local playback")
	}
	recovered, err := newStorage(s.dir, remote, 1)
	if err != nil {
		t.Fatal(err)
	}
	s.storage = recovered
	s.drain(context.Background())
	if s.copied.Load() != 1 || s.failed.Load() != 0 || s.pending.Load() != 0 || exists(s.job(g.ID)) {
		t.Fatal("remote copy not verified")
	}
	// Simulate loss of the whole media disk. Only Hydro metadata and the backup survive.
	standby, err := newStorage(t.TempDir(), remote, 1)
	if err != nil {
		t.Fatal(err)
	}
	s.storage = standby
	configure()
	g.Hash = strings.Repeat("0", 64)
	if s.get(g, "").Code == 200 || exists(s.file(g.ID)+".sha") || exists(s.file(g.ID)) {
		t.Fatal("unverified remote data or digest was published")
	}
	g.Hash = fmt.Sprintf("%x", sha256.Sum256(d))
	small := g
	small.Size--
	if s.get(small, "").Code == 200 || exists(s.file(g.ID)) {
		t.Fatal("published a larger object than the reserved space")
	}
	if w := s.get(g, ""); w.Code != 200 || !bytes.Equal(w.Body.Bytes(), d) || s.restored.Load() != 1 {
		t.Fatal("restore")
	}
	wrong := g
	wrong.Hash = strings.Repeat("0", 64)
	if s.get(wrong, "").Code == 200 {
		t.Fatal("incorrect digest accepted")
	}
	if stored, err := os.ReadFile(s.file(g.ID) + ".sha"); err != nil || string(stored) != g.Hash {
		t.Fatal("failed restore replaced the trusted checksum")
	}
	// Bitrot of identical size must be detected before playback too.
	if err = os.WriteFile(s.file(g.ID), make([]byte, len(d)), 0600); err != nil {
		t.Fatal(err)
	}
	if w := s.get(g, "bytes=2-4"); w.Code != 206 || !bytes.Equal(w.Body.Bytes(), d[2:5]) || s.restored.Load() != 2 {
		t.Fatal("corrupt local copy")
	}
	if err = s.erase(g.ID); err != nil {
		t.Fatal(err)
	}
	s.reconcile(context.Background())
	if data, _ := os.ReadFile(s.job(g.ID)); string(data) != "delete" {
		t.Fatal("overrode delete")
	}
	s.drain(context.Background())
	var result bytes.Buffer
	err = s.run(context.Background(), &result, "lsf", s.target(), "--recursive", "--files-only")
	if s.pending.Load() != 0 || exists(s.job(g.ID)) || s.get(g, "").Code != 404 || strings.Contains(result.String(), g.ID) {
		t.Fatalf("remote delete, job pending=%t listing=%s err=%v", exists(s.job(g.ID)), result.String(), err)
	}
}

func TestSealDoesNotReopenPendingDeletion(t *testing.T) {
	s := fixture(t)
	d, g := sample()
	s.remote = "test:bucket"
	if s.send("/v1/upload", d, s.token(g)).Code != 200 || s.seal(g) != nil {
		t.Fatal("setup")
	}
	// Simulate a restart after erase persisted the deletion but before it
	// could unlink the local recording. The original upload grant may retry.
	if err := s.enqueue(g.ID, "delete"); err != nil {
		t.Fatal(err)
	}
	if s.seal(g) == nil {
		t.Error("seal accepted during deletion")
	}
	if job, _ := os.ReadFile(s.job(g.ID)); string(job) != "delete" {
		t.Error("deletion overwritten by a copy")
	}
	g.Op = "read"
	if s.get(g, "").Code != 404 {
		t.Error("recording reopened after deletion")
	}
}

func TestRecoveredDeletionAlsoClearsStagedData(t *testing.T) {
	s := fixture(t)
	d, g := sample()
	s.remote = "test:bucket"
	// No actual remote: simulate a successful external delete after a crash.
	tool, err := exec.LookPath("true")
	if err != nil {
		t.Fatal(err)
	}
	s.tool = tool
	if s.send("/v1/upload", d, s.token(g)).Code != 200 {
		t.Fatal("stage")
	}
	if err := s.enqueue(g.ID, "delete"); err != nil {
		t.Fatal(err)
	}
	if err := s.process(t.Context(), g.ID); err != nil {
		t.Fatal(err)
	}
	if exists(s.job(g.ID)) || exists(s.stage(g.ID)) || exists(s.stage(g.ID)+".sha") || s.seal(g) == nil {
		t.Fatal("delete recovery left staged content that could be committed again")
	}
}

func TestUnreadableQueueBlocksPlaybackAndSeal(t *testing.T) {
	s := fixture(t)
	d, g := sample()
	if s.send("/v1/upload", d, s.token(g)).Code != 200 || s.seal(g) != nil {
		t.Fatal("setup")
	}
	g.Op = "read"
	for _, invalid := range []string{"", "truncated"} {
		if err := marker(s.job(g.ID), invalid); err != nil {
			t.Fatal(err)
		}
		if s.get(g, "bytes=2-4").Code != 503 || s.seal(g) == nil {
			t.Error("unrecognized operation allowed playback or confirmation")
		}
	}
	if err := os.Remove(s.job(g.ID)); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(s.job(g.ID), 0700); err != nil {
		t.Fatal(err)
	}
	if s.get(g, "").Code != 503 || s.seal(g) == nil {
		t.Error("unreadable queue allowed playback or confirmation")
	}
}

func TestSealRejectsDamagedSegment(t *testing.T) {
	for _, retry := range []bool{false, true} {
		for _, damage := range []string{"truncated", "checksum", "content"} {
			t.Run(fmt.Sprintf("retry=%t/%s", retry, damage), func(t *testing.T) {
				s := fixture(t)
				d, g := sample()
				if s.send("/v1/upload", d, s.token(g)).Code != 200 {
					t.Fatal("setup")
				}
				p := s.stage(g.ID)
				if retry {
					if err := s.seal(g); err != nil {
						t.Fatal(err)
					}
					p = s.file(g.ID)
				}
				switch damage {
				case "truncated":
					d = d[:len(d)-1]
				case "checksum":
					p += ".sha"
					d = bytes.Repeat([]byte("x"), 64)
				case "content":
					d[len(d)-1] ^= 1
				}
				if err := os.WriteFile(p, d, 0600); err != nil {
					t.Fatal(err)
				}
				s.remote = "test:bucket"
				if s.seal(g) == nil || exists(s.job(g.ID)) {
					t.Fatal("accepted damaged recording")
				}
			})
		}
	}
}
func TestLoadRecordings(t *testing.T) {
	if os.Getenv("HCB_LOAD") != "1" {
		t.Skip("opt-in load test")
	}
	s := fixture(t)
	concurrency := number("CONCURRENCY", 48)
	srv := httptest.NewUnstartedServer(s)
	// Both endpoints share the same kernel on loopback. Bound the receive
	// side too, before a fast sender fills Darwin's shared buffer pool.
	if runtime.GOOS == "darwin" {
		srv.Config.ConnContext = func(ctx context.Context, conn net.Conn) context.Context {
			if err := conn.(*net.TCPConn).SetReadBuffer(64 << 10); err != nil {
				t.Error(err)
			}
			return ctx
		}
	}
	srv.Start()
	defer srv.Close()
	client := srv.Client()
	client.Timeout = 30 * time.Second
	// Bound loopback buffer growth in the load generator. On macOS 48 simultaneous
	// multi-MiB sends can otherwise run the machine out of kernel network buffers.
	transport := client.Transport.(*http.Transport)
	transport.MaxIdleConnsPerHost = concurrency
	transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		conn, err := (&net.Dialer{}).DialContext(ctx, network, address)
		if err != nil {
			return nil, err
		}
		size := 256 << 10
		if runtime.GOOS == "darwin" {
			size = 64 << 10
		}
		if err := conn.(*net.TCPConn).SetWriteBuffer(size); err != nil {
			conn.Close()
			return nil, err
		}
		return conn, nil
	}
	teams := number("TEAMS", 500)
	streams := teams * 2
	data, g := sample()
	if path := os.Getenv("HCB_LOAD_FILE"); path != "" {
		var e error
		data, e = os.ReadFile(path)
		if e != nil {
			t.Fatal(e)
		}
	} else {
		data = append(data, make([]byte, 1024*1024-len(data))...)
	}
	g.Size = int64(len(data))
	durations := make([]time.Duration, streams)
	q := make(chan int)
	var wg sync.WaitGroup
	begin := time.Now()
	for range concurrency {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for n := range q {
				at := time.Now()
				local := g
				local.ID = fmt.Sprintf("%032x", n)
				// Both tracks of one team share a device grant. Every team
				// goes through the same loopback address and the real IP limit.
				local.Device = fmt.Sprintf("%064x", n/2+1)
				tok := s.token(local)
				payload, _ := json.Marshal(map[string]string{"ticket": tok})
				for _, req := range []struct {
					path, key string
					body      []byte
				}{{"upload", tok, data}, {"seal", string(s.key), payload}} {
					r, _ := http.NewRequest("POST", srv.URL+"/v1/"+req.path, bytes.NewReader(req.body))
					r.Header.Set("Authorization", "Bearer "+req.key)
					res, e := client.Do(r)
					if e != nil {
						t.Error(e)
						break
					}
					_, _ = io.Copy(io.Discard, res.Body)
					res.Body.Close()
					if res.StatusCode != 200 {
						t.Errorf("%s failed %d", req.path, res.StatusCode)
						break
					}
				}
				durations[n] = time.Since(at)
			}
		}()
	}
	for n := range streams {
		q <- n
	}
	close(q)
	wg.Wait()
	elapsed := time.Since(begin)
	sort.Slice(durations, func(i, j int) bool { return durations[i] < durations[j] })
	if s.written.Load() != int64(streams)*g.Size {
		t.Fatal("missing data")
	}
	sum := sha256.Sum256(data)
	// Read every sealed file, but do not allocate an entire archive round in
	// the load generator during a sustained run.
	buf := make([]byte, 256<<10)
	h := sha256.New()
	for i := range streams {
		f, e := os.Open(s.file(fmt.Sprintf("%032x", i)))
		if e != nil {
			t.Fatal(e)
		}
		h.Reset()
		n, e := io.CopyBuffer(h, io.LimitReader(f, g.Size+1), buf)
		closeErr := f.Close()
		if e != nil || closeErr != nil || n != g.Size || !bytes.Equal(h.Sum(nil), sum[:]) {
			t.Fatal("checksum", i, e, closeErr)
		}
	}
	if elapsed > 60*time.Second {
		t.Errorf("recordings did not drain within a 60-second archive interval: %s", elapsed)
	}
	if p95 := durations[streams*95/100]; p95 > time.Duration(number("P95_MS", 3000))*time.Millisecond {
		t.Errorf("upload p95 over configured limit: %s", p95)
	}
	t.Logf("teams=%d streams=%d concurrency=%d bytes=%d wall=%s MiB/s=%.1f p50=%s p95=%s p99=%s", teams, streams, number("CONCURRENCY", 48), s.written.Load(), elapsed, float64(s.written.Load())/(1<<20)/elapsed.Seconds(), durations[streams/2], durations[streams*95/100], durations[streams*99/100])
}

func TestReconcileAndGrantIsolation(t *testing.T) {
	s := fixture(t)
	d, g := sample()
	req := httptest.NewRequest("OPTIONS", "/v1/upload", nil)
	req.Header.Set("Origin", "https://unknown.example")
	w := httptest.NewRecorder()
	s.ServeHTTP(w, req)
	if w.Code != 403 {
		t.Fatal("bad origin")
	}
	if s.send("/v1/upload", d, s.token(g)).Code != 200 || s.seal(g) != nil {
		t.Fatal("write")
	}
	s.remote = "test:bucket"
	s.reconcile(context.Background())
	if op, _ := os.ReadFile(s.job(g.ID)); string(op) != "copy" {
		t.Fatal("untracked backup")
	}
	g.Op = "read"
	g.Hash = strings.Repeat("a", 64)
	if s.get(g, "").Code != 503 {
		t.Fatal("corrupted local data was served")
	}
	if err := s.enqueue(g.ID, "delete"); err != nil {
		t.Fatal(err)
	}
	s.reconcile(context.Background())
	if op, _ := os.ReadFile(s.job(g.ID)); string(op) != "delete" || s.get(g, "").Code != 404 {
		t.Fatal("resurrected recording")
	}
}

func TestEraseDuringUploadKeepsSegmentDeleted(t *testing.T) {
	s := fixture(t)
	data, g := sample()
	in, out := io.Pipe()
	defer in.Close()
	defer out.Close()
	req := httptest.NewRequest("POST", "/v1/upload", in)
	req.ContentLength = g.Size
	req.Header.Set("Authorization", "Bearer "+s.token(g))
	done := make(chan int, 1)
	go func() {
		w := httptest.NewRecorder()
		s.ServeHTTP(w, req)
		done <- w.Code
	}()
	if _, err := out.Write(data[:12]); err != nil {
		t.Fatal(err)
	}
	if err := s.erase(g.ID); err != nil {
		t.Fatal(err)
	}
	if got := s.send("/v1/upload", data, s.token(g)).Code; got != http.StatusConflict {
		t.Fatal("released in-flight quota early", got)
	}
	if _, err := out.Write(data[12:]); err != nil {
		t.Fatal(err)
	}
	out.Close()
	if got := <-done; got != http.StatusConflict || s.reserved.Load() != 0 || s.written.Load() != 0 {
		t.Fatal("canceled upload", got, s.reserved.Load(), s.written.Load())
	}
	if exists(s.stage(g.ID)) || exists(s.stage(g.ID)+".sha") || s.seal(g) == nil {
		t.Fatal("canceled segment published")
	}
}

func TestIndependentSegmentLifetime(t *testing.T) {
	s := fixture(t)
	_, g := sample()
	// Hold the lock as if an offsite restore were still in progress.
	unlock := s.lock(g.ID)
	other := fmt.Sprintf("%032x", 20)
	ready := make(chan struct{})
	go func() {
		s.lock(other)()
		close(ready)
	}()
	select {
	case <-ready:
	case <-time.After(2 * time.Second):
		unlock()
		t.Fatal("blocked unrelated segment")
	}
	unlock()
	var wg sync.WaitGroup
	var n int
	for range 24 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 300 {
				free := s.lock(g.ID)
				n++
				free()
			}
		}()
	}
	wg.Wait()
	if n != 7200 || len(s.locks) != 0 {
		t.Fatal("missing updates or leaked locks", n, len(s.locks))
	}
}

func TestLegacyPlaybackAndRestoreLimits(t *testing.T) {
	s := fixture(t)
	data, g := sample()
	if s.send("/v1/upload", data, s.token(g)).Code != 200 || s.seal(g) != nil {
		t.Fatal("seal")
	}
	expired := g
	expired.Expires = 1
	if s.seal(expired) == nil {
		t.Fatal("expired seal")
	}
	w := httptest.NewRecorder()
	s.serve(w, httptest.NewRequest("GET", "/", nil), expired)
	if w.Code != http.StatusForbidden {
		t.Fatal("expired after waiting", w.Code)
	}
	g.Op = "read"
	if s.get(g, "").Code != 200 {
		t.Fatal("legacy index no longer readable")
	}
	if err := os.WriteFile(s.file(g.ID), make([]byte, len(data)), 0600); err != nil {
		t.Fatal(err)
	}
	if s.get(g, "").Code != 503 || s.get(g, "bytes=0-9").Code != 503 {
		t.Fatal("legacy read bypassed checksum")
	}
	g.Hash = fmt.Sprintf("%x", sha256.Sum256(data))
	s.remote = "test-remote"
	for range cap(s.restores) {
		s.restores <- struct{}{}
	}
	if res := s.get(g, ""); res.Code != 503 || res.Header().Get("Retry-After") == "" || s.reserved.Load() != 0 {
		t.Fatal("restore overload must preserve storage capacity")
	}
	<-s.restores
	s.reserve = 1 << 60
	if s.get(g, "").Code != 507 || s.reserved.Load() != 0 || len(s.restores) != cap(s.restores)-1 {
		t.Fatal("unavailable storage not reported or reservation leaked")
	}
	s.reserve = 1
	s.tool = filepath.Join(s.dir, "no-remote-process")
	if s.get(g, "").Code != 503 || s.reserved.Load() != 0 || len(s.restores) != cap(s.restores)-1 {
		t.Fatal("restore failure leaked capacity")
	}
}
