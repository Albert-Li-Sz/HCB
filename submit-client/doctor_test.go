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
	for _, name := range []string{"submit", "printfile"} {
		write(bin, name, "local")
	}
	t.Setenv("PATH", old+string(os.PathListSeparator)+bin)
	var report bytes.Buffer
	if !roomCommandCheck(exe, &report) || strings.Count(report.String(), "已核对 ·") != 3 {
		t.Fatal(report.String())
	}
	// The previous aliases cannot mask a missing or shadowed printfile.
	write(old, "print", "other")
	write(bin, "hcb-print", "local")
	report.Reset()
	write(old, "printfile", "local")
	if roomCommandCheck(exe, &report) || !strings.Contains(report.String(), "同名冲突 · printfile") {
		t.Fatal(report.String())
	}
	t.Setenv("PATH", bin)
	report.Reset()
	write(bin, "printfile", "stale")
	if roomCommandCheck(exe, &report) || !strings.Contains(report.String(), "同名冲突 · printfile") {
		t.Fatal(report.String())
	}
	report.Reset()
	write(bin, "printfile", "local")
	write(bin, "submit", "other")
	if roomCommandCheck(exe, &report) || !strings.Contains(report.String(), "同名冲突 · submit") {
		t.Fatal(report.String())
	}
}

func TestRoomCommandComparesFullCopies(t *testing.T) {
	dir := t.TempDir()
	data := bytes.Repeat([]byte("a"), 2*(128<<10)+13)
	paths := []string{filepath.Join(dir, "submit"), filepath.Join(dir, "printfile")}
	exe := filepath.Join(dir, "hcb-agent")
	for _, path := range []string{exe, paths[0], paths[1]} {
		if err := os.WriteFile(path, data, 0700); err != nil {
			t.Fatal(err)
		}
	}
	for _, offset := range []int{0, 128<<10 - 1, 128 << 10, len(data) - 1} {
		data[offset] = 'b'
		if err := os.WriteFile(paths[0], data, 0700); err != nil {
			t.Fatal(err)
		}
		data[offset] = 'a'
		if got := matchingRoomCommands(exe, paths); got[0] || !got[1] {
			t.Fatalf("missed a byte at %d or rejected an identical second command", offset)
		}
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

func TestRoomDoctorImageLinks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Ubuntu image")
	}
	bin, agent := t.TempDir(), filepath.Join(t.TempDir(), "hcb-agent")
	if err := os.WriteFile(agent, []byte("agent"), 0755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"submit", "hcb-agent", "printfile"} {
		if err := os.Symlink(agent, filepath.Join(bin, name)); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", bin)
	var report bytes.Buffer
	if !roomCommandCheck(agent, &report) {
		t.Fatal(report.String())
	}
}
