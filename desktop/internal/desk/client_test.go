package desk

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

const contest = "/contest/0123456789abcdef01234567/"

func TestSiteAndScope(t *testing.T) {
	for _, s := range []string{"http://user:pass@oj.example", "https://a:b@oj.example", "https://oj.example/path", "https://oj.example/d/..", "https://oj.example/d/a%2fb", "https://oj.example/?sid=abc", "ftp://localhost.example", "file:///var/www"} {
		if _, err := site(s, "system"); err == nil {
			t.Errorf("accepted %s", s)
		}
	}
	for _, origin := range []string{"http://oj.example", "http://192.168.1.5:8888", "http://[fd00::1]:8888"} {
		got, err := site(origin+"/d/school/", "system")
		if err != nil || got != origin+"/d/school" {
			t.Fatalf("HTTP site: %s %v", got, err)
		}
	}
	for _, s := range []string{"https://oj.example/d/school/", "https://oj.example/d/school", "https://oj.example"} {
		got, err := site(s, "school")
		if err != nil || got != "https://oj.example/d/school" {
			t.Fatalf("%s: %s %v", s, got, err)
		}
	}
	c := client{secret: "secret"}
	for _, path := range []string{"//other.test", "/manage", "/hcb-desktop/device", "https://other.test", "/d/other" + contest + "control", contest + "../other", contest + "control%2Fdata", contest + "results/export/code"} {
		if r := c.run(context.Background(), "api", input{Path: path}); r.Code != 400 {
			t.Errorf("unscoped route %s", path)
		}
	}
}

func TestRetryAuthorizationAfterUnavailableSite(t *testing.T) {
	attempts := 0
	proofs := make(map[string]bool)
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts++
		proof := r.Header.Get("X-HCB-Desktop")
		if len(proof) != 64 || proofs[proof] {
			t.Error("each pairing attempt should have a fresh identity")
		}
		proofs[proof] = true
		switch attempts {
		case 1:
			w.WriteHeader(http.StatusServiceUnavailable)
		case 2:
			fmt.Fprint(w, "<p>site offline</p>")
		case 3:
			fmt.Fprint(w, `{"code":"invalid"}`)
		case 4:
			fmt.Fprint(w, `{"code":"12345678"}`)
		default:
			fmt.Fprint(w, `{"code":"12345678","expires":2000000000000}`)
		}
	}))
	defer s.Close()
	c := &client{http: s.Client()}
	start := func() response { return c.run(context.Background(), "start", input{Site: s.URL, Domain: "school"}) }
	for i := 0; i < 4; i++ {
		if r := start(); r.Error == "" || c.secret != "" || c.base != "" {
			t.Fatalf("failed attempt %d kept a connection or was accepted", i+1)
		}
	}
	if r := start(); r.Error != "" || c.secret == "" || c.base == "" {
		t.Fatal("could not retry login after recovery")
	}
	if r := start(); r.Code != 400 || c.secret == "" {
		t.Fatal("duplicate start must leave a real session alone")
	}
}

func TestPrivatePipeAndExports(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	var redirected atomic.Bool
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { redirected.Store(true) }))
	defer other.Close()
	var proof string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("X-HCB-Desktop")
		if proof == "" {
			proof = key
		}
		if len(key) != 64 || key != proof || r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("missing or reused browser authorization")
		}
		switch strings.TrimPrefix(r.URL.Path, "/d/contest") {
		case "/hcb-desktop/device":
			var input map[string]string
			if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&input) != nil {
				t.Error("invalid device request")
			}
			switch input["action"] {
			case "start":
				fmt.Fprint(w, `{"code":"12345678","expires":1730000000000}`)
			case "poll":
				fmt.Fprint(w, `{"active":true,"user":"operator"}`)
			case "end":
				fmt.Fprint(w, `{"ok":true}`)
			default:
				t.Error("invalid device message")
			}
		case contest + "control/data":
			http.Redirect(w, r, other.URL, 307)
		case contest + "resolver/sessions/session/playback":
			if r.Header.Get("X-Resolver-Control") != "test-ctrl" || r.Method != "POST" {
				t.Error("lost controller proof")
			}
			fmt.Fprint(w, `{"ok":true}`)
		case contest + "results/export/standings":
			w.Header().Set("Content-Type", "text/csv; charset=utf-8")
			w.Header().Set("Content-Disposition", "attachment; filename=../../escaped.txt")
			fmt.Fprint(w, "team,solved\nalpha,8\n")
		case contest + "results/export/cdp":
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, "<p>login</p>")
		case contest + "results/export/code":
			w.Header().Set("Content-Type", "application/zip")
			w.Header().Set("Content-Length", "5000")
			fmt.Fprint(w, "incomplete")
		default:
			t.Error("unexpected path")
		}
	}))
	defer server.Close()
	var commands, results bytes.Buffer
	send := func(a string, params input) {
		b, _ := json.Marshal(params)
		_ = json.NewEncoder(&commands).Encode(map[string]string{"Action": a, "Argument": string(b)})
	}
	send("start", input{Site: server.URL, Domain: "contest"})
	send("poll", input{})
	send("api", input{Path: contest + "control/data"})
	send("api", input{Path: contest + "resolver/sessions/session/playback", Control: "test-ctrl", Body: json.RawMessage(`{"index":1}`)})
	send("export", input{Path: contest + "results/export/standings?board=all"})
	send("export", input{Path: contest + "results/export/cdp"})
	send("export", input{Path: contest + "results/export/code"})
	send("end", input{})
	send("poll", input{})
	if err := Serve(context.Background(), &commands, &results); err != nil {
		t.Fatal(err)
	}
	server.Close()
	if redirected.Load() || proof == "" || strings.Contains(results.String(), proof) {
		t.Fatal("device proof escaped the worker")
	}
	dec := json.NewDecoder(&results)
	for step, mustPass := range []bool{true, true, false, true, true, false, false, true, false} {
		var resp response
		if err := dec.Decode(&resp); err != nil {
			t.Fatal(err)
		}
		if (resp.Error == "") != mustPass {
			t.Fatalf("step %d: %s", step, resp.Error)
		}
		if step == 8 && resp.Code != 401 {
			t.Error("session survived disconnect")
		}
	}
	files, err := os.ReadDir(filepath.Join(home, "Downloads", "HCB"))
	if err != nil || len(files) != 1 || !strings.HasSuffix(files[0].Name(), ".csv") {
		t.Fatal("unexpected files", files, err)
	}
	data, err := os.ReadFile(filepath.Join(home, "Downloads", "HCB", files[0].Name()))
	if err != nil || string(data) != "team,solved\nalpha,8\n" {
		t.Fatal("export corrupted")
	}
}

func TestReconciliationExport(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	if !exportPath.MatchString(contest + "results/export/reconcile") {
		t.Fatal("missing report route")
	}
	save := func(content string) response {
		r := httptest.NewRecorder()
		r.Header().Set("Content-Type", "application/json; charset=utf-8")
		r.WriteString(content)
		reply := r.Result()
		defer reply.Body.Close()
		return saveExport(reply, "reconcile")
	}
	for _, bad := range []string{"{", "{}", "{\"error\":\"login\"}"} {
		if save(bad).Error == "" {
			t.Fatal("accepted invalid report")
		}
	}
	if out := save("{\"contest\":\"0123456789abcdef01234567\",\"at\":123,\"grades\":{\"total\":3}}"); out.Error != "" {
		t.Fatal(out.Error)
	}
	files, err := os.ReadDir(filepath.Join(home, "Downloads", "HCB"))
	if err != nil || len(files) != 1 || !strings.HasSuffix(files[0].Name(), ".json") {
		t.Fatal("unexpected report files", files, err)
	}
}
