package seatnetwork

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"hcb/deploy/internal/model"
)

func fixturePlan() model.Plan {
	return model.Plan{
		BatchID: "batch-42", State: "installing", MachineID: "PC-02000000CC01", MAC: "02:00:00:00:cc:01",
		Server: "https://hcb/d/system", Tid: strings.Repeat("1", 24), SiteID: "main", Area: "A2",
		SeatNetwork: true, Network: model.Network{Mode: "dhcp"},
		DeployURL: "https://deploy.lan", Token: strings.Repeat("2", 64), Credential: strings.Repeat("3", 64),
		ExpiresAt: time.Now().Add(time.Hour).UnixMilli(), Claim: "private-claim", Disk: model.Disk{Name: "private-disk"},
		Image: model.Image{URL: "https://example.invalid/private-image"},
	}
}

func TestProfileScopePermissionsAndCleanup(t *testing.T) {
	root := t.TempDir()
	p := fixturePlan()
	p.TrustedLAN = true
	p.Server = "http://hcb/d/system"
	for i := 0; i < 2; i++ {
		if err := Stage(root, p, accountName); err != nil {
			t.Fatal(err)
		}
	}
	c, err := load(root)
	if err != nil || c != fromPlan(p) {
		t.Fatal("failed private round trip", err)
	}
	for name, perm := range map[string]fs.FileMode{privateFile: 0600, publicFile: 0644, unitFile: 0644} {
		path := filepath.Join(root, name)
		info, err := os.Lstat(path)
		if err != nil || info.Mode() != perm {
			t.Errorf("unexpected permissions for %s", name)
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, secret := range []string{p.Token, p.Claim, p.Disk.Name, p.Image.URL} {
			if strings.Contains(string(raw), secret) {
				t.Errorf("unexpected material in %s", name)
			}
		}
		if name != privateFile && strings.Contains(string(raw), p.Credential) {
			t.Errorf("private credential in %s", name)
		}
		switch name {
		case publicFile:
			var fields map[string]any
			if json.Unmarshal(raw, &fields) != nil || len(fields) != 4 || fields["server"] != p.Server ||
				fields["tid"] != p.Tid || fields["siteId"] != p.SiteID || fields["trustedLAN"] != true {
				t.Error("unexpected public marker schema")
			}
		case unitFile:
			for _, want := range []string{"ConditionPathExists=/var/lib/hcb-deploy/initialized", "After=hcb-provision.service NetworkManager.service", "ExecStart=/usr/local/sbin/hcb-provision seat-network", "RuntimeDirectory=hcb-seatnetwork"} {
				if !strings.Contains(string(raw), want) {
					t.Errorf("service missing %s", want)
				}
			}
		}
	}
	if target, err := os.Readlink(filepath.Join(root, linkFile)); err != nil || target != linkTarget {
		t.Error("service not enabled")
	}
	if err := writeJSON(root, stateFile, receipt{}, 0600); err != nil {
		t.Fatal(err)
	}
	if err := Stage(root, model.Plan{}, accountName); err != nil {
		t.Fatal(err)
	}
	if err := Remove(root); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{privateFile, publicFile, stateFile, unitFile, linkFile} {
		if _, err := os.Lstat(filepath.Join(root, name)); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("stale %s", name)
		}
	}
}

func TestStageRequiresClaimAndEnrollment(t *testing.T) {
	for name, mutate := range map[string]func(*model.Plan){
		"token":              func(p *model.Plan) { p.Token = "" },
		"shared token":       func(p *model.Plan) { p.Token = p.Credential },
		"postinstall bearer": func(p *model.Plan) { p.Credential = "" },
		"expired":            func(p *model.Plan) { p.ExpiresAt = 1 },
		"unclaimed":          func(p *model.Plan) { p.State = "approved" },
		"not DHCP":           func(p *model.Plan) { p.Network.Mode = "keep" },
		"preselected":        func(p *model.Plan) { p.Seat = "A2-01" },
		"unproven machine":   func(p *model.Plan) { p.MachineID = "PC-02000000CC03" },
		"multicast MAC":      func(p *model.Plan) { p.MachineID = "PC-03000000CC01"; p.MAC = "03:00:00:00:cc:01" },
		"wrong area":         func(p *model.Plan) { p.Area = "a?" },
		"invalid tid":        func(p *model.Plan) { p.Tid = strings.Repeat("0", 24) },
		"invalid site":       func(p *model.Plan) { p.SiteID = "../a" },
		"untrusted server":   func(p *model.Plan) { p.Server = "http://hcb" },
		"untrusted origin":   func(p *model.Plan) { p.DeployURL = "http://10.0.0.1" },
		"origin path":        func(p *model.Plan) { p.DeployURL += "/d/system" },
	} {
		t.Run(name, func(t *testing.T) {
			p := fixturePlan()
			mutate(&p)
			root := t.TempDir()
			if err := Stage(root, p, accountName); err == nil {
				t.Fatal("accepted invalid plan")
			}
			if files, _ := os.ReadDir(root); len(files) != 0 {
				t.Fatal("changed target on rejected plan")
			}
		})
	}
	if err := Stage(t.TempDir(), fixturePlan(), "root"); err == nil {
		t.Fatal("accepted a different account")
	}
}

func TestUnsafeProfileRejected(t *testing.T) {
	for _, root := range []string{"/", ".", "target"} {
		if err := Remove(root); err == nil {
			t.Fatalf("accepted unsafe offline root %q", root)
		}
	}
	root := t.TempDir()
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "etc")); err != nil {
		t.Fatal(err)
	}
	if Stage(root, fixturePlan(), accountName) == nil {
		t.Fatal("followed an etc symlink")
	}
	if files, _ := os.ReadDir(outside); len(files) != 0 {
		t.Fatal("changed another directory")
	}

	root = t.TempDir()
	if err := Stage(root, fixturePlan(), accountName); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(root, privateFile), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := load(root); err == nil {
		t.Fatal("loaded a public credential")
	}
	if err := os.Chmod(filepath.Join(root, privateFile), 0600); err != nil {
		t.Fatal(err)
	}
	if err := writeJSON(root, publicFile, marker{}, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := load(root); err == nil {
		t.Fatal("ignored marker mismatch")
	}
	if err := os.Remove(filepath.Join(root, linkFile)); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, linkFile)); err != nil {
		t.Fatal(err)
	}
	if Remove(root) == nil {
		t.Fatal("removed a foreign unit link")
	}
}

func TestBootRequiresMatchingInitializationStamp(t *testing.T) {
	root := t.TempDir()
	plan := fixturePlan()
	if err := Stage(root, plan, accountName); err != nil {
		t.Fatal(err)
	}
	if _, err := loadInitialized(root); err == nil {
		t.Fatal("accepted before readiness acknowledgement")
	}
	for _, m := range []struct {
		mac   string
		mode  fs.FileMode
		allow bool
	}{
		{"02:00:00:00:cc:02", 0600, false}, {plan.MAC, 0644, false}, {plan.MAC, 0600, true},
	} {
		if err := write(root, initMarker, []byte(m.mac), m.mode); err != nil {
			t.Fatal(err)
		}
		if _, err := loadInitialized(root); (err == nil) != m.allow {
			t.Errorf("unexpected initialization status for %q %o", m.mac, m.mode)
		}
	}
}

func TestPreserveExistingPrivateDirectory(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, filepath.Dir(publicFile))
	if err := os.MkdirAll(path, 0700); err != nil {
		t.Fatal(err)
	}
	if Stage(root, fixturePlan(), accountName) == nil {
		t.Fatal("an inaccessible marker could bypass the network gate")
	}
	if st, err := os.Stat(path); err != nil || st.Mode().Perm() != 0700 {
		t.Fatal("changed administrator directory permissions")
	}
}
