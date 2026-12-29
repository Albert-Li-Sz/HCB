package main

import (
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Measure the local update after a successful status reply. The server clock
// changes on each refresh while the team's logo and binding normally stay put.
func BenchmarkRoomStateRefresh(b *testing.B) {
	c := roomController{remote: roomRemote{api: newClient("http://hcb/d/arena")}}
	unlock := int64(1790844300000)
	reply := roomReply{roomView: roomView{
		State: "waiting", Online: true, ID: "WKS-12", SiteID: "east", SiteName: "东校区",
		Title: "大学生程序设计竞赛", English: "Collegiate Programming Contest",
		Seat: "A-01", TeamName: "星河队", TeamEnglish: "Team Galaxy", School: "南京大学",
		Logo: "/hcb-agent/logos/nanjing-university.png", UnlockAt: &unlock, BeginAt: unlock + 900000,
	}, BindingRevision: strings.Repeat("d", 64)}
	c.accept(reply)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		reply.Now = unlock - 3600000 + int64(i%1200)*3000
		c.accept(reply)
		if view := c.view(); view.Now != reply.Now || view.LogoVersion == "" {
			b.Fatal("lost the current clock or emblem")
		}
	}
}

// doctor inspects two installed copies plus the running executable. Use a
// reproducible fixture the size of the RC Linux amd64 binary, without running it.
func BenchmarkRoomCommandCheck(b *testing.B) {
	dir := b.TempDir()
	data := make([]byte, 7778464)
	for i := range data {
		data[i] = byte(i)
	}
	suffix := ""
	if runtime.GOOS == "windows" {
		suffix = ".exe"
	}
	for _, command := range agentCommands {
		if err := os.WriteFile(filepath.Join(dir, command+suffix), data, 0700); err != nil {
			b.Fatal(err)
		}
	}
	b.Setenv("PATH", dir)
	exe := filepath.Join(dir, "hcb-agent"+suffix)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if !roomCommandCheck(exe, io.Discard) {
			b.Fatal("identical command copies did not pass")
		}
	}
}
