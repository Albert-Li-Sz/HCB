package desk

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
	"time"
)

func sampleBundle(t *testing.T, defect string) []byte {
	t.Helper()
	var data, sums bytes.Buffer
	zw := zip.NewWriter(&data)
	var files []map[string]any
	write := func(name string, body []byte) {
		f, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.Write(body); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"成绩/快照.json", "成绩/CDP.zip", "成绩/主榜.csv", "成绩/全场获奖名单.csv", "受限/录像/分段索引.jsonl"} {
		v := []byte("verified")
		if name == "受限/录像/分段索引.jsonl" {
			v = nil
		}
		digest := fmt.Sprintf("%x", sha256.Sum256(v))
		fmt.Fprintf(&sums, "%s  %s\n", digest, name)
		files = append(files, map[string]any{"path": name, "bytes": len(v), "sha256": digest})
		// A complete ZIP with a valid entry CRC, but a different file than the one listed.
		if defect == "changed" && name == "成绩/CDP.zip" {
			v = []byte("tampered")
		}
		write(name, v)
	}
	manifest, err := json.Marshal(map[string]any{"format": 1, "files": files})
	if err != nil {
		t.Fatal(err)
	}
	write("manifest.json", manifest)
	fmt.Fprintf(&sums, "%x  manifest.json\n", sha256.Sum256(manifest))
	if defect == "checksum" {
		sums.Bytes()[0] ^= 1
	}
	write("SHA256SUMS", sums.Bytes())
	if defect == "extra" {
		write("other", []byte("unexpected"))
	}
	if defect == "duplicate" {
		write("manifest.json", manifest)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return data.Bytes()
}

func TestContestBundleDelivery(t *testing.T) {
	dir := exportHome(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-HCB-Desktop") == "" || r.URL.Path != "/d/trial"+contest+"results/export/bundle" {
			t.Errorf("unexpected request for %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/zip")
		w.Header().Set("Content-Disposition", "attachment; filename=../../wrong.zip")
		w.(http.Flusher).Flush()
		b := sampleBundle(t, r.URL.Query().Get("source"))
		if r.URL.Query().Get("source") == "partial" {
			b = b[:len(b)-32]
		}
		_, _ = w.Write(b)
	}))
	defer server.Close()
	c := client{base: server.URL + "/d/trial", secret: "device", http: server.Client()}
	download := func(source string) response {
		return c.run(t.Context(), "export", input{Path: contest + "results/export/bundle?source=" + source})
	}
	for _, bad := range []string{"partial", "changed", "extra", "checksum", "duplicate"} {
		if got := download(bad); got.Error == "" {
			t.Fatalf("accepted invalid bundle %s", bad)
		}
	}
	if got := download("complete"); got.Error != "" {
		t.Fatal(got.Error)
	}
	list, err := os.ReadDir(dir)
	if err != nil || len(list) != 1 || filepath.Ext(list[0].Name()) != ".zip" {
		t.Fatal("expected only the complete ZIP", list, err)
	}
	info, err := list[0].Info()
	if err != nil || info.Size() != int64(len(sampleBundle(t, "complete"))) || (runtime.GOOS != "windows" && info.Mode().Perm() != 0600) {
		t.Fatal("bad output size or permissions", info, err)
	}
}

// pnpm test:desktop provides the private Hydro preview. Exercise zip.js ZIP64
// and Unicode filenames against the native downloader, including nested ZIPs.
func TestPreviewBundleChecksums(t *testing.T) {
	origin := os.Getenv("HCB_TEST_PREVIEW")
	if origin == "" {
		t.Skip("run with the local contest preview")
	}
	if !regexp.MustCompile("^http://127[.]0[.]0[.]1:[0-9]+$").MatchString(origin) {
		t.Fatal("expected loopback preview")
	}
	endpoint := origin + "/contest/demo/results"
	c := &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	preview, err := c.Post(endpoint+"/bundle", "application/json", strings.NewReader(`{"action":"preview","source":"current"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer preview.Body.Close()
	var scope struct {
		ID       string
		Included []string
	}
	if preview.StatusCode != 200 || json.NewDecoder(preview.Body).Decode(&scope) != nil || scope.ID == "" || len(scope.Included) != 2 {
		t.Fatalf("bad preview (%d): %+v", preview.StatusCode, scope)
	}
	reply, err := c.Get(endpoint + "/export/bundle?source=" + url.QueryEscape(scope.ID))
	if err != nil {
		t.Fatal(err)
	}
	defer reply.Body.Close()
	if reply.StatusCode != 200 {
		t.Fatal(reply.Status)
	}
	exportHome(t)
	if got := saveExport(reply, "bundle"); got.Error != "" {
		t.Fatal(got.Error)
	}
}
