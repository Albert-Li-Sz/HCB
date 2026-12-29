package provision

import (
	"context"
	"encoding/pem"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"hcb/deploy/internal/model"
)

func TestDeployTrustIsScoped(t *testing.T) {
	s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	s.Config.ErrorLog = log.New(io.Discard, "", 0)
	s.StartTLS()
	defer s.Close()
	ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: s.Certificate().Raw})
	a, q, p := assets(t), fresh(t), plan()
	a.CA = filepath.Join(a.PackageDir, "ca.pem")
	makeFile(t, a.CA, string(ca), 0644)
	if Check(p, a) == nil {
		t.Fatal("accepted CA for a plain HTTP controller")
	}
	p.Server, p.DeployURL = s.URL, s.URL
	must(t, Stage(q.root, p, a))
	mode(t, q, deployCAPath, 0600)
	absent(t, q, "usr/local/share/ca-certificates/hcb.crt")
	trust, err := q.trust()
	must(t, err)
	ctx := context.Background()
	result := trust.probeEndpoints(ctx, p, "127.0.0.1")
	if !result.Deploy || result.Hydro {
		t.Fatalf("deployment trust crossed a service boundary: %+v", result)
	}
	must(t, trust.postReport(ctx, p, model.Report{BatchID: p.BatchID, Phase: "ready", IP: "127.0.0.1"}))
	must(t, os.Chmod(filepath.Join(q.root, deployCAPath), 0644))
	if _, err := q.trust(); err == nil {
		t.Fatal("accepted wrong CA mode")
	}
	must(t, os.WriteFile(a.CA, append(ca, []byte("\n-----BEGIN PRIVATE KEY-----\n")...), 0644))
	if Check(p, a) == nil {
		t.Fatal("accepted extra key material")
	}
}

func TestConfigureScopeWithoutReimaging(t *testing.T) {
	p := plan()
	p.Network = model.Network{Mode: "dhcp"}
	p.Seat, p.SeatNetwork = "", true
	b, f := station(t, p)
	q := b.tree
	ctx := context.Background()
	if err := q.configure(ctx, p, f.command, func() error { return nil }); err == nil {
		t.Fatal("configured unfinished workstation")
	}
	must(t, b.start(ctx))
	prior := get(t, q, netplanFile)
	sentinel := get(t, q, home+"/.profile")
	disabled := 0
	disable := func() error { disabled++; return nil }
	must(t, q.configure(ctx, p, f.command, disable))
	if disabled != 0 {
		t.Fatal("already-matching site unnecessarily reset the seat service")
	}
	p.Server, p.Tid, p.SiteID = "https://venue.invalid", strings.Repeat("9", 24), "branch"
	must(t, q.configure(ctx, p, f.command, disable))
	if disabled != 1 || !strings.Contains(f.calls[len(f.calls)-1], "stop hcb-seatnetwork.service") {
		t.Fatal("did not retire the stale seat service")
	}
	if !strings.Contains(get(t, q, configPath), p.Tid) || strings.Count(get(t, q, policies), p.Server+"/contest/"+p.Tid) != 2 {
		t.Fatal("contest entry did not change")
	}
	if get(t, q, netplanFile) != prior || get(t, q, home+"/.profile") != sentinel {
		t.Fatal("configure changed the network or contestant home")
	}
}
