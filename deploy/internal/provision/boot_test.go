package provision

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
	"sync/atomic"
	"testing"

	"hcb/deploy/internal/model"
)

func station(t *testing.T, p model.Plan) (boot, *fakeLink) {
	t.Helper()
	q := fresh(t)
	must(t, Stage(q.root, p, assets(t)))
	// systemd initializes an empty machine-id before the provisioner runs.
	must(t, q.write("etc/machine-id", []byte(strings.Repeat("d", 32)+"\n"), 0444))
	for _, program := range []string{"usr/bin/firefox-esr", "usr/bin/gcc-14", "usr/bin/g++-14", "usr/bin/javac", "usr/bin/python3", "usr/bin/clion", "usr/bin/codeblocks", "usr/bin/intellij-idea-community", "usr/bin/pycharm-community", "usr/share/code/bin/code"} {
		makeFile(t, filepath.Join(q.root, program), "fixture only", 0755)
	}
	must(t, q.link("usr/bin/code", "/usr/share/code/bin/code"))
	makeFile(t, filepath.Join(q.root, "proc/sys/kernel/hostname"), p.Hostname+"\n", 0644)
	makeFile(t, filepath.Join(q.root, "proc/sys/kernel/osrelease"), "6.8.0-generic\n", 0644)
	makeFile(t, filepath.Join(q.root, "proc/meminfo"), "MemTotal: 14900000 kB\n", 0644)
	n, f := newLink(t, q)
	return boot{n,
		func(context.Context, tree) error {
			return errors.New("fresh station must preserve installer-generated password")
		},
		func(context.Context, model.Plan, model.Report) error { return nil },
	}, f
}

func TestDesktopBinaryBehindGroupWritableCodeWrapper(t *testing.T) {
	p := plan()
	b, _ := station(t, p)
	must(t, os.Chmod(filepath.Join(b.tree.root, "usr/share/code/bin/code"), 0775))
	binary := filepath.Join(b.tree.root, "usr/share/code/code")
	makeFile(t, binary, "fixture only", 0755)
	for _, want := range []bool{true, false} {
		if !want {
			must(t, os.Chmod(binary, 0775))
		}
		checks, _ := b.tree.health(context.Background(), p, linkResult{IP: "10.99.0.21"}, b.run)
		found := false
		for _, c := range checks {
			if c.Name == "VS Code" {
				found = true
				if c.OK != want || c.Detail != "/usr/share/code/code" {
					t.Fatalf("unexpected Code check %+v, want ok=%t", c, want)
				}
			}
		}
		if !found {
			t.Fatal("no VS Code check")
		}
	}
}

func TestFirstBootRetriesOnlyReport(t *testing.T) {
	p := plan()
	b, f := station(t, p)
	var first string
	tries := 0
	b.send = func(_ context.Context, got model.Plan, r model.Report) error {
		tries++
		if got.Credential != p.Credential || got.Token != "" || got.Claim != "" {
			t.Fatal("unexpected local credential set")
		}
		data, err := json.Marshal(r)
		must(t, err)
		if strings.Contains(string(data), p.Credential) || strings.Contains(string(data), p.Token) {
			t.Fatal("confidential material in report")
		}
		if r.Phase != "ready" || r.BatchID != p.BatchID || r.IP != "10.99.0.21" || len(r.Checks) > 32 || len(r.Checks) < 20 {
			t.Fatalf("unexpected report %+v", r)
		}
		checks := make(map[string]bool)
		for _, c := range r.Checks {
			if len([]rune(c.Name)) > 64 || len([]rune(c.Detail)) > 256 {
				t.Fatal("oversized check")
			}
			checks[c.Name] = c.OK
		}
		for _, name := range []string{"Agent", "submit", "printfile", "GCC 14", "G++ 14", "Firefox ESR", "VS Code", "时钟同步", "装机服务"} {
			if !checks[name] {
				t.Fatalf("missing %s", name)
			}
		}
		if checks["比赛网站"] || !strings.Contains(r.Message, "暂不可达") {
			t.Fatal("Hydro warning missing")
		}
		if tries == 1 {
			first = string(data)
			return ErrPending
		}
		if string(data) != first {
			t.Fatal("retry changed report data")
		}
		return nil
	}
	ctx := context.Background()
	if !errors.Is(b.start(ctx), ErrPending) {
		t.Fatal("lost acknowledgement was not retryable")
	}
	absent(t, b.tree, marker)
	if get(t, b.tree, localState) != "ready\n" {
		t.Fatal("offline Deploy unnecessarily blocked local Agent")
	}
	mode(t, b.tree, planFile, 0600)
	mode(t, b.tree, reportFile, 0600)
	must(t, b.start(ctx))
	if f.verified != 1 || tries != 2 {
		t.Fatal("replayed the configuration while retrying")
	}
	absent(t, b.tree, planFile)
	mode(t, b.tree, marker, 0600)
	if get(t, b.tree, marker) != p.MAC {
		t.Fatal("incorrect initialization marker")
	}
	must(t, b.start(ctx))
	if f.verified != 1 || tries != 2 {
		t.Fatal("completed initialization replayed")
	}
}

func TestDynamicSeatUnitWaitsForReady(t *testing.T) {
	p := plan()
	p.Network = model.Network{Mode: "dhcp"}
	p.Seat, p.SeatNetwork = "", true
	b, f := station(t, p)
	b.send = func(_ context.Context, _ model.Plan, r model.Report) error {
		if r.Phase != "ready" {
			t.Fatal("failed dynamic readiness")
		}
		absent(t, b.tree, marker)
		return nil
	}
	must(t, b.start(context.Background()))
	if !strings.HasSuffix(f.calls[len(f.calls)-1], "--no-block start hcb-seatnetwork.service") {
		t.Fatal("dynamic service not started")
	}
	if !strings.Contains(get(t, b.tree, "etc/hcb/seat-network.private.json"), p.Credential) {
		t.Fatal("seat service credential was retired too soon")
	}
	absent(t, b.tree, planFile)
}

func TestFirstBootCriticalFailure(t *testing.T) {
	for _, reason := range []string{"address conflict", "missing Firefox", "credential setup"} {
		t.Run(reason, func(t *testing.T) {
			p := plan()
			b, f := station(t, p)
			switch reason {
			case "address conflict":
				f.failUp = true
			case "missing Firefox":
				must(t, b.unlink("usr/bin/firefox-esr"))
			case "credential setup":
				got, err := ReadPlan(filepath.Join(b.root, planFile))
				must(t, err)
				got.Image.Kind = "clone"
				must(t, b.json(planFile, got))
			}
			sent := false
			b.send = func(_ context.Context, _ model.Plan, r model.Report) error {
				sent = true
				if r.Phase != "failed" || len(r.Checks) == 0 {
					t.Fatal("critical failure marked ready")
				}
				return nil
			}
			if b.start(context.Background()) == nil || !sent {
				t.Fatal("missing failure report")
			}
			absent(t, b.tree, marker)
			if get(t, b.tree, localState) != "pending\n" {
				t.Fatal("Agent could enroll after critical check failed")
			}
			absent(t, b.tree, planFile)
		})
	}
}

func TestReportUsesScopedBearerAndRejectsRedirects(t *testing.T) {
	p := plan()
	r := model.Report{BatchID: p.BatchID, Phase: "ready", IP: "127.0.0.1", Message: "ready"}
	var hit atomic.Bool
	foreign := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hit.Store(true)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer foreign.Close()
	var status atomic.Int32
	status.Store(204)
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method == http.MethodHead {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if req.URL.Path != "/v1/boot/"+p.MachineID+"/report" || req.Method != "POST" || req.Header.Get("Authorization") != "Bearer "+p.Credential || req.Header.Get("Content-Type") != "application/json" {
			t.Error("invalid report request")
		}
		body, err := io.ReadAll(req.Body)
		if err != nil || strings.Contains(string(body), p.Token) || strings.Contains(string(body), p.Credential) {
			t.Error("unsafe body")
		}
		if status.Load() == 307 {
			w.Header().Set("Location", foreign.URL)
		}
		w.WriteHeader(int(status.Load()))
	}))
	defer s.Close()
	p.DeployURL = s.URL
	ctx := context.Background()
	must(t, (deployTrust{}).postReport(ctx, p, r))
	if !(deployTrust{}).probe(ctx, s.URL, r.IP) {
		t.Fatal("protected origin counted offline")
	}
	status.Store(307)
	if (deployTrust{}).postReport(ctx, p, r) == nil || hit.Load() {
		t.Fatal("report followed a redirect")
	}
	status.Store(503)
	if !errors.Is((deployTrust{}).postReport(ctx, p, r), ErrPending) {
		t.Fatal("temporary error not retried")
	}
	status.Store(403)
	if err := (deployTrust{}).postReport(ctx, p, r); err == nil || errors.Is(err, ErrPending) {
		t.Fatal("permanent failure not recognized")
	}
}

func TestUnexpectedLocalPlanNeverExecuted(t *testing.T) {
	b, f := station(t, plan())
	path := filepath.Join(b.root, planFile)
	must(t, os.Chmod(path, 0644))
	if b.start(context.Background()) == nil || len(f.calls) != 0 {
		t.Fatal("insecure plan was used")
	}
	must(t, os.Chmod(path, 0600))
	p := plan()
	must(t, b.json(planFile, p))
	if b.start(context.Background()) == nil || len(f.calls) != 0 {
		t.Fatal("raw installation plan was used post-install")
	}
}
