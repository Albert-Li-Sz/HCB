package desk

import (
	"bytes"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func exportHome(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	return filepath.Join(root, "Downloads", "HCB")
}
func exportResponse(n int64, body io.Reader) *http.Response {
	return &http.Response{Header: http.Header{"Content-Type": {"text/csv"}}, ContentLength: n, Body: io.NopCloser(body)}
}
func TestExportLimits(t *testing.T) {
	dir := exportHome(t)
	check := func() {
		files, _ := os.ReadDir(dir)
		if len(files) > 0 {
			t.Fatal("unexpected output file")
		}
	}
	if got := saveExport(exportResponse(32<<20+1, strings.NewReader("x")), "standings"); got.Error == "" {
		t.Error("accepted oversized declared length")
	}
	check()
	if got := saveExport(exportResponse(-1, io.MultiReader(bytes.NewReader(make([]byte, 32<<20)), strings.NewReader("x"))), "awards"); got.Error == "" {
		t.Error("accepted oversized stream")
	}
	check()
	if got := saveExport(exportResponse(2, strings.NewReader("ok")), "awards"); got.Error != "" {
		t.Fatal(got.Error)
	}
}

func TestAggregateExportLimit(t *testing.T) {
	dir := exportHome(t)
	r, w := io.Pipe()
	defer r.Close()
	defer w.Close()
	done := make(chan response, 1)
	go func() { done <- saveExport(exportResponse(-1, r), "standings") }()
	if _, err := w.Write([]byte("a")); err != nil {
		t.Fatal(err)
	}
	if got := saveExport(exportResponse(1, strings.NewReader("b")), "awards"); got.Error == "" {
		t.Error("simultaneous writer")
	}
	w.Close()
	select {
	case first := <-done:
		if first.Error != "" {
			t.Fatal(first.Error)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("stalled export")
	}
	if got := saveExport(exportResponse(2, strings.NewReader("c")), "awards"); got.Error == "" {
		t.Error("short response accepted")
	}
	if exportLimit("cdp") != 512<<20 || exportLimit("code") != 2<<30 {
		t.Fatal("kind limits")
	}
	if got := saveWithBudget(exportResponse(-1, strings.NewReader("xy")), "awards", 2); got.Error == "" {
		t.Fatal("budget exceeded")
	}
	if got := saveWithBudget(exportResponse(1, strings.NewReader("x")), "awards", 2); got.Error != "" {
		t.Fatal("budget boundary", got.Error)
	}
	if files, err := os.ReadDir(dir); err != nil || len(files) != 2 {
		t.Fatal("partial output", err)
	}
}
