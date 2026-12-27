package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type trialKiosk struct {
	calls int
	fail  bool
}

func (*trialKiosk) mode() string { return "ubuntu" }
func (*trialKiosk) start(context.Context, roomBrowserSpec) (roomWindow, error) {
	return fakeWindow(), nil
}
func (*trialKiosk) done() <-chan struct{} { return nil }
func (*trialKiosk) close()                {}
func (k *trialKiosk) unlock(_ context.Context, waiting roomWindow) error {
	k.calls++
	if k.fail {
		return errors.New("seat not ready")
	}
	return waiting.Close()
}

func TestKioskIsExplicitAndOnlyAcceptsLocalWaitingPages(t *testing.T) {
	for _, cmd := range []string{"doctor", "room"} {
		o, err := parseArgs([]string{cmd, "--kiosk", "--tid", "aaaaaaaaaaaaaaaaaaaaaaaa"})
		if err != nil || !o.kiosk || o.action != cmd {
			t.Fatal(o, err)
		}
		std, err := parseArgs([]string{cmd})
		if err != nil || std.kiosk {
			t.Fatal("ordinary mode changed")
		}
	}
	for _, args := range [][]string{{"submit.cpp", "--kiosk"}, {"room", "--kiosk", "--kiosk"}, {"start", "--kiosk"}, {"login", "--kiosk"}} {
		if _, e := parseArgs(args); e == nil {
			t.Fatal("unexpected mode", args)
		}
	}
	base := "https://oj.example.edu"
	spec := roomBrowserSpec{App: true, Executable: filepath.Join(t.TempDir(), "chromium"), ProfileDir: t.TempDir(), URL: "http://127.0.0.1:4321/#" + strings.Repeat("e", 64)}
	for _, edge := range []bool{false, true} {
		args, err := kioskArgs(spec, edge)
		if err != nil {
			t.Fatal(err)
		}
		joined := strings.Join(args, " ")
		if !strings.Contains(joined, "--kiosk "+spec.URL) || strings.Contains(joined, "--app=") ||
			edge != strings.Contains(joined, "--edge-kiosk-type=fullscreen") ||
			edge == strings.Contains(joined, "--ozone-platform=wayland") {
			t.Fatal(args)
		}
		invalid := spec
		invalid.URL = base
		if _, err = kioskArgs(invalid, edge); err == nil {
			t.Fatal("external waiting page accepted")
		}
		invalid.App = false
		if _, err = kioskArgs(invalid, edge); err == nil {
			t.Fatal("contest URL ran as a kiosk")
		}
	}
	if checkKiosk("http://oj.example.edu", spec.Executable, false) == nil {
		t.Fatal("untrusted release site accepted")
	}
	t.Setenv(roomHandoffEnv, "unused")
	if checkKiosk(base, spec.Executable, false) == nil {
		t.Fatal("two different controllers enabled")
	}
}

func TestKioskUnlockRequiresFreshBindingAndRechecksBeforeLogin(t *testing.T) {
	for _, trial := range []string{"ok", "offline", "held", "revoked", "changed", "expired", "os-failed", "withdrawn-during-switch", "waiting-closed", "browser-failed", "reassigned"} {
		t.Run(trial, func(t *testing.T) {
			const tid = "68ea00000000000000000000"
			binding, proof := strings.Repeat("a", 64), strings.Repeat("b", 64)
			snap := roomView{ID: "abcd1234", Seat: "A-01", State: "released", Online: true}
			statusChecks := 0
			srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var args map[string]string
				if err := json.NewDecoder(r.Body).Decode(&args); err != nil || args["guard"] != "ubuntu" || args["tid"] != tid {
					t.Error("bad kiosk metadata", args)
				}
				reply := roomReply{roomView: snap, BindingRevision: binding}
				switch args["action"] {
				case "enter":
					reply.Ticket = strings.Repeat("c", 64)
					reply.Proof = proof
					switch trial {
					case "changed":
						reply.BindingRevision = strings.Repeat("d", 64)
					case "expired":
						w.WriteHeader(403)
						return
					case "revoked":
						reply.State = "revoked"
					}
				case "status":
					statusChecks++
					if trial == "reassigned" && statusChecks > 1 {
						reply.BindingRevision = strings.Repeat("f", 64)
					}
					if trial == "withdrawn-during-switch" {
						reply.State = "waiting"
						reply.Override = "hold"
					}
				default:
					t.Error("unexpected action", args["action"])
				}
				_ = json.NewEncoder(w).Encode(reply)
			}))
			defer srv.Close()
			dir := t.TempDir()
			gate := &trialKiosk{fail: trial == "os-failed"}
			opens := 0
			var c *roomController
			c = &roomController{registered: true, remote: roomRemote{api: &apiClient{base: srv.URL, http: srv.Client()}, tid: tid, guard: gate.mode()},
				kiosk: gate, lifetime: context.Background(), proofs: roomProofFiles{proof: filepath.Join(dir, "proof"), marker: filepath.Join(dir, "marker"), tid: tid},
				waiting: fakeWindow(), binding: binding, snapshot: snap, out: io.Discard,
				launch: func(url string, waiting bool) (roomWindow, error) {
					if waiting {
						_, token, _ := strings.Cut(url, "#")
						req := httptest.NewRequest("POST", "/init", strings.NewReader(`{"token":"`+token+`"}`))
						req.Header.Set("Content-Type", "application/json")
						c.portal.init(httptest.NewRecorder(), req)
						return fakeWindow(), nil
					}
					opens++
					if gate.calls != 1 || !strings.HasPrefix(url, srv.URL+"/hcb-agent/room/entry#") {
						t.Error("premature launch")
					}
					if trial == "browser-failed" {
						return nil, errors.New("browser denied")
					}
					return fakeWindow(), nil
				}}
			switch trial {
			case "offline":
				c.snapshot.Online = false
			case "held":
				c.snapshot.State = "waiting"
			case "waiting-closed":
				_ = c.waiting.Close()
				c.portal, _ = newRoomPortal("127.0.0.1:4821", c)
				c.poll(context.Background())
				if gate.calls != 0 || !windowRunning(c.waiting) || c.unlocked || opens != 0 {
					t.Fatal("closing waiting browser unlocked desktop")
				}
				return
			}
			err := c.enter(context.Background())
			if trial == "reassigned" {
				if err != nil || !c.unlocked || c.proofs.current() != proof {
					t.Fatal("first release failed")
				}
				c.poll(context.Background())
				if !c.retired || windowRunning(c.contest) || c.proofs.current() != "" || !c.unlocked || c.enter(context.Background()) == nil || opens != 1 {
					t.Fatal("fresh login required when a released seat changes owner")
				}
				return
			}
			if trial == "ok" {
				if err != nil || gate.calls != 1 || !c.unlocked || opens != 1 || c.proofs.current() != proof || c.report.stage != "desktop" {
					t.Fatal("release did not complete", err)
				}
				if err := c.enter(context.Background()); err != nil || gate.calls != 1 || opens != 1 {
					t.Fatal("release replayed")
				}
				c.offline(errors.New("temporary disconnect"))
				if !windowRunning(c.contest) || !c.unlocked {
					t.Fatal("connection loss disturbed active desktop")
				}
				return
			}
			if err == nil || c.proofs.current() != "" || windowRunning(c.contest) {
				t.Fatal("unexpected browser or terminal authorization")
			}
			if trial != "withdrawn-during-switch" && trial != "browser-failed" && trial != "os-failed" && gate.calls != 0 {
				t.Fatal("opened without permission")
			}
			if trial == "os-failed" && (!windowRunning(c.waiting) || c.unlocked || c.report.stage != "failed") {
				t.Fatal("failed to stay in waiting mode")
			}
			if _, err := os.Stat(c.proofs.proof); !os.IsNotExist(err) {
				t.Fatal("proof persisted")
			}
		})
	}
}
