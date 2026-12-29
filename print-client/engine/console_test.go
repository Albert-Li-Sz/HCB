package engine

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"unicode/utf8"
)

func TestConsoleProgressAndLogSafety(t *testing.T) {
	var out bytes.Buffer
	ui := &console{out: &out, interactive: true, color: true, progress: true}
	ui.start(2)
	ui.line(warning, "目标 %s", "模拟\n\r\x1b[2J\u202E队列")
	ui.advance()
	ui.line(sent, "已保存 PDF")
	ui.advance()
	got := out.String()
	if !strings.Contains(got, "0/2") || !strings.Contains(got, "1/2") || !strings.HasSuffix(got, "\r\x1b[K") || ui.total != 0 {
		t.Fatalf("expected one temporary progress line: %q", got)
	}
	if strings.Contains(got, "\x1b[2J") || strings.Contains(got, "\u202E") || strings.Count(got, "\n") != 2 {
		t.Fatalf("unsafe queue message: %q", got)
	}
	out.Reset()
	ui.start(1)
	ui.advance()
	if out.Len() != 0 {
		t.Errorf("unnecessary flash for a single job: %q", out.String())
	}
}

func TestConsolePlainOutput(t *testing.T) {
	file, err := os.CreateTemp(t.TempDir(), "events-*")
	if err != nil {
		t.Fatal(err)
	}
	for _, plain := range []bool{false, true} {
		c := newConsole(file, plain)
		if c.interactive || c.progress || c.color {
			t.Error("redirected output must be plain")
		}
		c.start(2)
		c.line(ready, "任务 %s", "A-01")
		c.advance()
		c.printer(SysPrinter{Name: "Hall", Status: "idle", IsDefault: true, Queue: 2})
		c.advance()
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(file.Name())
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	if strings.ContainsAny(text, "\x1b\r") || strings.Count(text, "  任务 A-01\n") != 2 || strings.Count(text, "  Hall（默认）  状态 idle  排队 2  \n") != 2 {
		t.Errorf("script output changed: %q", text)
	}
}

func TestFolderOnlyDispatch(t *testing.T) {
	oldFolder, oldCount, oldOnly, oldDisplay := folder, folderCount, folderOnly, display
	t.Cleanup(func() { folder, folderCount, folderOnly, display = oldFolder, oldCount, oldOnly, oldDisplay })
	folder, folderCount, folderOnly = t.TempDir(), 2, true
	var logs bytes.Buffer
	display = &console{out: &logs, interactive: true, color: true, progress: true}
	// Any accidental invocation of CUPS would be visible even if the command
	// failed. Never consult an installed printer daemon.
	tools := t.TempDir()
	t.Setenv("PATH", tools)
	if runtime.GOOS != "windows" {
		t.Setenv("CUPS_CALLED", filepath.Join(tools, "called"))
		for _, name := range []string{"lpstat", "lp", "lpoptions"} {
			if err := os.WriteFile(filepath.Join(tools, name), []byte("#!/bin/sh\necho called > \"$CUPS_CALLED\"\nexit 1\n"), 0o700); err != nil {
				t.Fatal(err)
			}
		}
	}
	ps, err := allPrinters()
	if err != nil || len(ps) != 2 || ps[0].Name != "保存到文件夹 1" || ps[1].Name != "保存到文件夹 2" {
		t.Fatalf("unexpected printers: %+v (%v)", ps, err)
	}
	prefs := map[string]Preference{ps[0].Name: {Enabled: true}, ps[1].Name: {Enabled: true, Kind: "receipt"}}
	receipt := sampleReceipt("escpos")
	if err := printTo("Other", Job{}, A4); err == nil {
		t.Fatal("unexpected physical fallback")
	}
	if err := printReceipt("Other", Job{Kind: "receipt", Receipt: &receipt}); err == nil {
		t.Fatal("unexpected raw fallback")
	}
	var mu sync.Mutex
	var reports = map[string]string{}
	var order []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var result struct{ ID, Status, Printer string }
		if r.URL.Path != "/xcpcio-print/test/report" || json.NewDecoder(r.Body).Decode(&result) != nil {
			t.Error("unexpected request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		if _, exists := reports[result.ID]; exists {
			t.Errorf("duplicate report %s", result.ID)
		}
		reports[result.ID] = result.Status
		if result.Printer == ps[0].Name {
			order = append(order, result.ID)
		}
		_, _ = w.Write([]byte("{}"))
	}))
	defer server.Close()
	jobs := []Job{
		{ID: "a.1", Title: "A.cpp", Printer: ps[0].Name},
		{ID: "wrong-type.2", Title: "B.cpp", Printer: ps[1].Name},
		{ID: "missing.3", Title: "C.cpp", Printer: "Other"},
		{ID: "d.4", Title: "D.cpp"},
		{ID: "balloon-5.6", Kind: "receipt", Printer: ps[1].Name, Receipt: &receipt, Title: "小票"},
	}
	client := &Client{conn: Connection{URL: server.URL, ID: "test", Token: "local"}, http: server.Client()}
	if !dispatch(client, A4, jobs, ps, prefs, &Balancer{}) {
		t.Fatal("unavailable jobs should be released")
	}
	mu.Lock()
	defer mu.Unlock()
	if len(reports) != 5 || reports["a.1"] != "printed" || reports["d.4"] != "printed" || reports["balloon-5.6"] != "printed" || reports["wrong-type.2"] != "released" || reports["missing.3"] != "released" {
		t.Fatalf("unexpected dispatch: %v", reports)
	}
	if strings.Join(order, ",") != "a.1,d.4" {
		t.Errorf("printer order: %v", order)
	}
	files, err := os.ReadDir(folder)
	if err != nil || len(files) != 4 {
		t.Fatalf("expected 3 PDFs and one ESC/POS file, got %v (%v)", files, err)
	}
	if _, err := os.Stat(filepath.Join(tools, "called")); !os.IsNotExist(err) {
		t.Fatal("CUPS was invoked")
	}
	if display.total != 0 || !strings.Contains(logs.String(), "已保存小票 PDF") || !strings.Contains(logs.String(), "4/5") {
		t.Errorf("progress: %q", logs.String())
	}
}

func TestPinnedFailureDoesNotResetCooldownOnFirstBalancedJob(t *testing.T) {
	var bal Balancer
	bal.rest("A")
	printers := []SysPrinter{{Name: "A", Status: "idle"}, {Name: "B", Status: "idle"}}
	prefs := map[string]Preference{"A": {Enabled: true, Weight: 10}, "B": {Enabled: true, Weight: 1}}
	name, ok := bal.Destination(Job{}, printers, prefs)
	if !ok || name != "B" {
		t.Fatalf("first automatic choice %q", name)
	}
	if name, ok = bal.Destination(Job{Printer: "A"}, printers, prefs); ok || name != "" {
		t.Fatalf("pinned device still resting, got %q", name)
	}
}

func TestFolderOutputPreservesIDWithLongChineseTitle(t *testing.T) {
	id := "balloon-" + strings.Repeat("a", 24) + "." + strings.Repeat("b", 24)
	name := folderOutputBase("保存到文件夹 1", Job{ID: id, Title: strings.Repeat("测试队伍", 30)})
	if !strings.Contains(name, id) || len(name+".escpos") > 255 || !utf8.ValidString(name) {
		t.Fatalf("invalid folder output name %q", name)
	}
}
