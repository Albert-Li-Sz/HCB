package main

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestRoomDoctorCommands(t *testing.T) {
	bin, old := t.TempDir(), t.TempDir()
	suffix := ""
	if runtime.GOOS == "windows" {
		suffix = ".exe"
	}
	write := func(dir, name, data string) string {
		t.Helper()
		file := filepath.Join(dir, name+suffix)
		if err := os.WriteFile(file, []byte(data), 0700); err != nil {
			t.Fatal(err)
		}
		return file
	}
	exe := write(bin, "hcb-agent", "local")
	for _, name := range []string{"print", "submit", "hcb-print"} {
		write(bin, name, "local")
	}
	t.Setenv("PATH", old+string(os.PathListSeparator)+bin)
	var report bytes.Buffer
	if !roomCommandCheck(exe, &report) || strings.Count(report.String(), "已核对 ·") != 4 {
		t.Fatal(report.String())
	}
	// Same binary with another configuration cannot stand in for our print.
	report.Reset()
	write(old, "print", "local")
	if !roomCommandCheck(exe, &report) || !strings.Contains(report.String(), "同名冲突 · print") ||
		!strings.Contains(report.String(), "hcb-print A.cpp") {
		t.Fatal(report.String())
	}
	report.Reset()
	write(bin, "hcb-print", "stale")
	if roomCommandCheck(exe, &report) || !strings.Contains(report.String(), "submit print A.cpp") {
		t.Fatal(report.String())
	}
	report.Reset()
	write(bin, "hcb-print", "local")
	write(bin, "submit", "other")
	if roomCommandCheck(exe, &report) || !strings.Contains(report.String(), "同名冲突 · submit") {
		t.Fatal(report.String())
	}
}

func TestRoomDoctorReportsSeveralProblemsWithoutDisclosingBadConfiguration(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	t.Setenv("HYDRO_SUBMIT_SERVER", "https://foo:private@oj.example.org/")
	o, err := parseArgs([]string{"doctor", "--browser", "relative", "--tid", "not-an-id"})
	if err != nil {
		t.Fatal(err)
	}
	var report bytes.Buffer
	if roomDoctor(o, &report) == nil {
		t.Fatal("invalid configuration passed")
	}
	for _, phrase := range []string{"submit-server.json", "24 位比赛编号", "浏览器", "未找到 · submit"} {
		if !strings.Contains(report.String(), phrase) {
			t.Fatal(report.String())
		}
	}
	if strings.Contains(report.String(), "private") || strings.Contains(report.String(), "not-an-id") {
		t.Fatal("printed untrusted configuration")
	}
	for _, args := range [][]string{{"doctor", "file.cpp"}, {"doctor", "-p", "A"}, {"doctor", "--dir", "bin"}} {
		if _, err := parseArgs(args); err == nil {
			t.Fatal("unexpected flag accepted", args)
		}
	}
}
