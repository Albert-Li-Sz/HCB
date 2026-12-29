package pxe

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"hcb/deploy/internal/model"
)

// TestQEMUNetworkBoot is an opt-in integration test. Run through
// deploy/boot/testdata/qemu-smoke.sh low-memory in the isolated Linux
// container it creates. The guest has a disposable sparse test disk.
// This server cannot issue a claim and the guest has too little RAM to even
// download the ISO. No host block devices, DHCP service or TAP are used.
func TestQEMUNetworkBoot(t *testing.T) {
	dir := os.Getenv("HCB_QEMU_BOOTDIR")
	if dir == "" || runtime.GOOS != "linux" || os.Getenv("HCB_PXE_ISOLATED_TEST") != "1" {
		t.Skip("requires a prepared Linux QEMU test environment")
	}
	if _, err := os.Stat("/.dockerenv"); err != nil {
		t.Fatal("expected an isolated Docker test environment")
	}
	nics, err := net.Interfaces()
	if err != nil {
		t.Fatal(err)
	}
	for _, nic := range nics {
		if nic.Name != "lo" && nic.Flags&net.FlagUp != 0 {
			t.Fatal("test requires an isolated network namespace")
		}
	}
	meta, err := ReadMetadata(dir)
	if err != nil || meta.Size < 2<<30 {
		t.Fatalf("expected full Ubuntu media: %v", err)
	}
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	const mac = "52:54:00:12:34:56"
	const machine = "PC-525400123456"
	origin := fmt.Sprintf("http://10.0.2.2:%d", ln.Addr().(*net.TCPAddr).Port)
	h, err := Handler(Config{Dir: dir, BaseURL: origin, CanBoot: func(s string) bool { return s == mac }})
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var received []string
	var token string
	var inv model.Inventory
	result := make(chan model.Report, 1)
	server := http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		received = append(received, r.URL.Path)
		switch r.URL.Path {
		case "/pxe/boot.ipxe":
			// The original script plus a serial console for diagnostics.
			rr := httptest.NewRecorder()
			h.ServeHTTP(rr, r)
			script := strings.Replace(rr.Body.String(), " ---", " console=ttyS0 ---", 1)
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte(script))
			return
		case "/pxe/initrd", "/pxe/vmlinuz":
			h.ServeHTTP(w, r)
			return
		}
		auth := r.Header.Get("Authorization")
		if !strings.HasPrefix(auth, "Bearer ") || !validDigest(strings.TrimPrefix(auth, "Bearer ")) || (token != "" && token != auth) {
			t.Error("missing or changed boot credential")
			http.Error(w, "auth", 401)
			return
		}
		token = auth
		p := model.Plan{MachineID: machine, State: "pending", DeployURL: origin, MAC: mac, TrustedLAN: true}
		switch r.URL.Path {
		case "/v1/boot/register":
			if json.NewDecoder(r.Body).Decode(&inv) != nil || inv.MAC != mac || inv.NIC == "" || inv.Firmware != "BIOS" ||
				len(inv.Disks) != 1 || inv.Disks[0].Name != "/dev/vda" || inv.Disks[0].Serial != "HCBVM001" || inv.Disks[0].Size != 32<<30 {
				t.Errorf("unexpected QEMU inventory: %+v", inv)
				http.Error(w, "inventory", 400)
				select {
				case result <- model.Report{}:
				default:
				}
				return
			}
		case "/v1/boot/" + machine + "/plan":
			if len(inv.Disks) != 1 {
				http.Error(w, "not registered", 409)
				return
			}
			p.State = "approved"
			p.BatchID = "qemu"
			p.Claim = strings.Repeat("e", 64)
			p.Disk = inv.Disks[0]
			p.Image = model.Image{Kind: "iso", Size: meta.Size, SHA256: meta.SHA256, URL: origin + "/v1/boot/" + machine + "/image"}
		case "/v1/boot/" + machine + "/report":
			var report model.Report
			if json.NewDecoder(r.Body).Decode(&report) != nil {
				t.Error("bad report")
			}
			w.WriteHeader(204)
			select {
			case result <- report:
			default:
			}
			return
		default:
			t.Errorf("unexpected resource or claim requested: %s", r.URL.Path)
			http.Error(w, "forbidden", 403)
			return
		}
		_ = json.NewEncoder(w).Encode(p)
	})}
	defer server.Close()
	go func() { _ = server.Serve(ln) }()

	disk := filepath.Join(t.TempDir(), "disposable.raw")
	sentinel := []byte("HCB QEMU TEST")
	if err := os.WriteFile(disk, sentinel, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(disk, 32<<30); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "qemu-system-x86_64",
		"-machine", "q35,accel=tcg", "-cpu", "max", "-m", "1408", "-smp", "2", "-no-reboot",
		"-nographic", "-serial", "stdio", "-monitor", "none", "-boot", "order=n",
		"-nic", "user,model=e1000,mac="+mac+",bootfile="+origin+"/pxe/boot.ipxe",
		"-drive", "file="+disk+",if=none,id=disposable,format=raw",
		"-device", "virtio-blk-pci,drive=disposable,serial=HCBVM001")
	var log bytes.Buffer
	cmd.Stdout = &log
	cmd.Stderr = &log
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	var report model.Report
	select {
	case report = <-result:
		cancel()
		<-done
	case err = <-done:
	}
	mu.Lock()
	defer mu.Unlock()
	t.Logf("requested resources: %v", received)
	if report.Phase != "failed" || !strings.Contains(report.Message, "insufficient RAM") {
		output := log.String()
		t.Fatalf("expected safe memory refusal, got %+v; qemu: %v\n%s", report, err, output[max(0, len(output)-4500):])
	}
	t.Logf("%s %s, %s %s, %s", inv.Firmware, inv.NIC, inv.Disks[0].Name, inv.Disks[0].Serial, report.Message)
	f, err := os.Open(disk)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	first := make([]byte, len(sentinel))
	if _, err := f.ReadAt(first, 0); err != nil || !bytes.Equal(first, sentinel) {
		t.Fatal("guest changed disk sentinel")
	}
}
