package pxe

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func fixture(t testing.TB) Config {
	t.Helper()
	dir := t.TempDir()
	meta := Metadata{SHA256: strings.Repeat("f", 64), Size: 1234}
	for name, field := range map[string]*string{"vmlinuz": &meta.KernelSHA256, "initrd": &meta.InitrdSHA256} {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(name+"-contents"), 0600); err != nil {
			t.Fatal(err)
		}
		sum, _, err := digest(path)
		if err != nil {
			t.Fatal(err)
		}
		*field = sum
	}
	data, _ := json.Marshal(meta)
	if err := os.WriteFile(filepath.Join(dir, "boot.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	return Config{Dir: dir, BaseURL: "http://10.1.2.3:8090", CanBoot: func(mac string) bool { return mac == "52:54:00:12:34:56" }}
}

func request(h http.Handler, method, path, rng string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	req.Host = "wrong-host.example"
	if rng != "" {
		req.Header.Set("Range", rng)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestDiscoveryThenLocalBoot(t *testing.T) {
	cfg := fixture(t)
	canBoot := true
	cfg.CanBoot = func(mac string) bool { return canBoot && mac == "52:54:00:12:34:56" }
	h, err := Handler(cfg)
	if err != nil {
		t.Fatal(err)
	}
	path := "/pxe/boot.ipxe"
	r := request(h, "GET", path, "")
	if r.Code != 200 || r.Header().Get("Cache-Control") != "no-store" ||
		!strings.Contains(r.Body.String(), cfg.BaseURL+"/pxe/boot.ipxe?mac=${netX/mac:hexhyp}") {
		t.Fatal(r.Body.String())
	}
	allowed := path + "?mac=52-54-00-12-34-56"
	s := request(h, "GET", allowed, "").Body.String()
	for _, want := range []string{"#!ipxe\n", "kernel " + cfg.BaseURL + "/pxe/vmlinuz", "ip=dhcp BOOTIF=01-52-54-00-12-34-56",
		"boot=hcb netboot=hcb", "hcb_url=" + cfg.BaseURL, "autoinstall subiquity.autoinstallpath=/run/hcb/autoinstall.yaml",
		"initrd --name initrd " + cfg.BaseURL + "/pxe/initrd", "boot || exit\n"} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q in %q", want, s)
		}
	}
	if strings.Contains(s, "wrong-host") || strings.Contains(s, "Bearer") {
		t.Fatal(s)
	}
	for _, q := range []string{"mac=52:54:00:12:34:57", "mac=", "mac=ff-ff-ff-ff-ff-ff", "mac=00:00:00:00:00:00", "mac=52:54:00:12:34:56%0Aboot",
		"mac=52:54:00:12:34:56&mac=52:54:00:12:34:57", "mac=52:54:00:12:34:56&cmd=boot", "other=x"} {
		if got := request(h, "GET", path+"?"+q, "").Body.String(); got != localBoot {
			t.Errorf("%s: %q", q, got)
		}
	}
	canBoot = false
	if got := request(h, "GET", allowed, "").Body.String(); got != localBoot {
		t.Fatalf("stale authorization: %q", got)
	}
	cfg.CanBoot = nil
	if bootScript(cfg)("") != localBoot {
		t.Fatal("no policy should default to local boot")
	}
}

func TestServeVerifiedResources(t *testing.T) {
	cfg := fixture(t)
	h, verified, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	m, err := ReadMetadata(cfg.Dir)
	if err != nil || m != verified || m.Size != 1234 || !validDigest(m.SHA256) {
		t.Fatal(err)
	}
	for _, path := range []string{"/pxe/", "/pxe/boot.json", "/pxe/.env", "/pxe/../initrd", "/pxe/initrd/"} {
		if r := request(h, "GET", path, ""); r.Code != 404 {
			t.Errorf("%s exposed", path)
		}
	}
	if r := request(h, "HEAD", "/pxe/vmlinuz", ""); r.Code != 200 || r.Body.Len() != 0 {
		t.Errorf("unexpected HEAD: %d", r.Code)
	}
	if r := request(h, "POST", "/pxe/initrd", ""); r.Code != 405 {
		t.Errorf("unexpected POST: %d", r.Code)
	}
	r := request(h, "GET", "/pxe/initrd", "bytes=2-4")
	if r.Code != 206 || r.Body.String() != "itr" || strings.Trim(r.Header().Get("ETag"), "\"") != m.InitrdSHA256 {
		t.Fatalf("range: %d %s", r.Code, r.Body)
	}
	if err := os.WriteFile(filepath.Join(cfg.Dir, "initrd"), []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if r := request(h, "GET", "/pxe/initrd", ""); r.Code != 503 {
		t.Fatal("replaced asset served")
	}
	if _, err := Handler(cfg); err == nil {
		t.Fatal("corrupt asset accepted")
	}
	disabled, err := Handler(Config{})
	if err != nil || request(disabled, "GET", "/pxe/boot.ipxe", "").Code != 404 {
		t.Fatal("empty dir should disable PXE")
	}
}

func TestOpenUsesOneMetadataSnapshot(t *testing.T) {
	cfg := fixture(t)
	h, m, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	want := m.InitrdSHA256
	m.InitrdSHA256 = strings.Repeat("0", 64)
	b, _ := json.Marshal(m)
	if err := os.WriteFile(filepath.Join(cfg.Dir, "boot.json"), b, 0600); err != nil {
		t.Fatal(err)
	}
	r := request(h, "HEAD", "/pxe/initrd", "")
	if r.Code != 200 || strings.Trim(r.Header().Get("ETag"), "\"") != want {
		t.Fatal("running handler silently adopted changed metadata")
	}
	if _, m, err := Open(cfg); err == nil || m != (Metadata{}) {
		t.Fatal("new handler accepted unverified metadata")
	}
}

func TestAssetSymlink(t *testing.T) {
	cfg := fixture(t)
	path := filepath.Join(cfg.Dir, "vmlinuz")
	if err := os.Rename(path, path+".bak"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path+".bak", path); err != nil {
		t.Skip("symlinks unavailable")
	}
	if _, err := ReadMetadata(cfg.Dir); err == nil {
		t.Fatal("public resource followed a symlink")
	}
}

func TestValidateOrigin(t *testing.T) {
	for _, s := range []string{"http://127.0.0.1:8080", "http://10.0.2.2", "http://192.168.1.1:80", "https://10.0.2.2:8443"} {
		if err := ValidateOrigin(s); err != nil {
			t.Errorf("%q: %v", s, err)
		}
	}
	for _, s := range []string{"", "http://user@10.2.3.4", "http://10.0.1.2:0", "http://10.0.1.2:65536", "https://10.1.2.3/",
		"https://10.1.2.3?x", "http://10.0.0.1\nboot", "http://8.8.8.8", "http://10.0.0.1 #", "https://[::1]", "file:///usr/lib",
		"http://10.0.0.1:", "http://10.0.1.1:80%0Aexit", "http://10.0.0.2:81/?cmd=boot"} {
		if ValidateOrigin(s) == nil {
			t.Errorf("unsafe origin %q", s)
		}
	}
}

// Report the allocations of the iPXE dispatch path for large venues.
func BenchmarkBootScript(b *testing.B) {
	script := bootScript(fixture(b))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if !bytes.HasPrefix([]byte(script("mac=52-54-00-12-34-56")), []byte("#!ipxe")) {
			b.Fatal("invalid iPXE")
		}
	}
}

func TestPrivateCARequiresHTTPS(t *testing.T) {
	cfg := fixture(t)
	m, err := ReadMetadata(cfg.Dir)
	if err != nil {
		t.Fatal(err)
	}
	m.RequiresTLS = true
	b, _ := json.Marshal(m)
	if err := os.WriteFile(filepath.Join(cfg.Dir, "boot.json"), b, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Handler(cfg); err == nil {
		t.Fatal("HTTP would strand a client requiring a private CA")
	}
	cfg.BaseURL = "https://10.1.2.3"
	if _, err := Handler(cfg); err != nil {
		t.Fatal(err)
	}
}
