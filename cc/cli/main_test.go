package main

import (
	"bytes"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTerminalRequests(t *testing.T) {
	dir := t.TempDir()
	name := filepath.Join(dir, "a.CPP")
	text := "int main() {}\n"
	if err := os.WriteFile(name, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
	submit, err := parse([]string{name})
	if err != nil || submit["problem"] != "A" || submit["ext"] != "cpp" || submit["code"] != text || submit["filename"] != "" || len(submit["nonce"]) != 32 {
		t.Fatal(submit, err)
	}
	other, err := parse([]string{name, "--problem", "b", "--lang", "cc.cc17"})
	if err != nil || other["problem"] != "B" || other["lang"] != "cc.cc17" || other["nonce"] == submit["nonce"] {
		t.Fatal(other, err)
	}
	for action, args := range map[string][]string{"cliInfo": {"info"}, "history": {"status"}, "receipt": {"status", submit["nonce"]}, "print": {"print", name}, "printStatus": {"print", "--status", submit["nonce"]}} {
		r, err := parse(args)
		if err != nil || r["action"] != action || (action == "print" && (r["filename"] != "a.CPP" || r["code"] != text || len(r["nonce"]) != 32)) || (action == "printStatus" && (r["code"] != "" || r["nonce"] != submit["nonce"])) {
			t.Fatal(r, err)
		}
	}
	for _, args := range [][]string{{}, {"info", "x"}, {"status", "x"}, {"print"}, {"print", "--status"}, {"print", "--status", "wrong"}, {"print", "--status", strings.Repeat("z", 32)}, {name, "--problem", "1"}, {name, "--url", "example"}, {"print", dir}} {
		if _, err := parse(args); err == nil {
			t.Fatal(args)
		}
	}
	for _, bad := range [][]byte{{0}, {' '}, {0xff}, bytes.Repeat([]byte("a"), 1<<20+1)} {
		if err := os.WriteFile(name, bad, 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := parse([]string{name}); err == nil {
			t.Fatal("invalid text")
		}
	}
}

func TestPrintStatus(t *testing.T) {
	if printStatus("failed") != "打印失败，请联系打印员核对" || printStatus("printed") != "已打印" || printStatus("unknown") != "状态待核对" {
		t.Fatal("a receipt is not proof that a page has printed")
	}
}

func TestUnknownListenerGetsNoSource(t *testing.T) {
	srv, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	packets := make(chan []byte, 1)
	go func() {
		c, err := srv.Accept()
		if err != nil {
			packets <- nil
			return
		}
		defer c.Close()
		c.SetDeadline(time.Now().Add(time.Second * 2))
		c.Write(make([]byte, 64))
		msg, _ := io.ReadAll(c)
		packets <- msg
	}()
	_, err = command(endpoint{Key: strings.Repeat("a", 64), Port: srv.Addr().(*net.TCPAddr).Port}, map[string]string{"action": "submit", "code": "private source"})
	if msg := <-packets; err == nil || len(msg) != 32 {
		t.Fatal("expected only a connection challenge", len(msg), err)
	}
}
