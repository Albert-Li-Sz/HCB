package provision

import (
	"bytes"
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

func must(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func makeFile(t testing.TB, name, content string, mode fs.FileMode) {
	t.Helper()
	must(t, os.MkdirAll(filepath.Dir(name), 0755))
	must(t, os.WriteFile(name, []byte(content), mode))
}

func temp(t testing.TB) string {
	t.Helper()
	name, err := filepath.EvalSymlinks(t.TempDir())
	must(t, err)
	return name
}

func plan() model.Plan {
	return model.Plan{
		MAC: "02:00:00:00:01:ff", MachineID: "PC-0200000001FF", Hostname: "HCB-A-001",
		BatchID: "B-test", State: "installing", Server: "http://hcb/d/demo", Tid: strings.Repeat("1", 24), SiteID: "main",
		Area: "A", Seat: "A-01", TrustedLAN: true, Token: strings.Repeat("a", 64), ExpiresAt: time.Now().Add(time.Hour).UnixMilli(),
		Credential: strings.Repeat("b", 64), DeployURL: "http://10.99.0.4:8090", Image: model.Image{Kind: "iso", URL: "https://image.invalid/secret"},
		Disk:    model.Disk{Serial: "disk-must-stay-off-installed-system"},
		Network: model.Network{Mode: "static", Address: "10.99.0.21/24", Gateway: "10.99.0.1", DNS: []string{"10.99.0.2", "10.99.0.3"}, HostIP: "10.99.0.9"},
	}
}

func assets(t testing.TB) Assets {
	t.Helper()
	dir := temp(t)
	// Enough of a little-endian ELF64 header for the same media inspection
	// performed by the Python installer. The binary is never executed.
	h := make([]byte, 64)
	copy(h, "\x7fELF\x02\x01")
	h[18] = 0x3e
	for _, name := range []string{"hcb-provision", "hcb-agent"} {
		makeFile(t, filepath.Join(dir, name), string(h), 0755)
	}
	installer := "../../../scripts/install-contest-agent.py"
	if p := os.Getenv("HCB_TEST_INSTALLER"); p != "" {
		installer = p
	}
	script, err := os.ReadFile(installer)
	must(t, err)
	makeFile(t, filepath.Join(dir, "install-contest-agent.py"), string(script), 0644)
	return Assets{PackageDir: dir, Binary: filepath.Join(dir, "hcb-provision")}
}

func fresh(t testing.TB) tree {
	t.Helper()
	root := temp(t)
	files := map[string]string{
		"usr/lib/os-release": "ID=ubuntu\nVERSION_ID=\"24.04\"\n",
		"etc/hosts":          "127.0.0.1 localhost\n127.0.1.1 prior\n10.0.0.3 mirror # example\n",
		"etc/passwd":         "root:x:0:0::/root:/bin/bash\ncontestant:x:1000:1000::/home/contestant:/bin/bash\n",
		"etc/group":          "root:x:0:\ncontestant:x:1000:\naudio:x:29:contestant\n",
		"etc/shadow":         "root:*:19000:0:99999:7:::\ncontestant:temporary-hash:19000:0:99999:7:::\n",
		"etc/skel/.profile":  "default\n",
		"etc/skel/.config/Code/User/settings.json": "{}\n",
		"etc/gdm3/custom.conf":                     "[daemon]\nAutomaticLogin=old\n\n[other]\nExample=true\n",
		"etc/machine-id":                           strings.Repeat("e", 32) + "\n",
		"home/contestant/.profile":                 "original\n",
		policies:                                   `{"policies":{"Bookmarks":[{"URL":"https://domjudge/","Title":"Contest Site"},{"Title":"Documentation","URL":"https://docs.invalid/"}],"Homepage":{"Locked":true,"URL":"https://domjudge/"},"DisableTelemetry":true}}`,
	}
	for k, v := range files {
		makeFile(t, filepath.Join(root, k), v, 0644)
	}
	// Model the existing Ubuntu paths, even when the test runner uses
	// umask 077. The installer must not loosen existing directory modes.
	for _, dir := range []string{"usr", "etc", "etc/firefox", "etc/firefox/policies"} {
		must(t, os.Chmod(filepath.Join(root, dir), 0755))
	}
	q := tree{root}
	makeFile(t, filepath.Join(root, "var/lib/dbus/machine-id"), strings.Repeat("4", 32)+"\n", 0444)
	makeFile(t, filepath.Join(root, "etc/ssl/private/ssl-cert-snakeoil.key"), "master", 0640)
	makeFile(t, filepath.Join(root, "etc/ssl/certs/ssl-cert-snakeoil.pem"), "master", 0644)
	must(t, q.link("etc/ssl/certs/982b6250.0", "ssl-cert-snakeoil.pem"))
	must(t, q.link("etc/skel/.local/bin/g++", "/usr/bin/g++-14"))
	return q
}

func TestPrivateInstallationDirectoryRemainsPrivate(t *testing.T) {
	q := fresh(t)
	must(t, os.Chmod(filepath.Join(q.root, "usr"), 0700))
	if err := Stage(q.root, plan(), assets(t)); err == nil || !strings.Contains(err.Error(), "inaccessible installation directory") {
		t.Fatalf("expected refusal of private directory, got %v", err)
	}
	mode(t, q, "usr", 0700)
	absent(t, q, agentPath)
}

func get(t testing.TB, q tree, file string) string {
	t.Helper()
	b, err := q.read(file, 2<<20)
	must(t, err)
	return string(b)
}

func absent(t testing.TB, q tree, file string) {
	t.Helper()
	if _, err := os.Lstat(filepath.Join(q.root, file)); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("%s was not removed (%v)", file, err)
	}
}

func mode(t testing.TB, q tree, path string, perm fs.FileMode) {
	t.Helper()
	st, err := os.Lstat(filepath.Join(q.root, path))
	must(t, err)
	if st.Mode().Perm() != perm {
		t.Fatalf("%s mode %o, want %o", path, st.Mode().Perm(), perm)
	}
}

func TestPlanBeforeAndAfterClaim(t *testing.T) {
	a := assets(t)
	p := plan()
	must(t, Check(p, a))
	pre := p
	pre.State = "approved"
	pre.Token, pre.Credential, pre.ExpiresAt = "", "", 0
	pre.SeatNetwork, pre.Seat = true, ""
	pre.Network = model.Network{Mode: "dhcp"}
	pre.Claim = strings.Repeat("d", 64)
	must(t, Check(pre, a))
	q := fresh(t)
	if Stage(q.root, pre, a) == nil {
		t.Fatal("approved plan staged before claim")
	}
	absent(t, q, planFile)
	absent(t, q, agentPath)
	for label, mutate := range map[string]func(*model.Plan){
		"pending":             func(p *model.Plan) { p.State = "pending" },
		"bare HTTP":           func(p *model.Plan) { p.TrustedLAN = false },
		"unsuitable endpoint": func(p *model.Plan) { p.Server = "http://not-private.example.net" },
		"untrusted origin":    func(p *model.Plan) { p.DeployURL += "/path" },
		"scope":               func(p *model.Plan) { p.Tid = strings.Repeat("0", 24) },
		"seat":                func(p *model.Plan) { p.Seat = "B-01" },
		"broadcast":           func(p *model.Plan) { p.Network.Address = "10.99.0.255/24" },
		"controller IP":       func(p *model.Plan) { p.Network.Address = "10.99.0.4/24" },
		"wrong MAC":           func(p *model.Plan) { p.MAC = "02:00:00:00:01:fe" },
		"multicast MAC":       func(p *model.Plan) { p.MAC = "01:00:00:00:01:ff"; p.MachineID = "PC-0100000001FF" },
		"hostname":            func(p *model.Plan) { p.Hostname = "host\nmail" },
		"missing credential":  func(p *model.Plan) { p.Credential = "" },
		"reused token":        func(p *model.Plan) { p.Token = p.Credential },
		"expired token":       func(p *model.Plan) { p.ExpiresAt = time.Now().Add(-time.Minute).UnixMilli() },
		"dynamic without token": func(p *model.Plan) {
			p.SeatNetwork = true
			p.Token, p.ExpiresAt, p.Seat = "", 0, ""
			p.Network = model.Network{Mode: "dhcp"}
		},
		"approved with secrets": func(p *model.Plan) { p.State = "approved" },
		"wrong image":           func(p *model.Plan) { p.Image.Kind = "clone" },
	} {
		t.Run(label, func(t *testing.T) {
			x := p
			mutate(&x)
			if err := Check(x, a); err == nil || strings.Contains(err.Error(), p.Token) || strings.Contains(err.Error(), p.Credential) {
				t.Fatalf("wanted a safe rejection, got %v", err)
			}
		})
	}
}

func TestPrivatePlanAndAssets(t *testing.T) {
	q := fresh(t)
	p := plan()
	must(t, q.json(planFile, p))
	path := filepath.Join(q.root, planFile)
	got, err := ReadPlan(path)
	must(t, err)
	if got.Credential != p.Credential {
		t.Fatal("lost report credential")
	}
	must(t, os.Chmod(path, 0644))
	if _, err = ReadPlan(path); err == nil {
		t.Fatal("public plan accepted")
	}
	must(t, os.Chmod(path, 0600))
	must(t, os.WriteFile(path, []byte(`{"unrecognized":"`+p.Token+`"}`), 0600))
	if _, err = ReadPlan(path); err == nil || strings.Contains(err.Error(), p.Token) {
		t.Fatal("unsafe parsing")
	}
	must(t, os.Symlink(path, path+"-link"))
	if _, err = ReadPlan(path + "-link"); err == nil {
		t.Fatal("plan symlink accepted")
	}
	a := assets(t)
	must(t, os.Chmod(a.Binary, 0777))
	if Check(p, a) == nil {
		t.Fatal("writable binary accepted")
	}
	must(t, os.Chmod(a.Binary, 0755))
	must(t, os.WriteFile(a.Binary, []byte("not an executable"), 0755))
	if Check(p, a) == nil {
		t.Fatal("invalid binary accepted")
	}
}

func TestFreshSealRestore(t *testing.T) {
	q, a, p := fresh(t), assets(t), plan()
	must(t, Stage(q.root, p, a))
	must(t, q.checkLinks())
	absent(t, q, "etc/ssl/private/ssl-cert-snakeoil.key")
	absent(t, q, "etc/ssl/certs/982b6250.0")
	if link, err := os.Readlink(filepath.Join(q.root, "var/lib/dbus/machine-id")); err != nil || link != "/etc/machine-id" || get(t, q, "etc/machine-id") != "" {
		t.Fatal("copied master machine identity")
	}
	if get(t, q, localState) != "pending\n" || strings.Count(get(t, q, startRoom), roomGuard) != 1 {
		t.Fatal("missing local enrollment gate")
	}
	mode(t, q, localState, 0644)
	if Stage(q.root, p, a) == nil {
		t.Fatal("overwrote a deployed station")
	}
	for path, perm := range map[string]fs.FileMode{planFile: 0600, private: 0700, agentPath: 0755, configPath: 0644, enrollmentPath: 0600, filepath.Dir(enrollmentPath): 0700, service: 0644, binPath: 0755} {
		mode(t, q, path, perm)
	}
	var enroll enrollment
	must(t, json.Unmarshal([]byte(get(t, q, enrollmentPath)), &enroll))
	if enroll.Token != p.Token || enroll.Scope != scope(p) || enroll.MachineID != p.MachineID || enroll.Seat != p.Seat || !enroll.TrustedLAN {
		t.Fatal("wrong enrollment")
	}
	cfg := get(t, q, configPath)
	if !strings.Contains(cfg, `"trustedLAN":true`) || !strings.Contains(cfg, `"room":true`) {
		t.Fatal("missing public policy")
	}
	for _, file := range []string{configPath, service, policies, "etc/hostname", "etc/hosts", autostart, "opt/hcb/start-room"} {
		raw := get(t, q, file)
		if strings.Contains(raw, p.Token) || strings.Contains(raw, p.Credential) {
			t.Fatalf("%s leaked a secret", file)
		}
	}
	saved := get(t, q, planFile)
	if !strings.Contains(saved, p.Credential) || strings.Contains(saved, p.Token) || strings.Contains(saved, p.Disk.Serial) || strings.Contains(saved, p.Image.URL) {
		t.Fatal("wrong first-boot data")
	}
	if flex := get(t, q, policies); strings.Count(flex, p.Server+"/contest/"+p.Tid) != 2 || !strings.Contains(flex, "Documentation") || !strings.Contains(flex, "DisableTelemetry") {
		t.Fatal("Firefox policies were lost")
	}
	if !strings.Contains(get(t, q, "etc/hosts"), "10.0.0.3 mirror") || !strings.Contains(get(t, q, "etc/hosts"), "127.0.1.1 "+p.Hostname) {
		t.Fatal("hostname update lost other names")
	}
	if got, err := os.Readlink(filepath.Join(q.root, serviceLink)); err != nil || got != "../hcb-provision.service" {
		t.Fatal("systemd service not enabled")
	}
	for _, file := range []string{"etc/ssh/ssh_host_ed25519_key", "etc/ssh/ssh_host_ed25519_key.pub", "etc/shadow-", "home/contestant/.ssh/id_ed25519", "home/contestant/.config/HCB Agent/room.key", "var/lib/cloud/instances/id/user-data.txt", "var/lib/NetworkManager/secret_key", "etc/netplan/50-cloud-init.yaml", "etc/ssl/private/ssl-cert-snakeoil.key"} {
		makeFile(t, filepath.Join(q.root, file), "synthetic confidential data", 0600)
	}
	must(t, q.seal())
	must(t, CheckSeal(q.root))
	for _, rel := range []string{agentPath, configPath, home, "etc/ssh/ssh_host_ed25519_key", "var/lib/cloud", "var/lib/NetworkManager", planFile} {
		absent(t, q, rel)
	}
	if strings.Contains(get(t, q, "etc/shadow"), "temporary-hash") || get(t, q, "etc/machine-id") != "" || strings.Contains(get(t, q, policies), p.Tid) {
		t.Fatal("identity not reset")
	}
	makeFile(t, filepath.Join(q.root, "etc/ssh/ssh_host_rsa_key"), "residue", 0600)
	if CheckSeal(q.root) == nil {
		t.Fatal("resealed master leaked a host key")
	}
	must(t, q.unlink("etc/ssh/ssh_host_rsa_key"))
	a.Clone = true
	p.Image.Kind = "clone"
	p.Server, p.Tid, p.Hostname = "https://other.invalid", strings.Repeat("3", 24), "HCB-B-004"
	p.Token, p.ExpiresAt = "", 0
	// A clone is restorable from the initramfs with no Python installer.
	must(t, os.Remove(filepath.Join(a.PackageDir, "install-contest-agent.py")))
	must(t, Stage(q.root, p, a))
	absent(t, q, sealPath)
	if strings.Count(get(t, q, startRoom), roomGuard) != 1 {
		t.Fatal("clone duplicated the launcher gate")
	}
	absent(t, q, enrollmentPath)
	absent(t, q, home+"/.ssh/id_ed25519")
	if get(t, q, home+"/.profile") != "default\n" {
		t.Fatal("home not reconstructed")
	}
	if path, err := os.Readlink(filepath.Join(q.root, home, ".local/bin/g++")); err != nil || path != "/usr/bin/g++-14" {
		t.Fatal("lost compiler link")
	}
	if strings.Count(get(t, q, policies), p.Server+"/contest/"+p.Tid) != 2 {
		t.Fatal("clone still shows master contest")
	}
	if !bytes.Equal([]byte(get(t, q, configPath)), configJSON(p)) {
		t.Fatal("wrong clone configuration")
	}
	if CheckSeal(q.root) == nil {
		t.Fatal("restored target still authorized for capture")
	}
}

func TestDynamicStagingAndCredentialCleanup(t *testing.T) {
	p := plan()
	p.SeatNetwork, p.Seat = true, ""
	p.Network = model.Network{Mode: "dhcp", HostIP: "10.99.0.9"}
	q := fresh(t)
	must(t, Stage(q.root, p, assets(t)))
	pub, priv := "etc/hcb/seat-network.json", "etc/hcb/seat-network.private.json"
	mode(t, q, pub, 0644)
	mode(t, q, priv, 0600)
	if strings.Contains(get(t, q, pub), p.Credential) || !strings.Contains(get(t, q, priv), p.Credential) || strings.Contains(get(t, q, priv), p.Token) {
		t.Fatal("scope markers contain the wrong credentials")
	}
	must(t, q.seal())
	absent(t, q, pub)
	absent(t, q, priv)
	must(t, CheckSeal(q.root))
}

func TestOfflineGuards(t *testing.T) {
	p, a := plan(), assets(t)
	t.Run("reject installer supplied by the target", func(t *testing.T) {
		q := fresh(t)
		untrusted := a
		untrusted.PackageDir = filepath.Join(q.root, "tmp/package")
		for _, file := range []string{"install-contest-agent.py", "hcb-agent"} {
			data, err := os.ReadFile(filepath.Join(a.PackageDir, file))
			must(t, err)
			makeFile(t, filepath.Join(untrusted.PackageDir, file), string(data), 0755)
		}
		if err := Stage(q.root, p, untrusted); err == nil {
			t.Fatal("trusted code from target")
		}
		absent(t, q, agentPath)
	})
	for _, root := range []string{"", ".", "/", "/etc/..", "relative/path"} {
		if _, err := offline(root); err == nil {
			t.Fatalf("allowed unsafe root %q", root)
		}
	}
	for _, path := range []string{"etc/hosts", "opt", "usr/local/bin", "etc/netplan", "home/contestant/.config", "var/lib/hcb-deploy", "etc/systemd/system"} {
		t.Run(path, func(t *testing.T) {
			q := fresh(t)
			outside := temp(t)
			sentinel := filepath.Join(outside, "sentinel")
			makeFile(t, sentinel, "untouched", 0644)
			dest := filepath.Join(q.root, path)
			must(t, os.RemoveAll(dest))
			must(t, os.MkdirAll(filepath.Dir(dest), 0755))
			must(t, os.Symlink(outside, dest))
			if Stage(q.root, p, a) == nil {
				t.Fatalf("accepted symlink %s", path)
			}
			entries, err := os.ReadDir(outside)
			must(t, err)
			if len(entries) != 1 || entries[0].Name() != "sentinel" {
				t.Fatal("wrote outside offline tree")
			}
		})
	}
}

func TestSealRefusesContaminatedMaster(t *testing.T) {
	for _, file := range []string{"root/.ssh/authorized_keys", "etc/skel/.config/HCB Agent/deploy.json", "etc/ssl/private/company.key", "home/other/.profile", "opt/hcb/token"} {
		t.Run(file, func(t *testing.T) {
			q := fresh(t)
			must(t, Stage(q.root, plan(), assets(t)))
			makeFile(t, filepath.Join(q.root, file), "private", 0600)
			if q.seal() == nil {
				t.Fatalf("sealed unsafe source containing %s", file)
			}
			absent(t, q, sealPath)
			if get(t, q, home+"/.profile") != "original\n" {
				t.Fatal("removed unrelated data before validation")
			}
		})
	}
}

// Compare a same-process whole-file reference with the actual streaming
// stage path. Both publish atomically with file and directory synchronization.
func BenchmarkStageBinary(b *testing.B) {
	dir := temp(b)
	src, dst := filepath.Join(dir, "package"), filepath.Join(dir, "target")
	const size = 8 << 20
	must(b, os.WriteFile(src, make([]byte, size), 0755))
	b.Run("whole-file-reference", func(b *testing.B) {
		b.ReportAllocs()
		b.SetBytes(size)
		for i := 0; i < b.N; i++ {
			raw, err := os.ReadFile(src)
			if err != nil {
				b.Fatal(err)
			}
			if err = writeAtomic(dst, raw, 0755); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("stream", func(b *testing.B) {
		b.ReportAllocs()
		b.SetBytes(size)
		for i := 0; i < b.N; i++ {
			if err := copyFile(src, dst); err != nil {
				b.Fatal(err)
			}
		}
	})
}
