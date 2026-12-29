package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPrintCommandAndReceiptWithHTTP(t *testing.T) {
	const tid = "68ea00000000000000000000"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/xcpcio-submit/print-info":
			fmt.Fprintf(w, `{"contests":[{"tid":"%s","canPrint":true}]}`, tid)
		case "/xcpcio-submit/print":
			var data map[string]string
			if err := json.NewDecoder(r.Body).Decode(&data); err != nil || r.Method != http.MethodPost ||
				data["tid"] != tid || data["filename"] != "B.cpp" || data["code"] != "int main(){}" {
				t.Error(data, err)
			}
			receipt := tid + "-" + data["nonce"]
			if !printReceiptPattern.MatchString(receipt) {
				t.Error("invalid receipt", receipt)
			}
			fmt.Fprintf(w, `{"queued":true,"receipt":"%s","team":"Blue","seat":"A-01","filename":"B.cpp"}`, receipt)
		case "/xcpcio-submit/print-status":
			if got := r.URL.Query().Get("receipt"); !printReceiptPattern.MatchString(got) || r.Method != http.MethodGet {
				t.Error("invalid receipt query", got)
			}
			fmt.Fprint(w, `{"state":"queued","queued":true,"taskStatus":"printed"}`)
		default:
			t.Error("unexpected endpoint", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	file := filepath.Join(t.TempDir(), "B.cpp")
	if err := os.WriteFile(file, []byte("int main(){}"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"printfile", "printfile.exe"} {
		var out bytes.Buffer
		if err := runCommand(name, []string{file, "--tid", tid, "--server", srv.URL}, &out); err != nil {
			t.Fatal(name, err)
		}
		first, _, _ := strings.Cut(out.String(), "\n")
		receipt := strings.TrimPrefix(first, "打印回执：")
		if !printReceiptPattern.MatchString(receipt) || !strings.Contains(out.String(), "Blue · 座位：A-01") {
			t.Fatal(out.String())
		}
		out.Reset()
		if err := runCommand(name, []string{"status", receipt, "--server", srv.URL}, &out); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(out.String(), "打印服务已报告完成") || !strings.Contains(out.String(), receipt) {
			t.Fatal(out.String())
		}
	}
}

func TestPrintingResponseLostKeepsReceipt(t *testing.T) {
	const tid = "68ea00000000000000000000"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/xcpcio-submit/print-info":
			fmt.Fprintf(w, `{"contests":[{"tid":"%s","canPrint":true}]}`, tid)
		case "/xcpcio-submit/print":
			conn, _, err := w.(http.Hijacker).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			conn.Close()
		default:
			t.Error("unexpected endpoint", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	file := filepath.Join(t.TempDir(), "B.cpp")
	if err := os.WriteFile(file, []byte("int main(){}"), 0600); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	err := runCommand("printfile", []string{file, "--server", srv.URL}, &out)
	receipt := strings.TrimPrefix(strings.TrimSpace(out.String()), "打印回执：")
	if err == nil || !printReceiptPattern.MatchString(receipt) || !strings.Contains(err.Error(), "printfile status "+receipt) {
		t.Fatal(out.String(), err)
	}
}

func TestRetiredPrintAliasesDoNotSubmitOrPrint(t *testing.T) {
	for _, tc := range []struct {
		name string
		args []string
	}{
		{"print", []string{"A.cpp"}},
		{"hcb-print.exe", []string{"A.cpp"}},
		{"submit", []string{"print", "A.cpp"}},
		{"hcb-agent", []string{"print", "status", "receipt"}},
	} {
		var out bytes.Buffer
		err := runCommand(tc.name, tc.args, &out)
		if err == nil || !strings.Contains(err.Error(), "printfile") || out.Len() != 0 {
			t.Fatalf("retired command %v: %v, %q", tc, err, out.String())
		}
	}
	for _, args := range [][]string{{"status", "invalid"}, {"A.cpp", "-l", "cpp"}, {"A.cpp", "B.cpp"}} {
		if _, err := parsePrintArgs(args); err == nil {
			t.Fatalf("accepted printfile %v", args)
		}
	}
}
