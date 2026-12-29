// This controller is only used by the isolated QEMU tests. Use the real
// deployment API and persistence. QEMU SLIRP maps guest 10.0.2.2 to container
// loopback. Only the contest and the test team's entry ticket are synthetic.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"time"

	"hcb/deploy/internal/server"
)

func main() {
	if len(os.Args) != 4 || os.Getenv("HCB_PXE_ISOLATED_TEST") != "1" {
		log.Fatal("invoke through the isolated QEMU driver")
	}
	if _, err := os.Stat("/.dockerenv"); err != nil {
		log.Fatal("requires a disposable test container")
	}
	const origin = "http://10.0.2.2:8090"
	cfg := server.Config{Data: os.Args[1], BaseURL: origin, BootDir: os.Args[2], Images: []string{os.Args[3]}, TrustedLAN: true}
	if err := server.Init(cfg.Data); err != nil {
		log.Fatal(err)
	}
	s, err := server.New(context.Background(), cfg)
	if err != nil {
		log.Fatal(err)
	}
	defer s.Close()
	h := s.Handler()
	control := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/pxe/boot.ipxe" {
			h.ServeHTTP(w, r)
			return
		}
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, r)
		// Additional, non-persistent kernel arguments for serial diagnostics.
		script := strings.Replace(rr.Body.String(), " ---", " hcb_probe=1 console=ttyS0,115200n8 ---", 1)
		w.Header().Set("Content-Type", "text/plain")
		w.WriteHeader(rr.Code)
		_, _ = w.Write([]byte(script))
		if strings.Contains(script, "\nexit\n") {
			fmt.Println("Local boot selected")
		}
	})
	go func() {
		if err := http.ListenAndServe("127.0.0.1:8080", fixture("release-ready")); err != nil {
			log.Fatal(err)
		}
	}()
	fmt.Println("Isolated deployment controller ready")
	log.Fatal(http.ListenAndServe("127.0.0.1:8090", control))
}

func fixture(releaseFile string) http.Handler {
	var mu sync.Mutex
	var key string
	var bound, issued, opened bool
	ticket := strings.Repeat("d", 64)
	begin := time.Now().Add(5 * time.Hour).UnixMilli()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "HEAD" || r.URL.Path == "/" {
			w.WriteHeader(200)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		if r.Method == "GET" && r.URL.Path == "/hcb-agent/room/entry" {
			// Only a browser which opens the Agent's URL sees its fragment.
			// Do not print the URL, ticket, workstation key, or headers.
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = io.WriteString(w, `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<title>HCB 装机验证赛</title><body><p>正在验证浏览器入场</p><script>
const ticket = location.hash.slice(1);
history.replaceState(null, "", location.pathname);
fetch("/received", {method:"POST",body:ticket}).then(r => {
    document.querySelector("p").textContent = r.ok ? "HCB 装机验证赛 · A1 · 浏览器已收到测试入场票" : "测试入场票无效";
});
</script></body></html>`)
			return
		}
		if r.Method == "POST" && r.URL.Path == "/received" {
			body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64))
			mu.Lock()
			defer mu.Unlock()
			if err != nil || !issued || opened || string(body) != ticket {
				http.Error(w, "invalid test ticket", 403)
				return
			}
			opened = true
			fmt.Println("HCB_BROWSER_TICKET")
			w.WriteHeader(204)
			return
		}
		if r.Method != "POST" || r.URL.Path != "/hcb-agent/room" {
			http.NotFound(w, r)
			return
		}
		var req struct{ Tid, SiteID, Action, Seat string }
		identity := r.Header.Get("X-HCB-Room")
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&req) != nil ||
			req.Tid != strings.Repeat("b", 24) || req.SiteID != "lab" || identity == "" {
			http.Error(w, "invalid test request", 400)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		if key == "" && req.Action == "register" {
			key = identity
			fmt.Println("HCB_AGENT_CONNECTED")
		}
		if key != identity {
			http.Error(w, "unexpected workstation", 403)
			return
		}
		release, err := os.Stat(releaseFile)
		released := bound && err == nil
		switch req.Action {
		case "register", "status":
		case "bind":
			if bound || req.Seat != "A-01" {
				http.Error(w, "unexpected test seat", 409)
				return
			}
			bound = true
			fmt.Println("HCB_ROOM_BOUND")
		case "enter":
			if !released || issued {
				http.Error(w, "unexpected entry", 403)
				return
			}
			issued = true
		default:
			http.Error(w, "unexpected action", 400)
			return
		}
		reply := map[string]any{
			"state": "unbound", "id": "VM-01", "siteId": "lab", "siteName": "A 区测试机房", "canBind": !bound, "pairArea": "A",
			"title": "HCB 装机验证赛", "english": "HCB Installation Test", "beginAt": begin, "now": time.Now().UnixMilli(),
		}
		if bound {
			reply["state"], reply["seat"] = "waiting", "A-01"
			reply["teamName"], reply["teamEnglish"], reply["school"] = "星河一队", "Team Aurora", "测试大学"
			reply["bindingRevision"] = strings.Repeat("c", 64)
		}
		if released {
			reply["state"], reply["unlockAt"] = "released", release.ModTime().UnixMilli()
		}
		if req.Action == "enter" {
			reply["ticket"], reply["proof"] = ticket, strings.Repeat("e", 64)
		}
		if opened {
			reply["state"] = "opened"
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(reply)
	})
}
