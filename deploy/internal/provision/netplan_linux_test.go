package provision

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"hcb/deploy/internal/model"
)

// Run the real generator when available, with a throwaway --root-dir only.
// No profiles are installed or activated on the test machine.
func TestStockNetplanGenerator(t *testing.T) {
	tool := profileGenerator()
	if _, err := os.Stat(tool); os.IsNotExist(err) {
		t.Skip("Ubuntu Netplan generator unavailable")
	}
	for _, mode := range []string{"static", "dhcp"} {
		t.Run(mode, func(t *testing.T) {
			q, p := tree{temp(t)}, plan()
			if mode == "dhcp" {
				p.Network = model.Network{Mode: "dhcp"}
			}
			must(t, q.write(netplanFile, renderNetwork(p), 0600))
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, tool, "--root-dir", q.root)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("generate: %v, %s", err, out)
			}
			path := filepath.Join(q.root, "run/NetworkManager/system-connections/netplan-hcb-lan.nmconnection")
			raw, err := os.ReadFile(path)
			must(t, err)
			items := []string{"id=HCB-Contest", "uuid=" + profileID(p.MAC), "mac-address=" + p.MAC, "may-fail=false", "dad-timeout=3000", "autoconnect-priority=990"}
			if mode == "dhcp" {
				items = append(items, "method=auto")
			} else {
				items = append(items, "method=manual", "address1=10.99.0.21/24", "dns=10.99.0.2;10.99.0.3;", "route1=0.0.0.0/0,10.99.0.1")
			}
			for _, item := range items {
				if !strings.Contains(string(raw), item) {
					t.Fatalf("expected %q in nmconnection, got %s", item, raw)
				}
			}
		})
	}
}

// systemd rejects combinations that look reasonable in a textual unit.
// Parse the exact bytes staged on Ubuntu without contacting PID 1.
func TestStockSystemdUnit(t *testing.T) {
	const analyze = "/usr/bin/systemd-analyze"
	if _, err := os.Stat(analyze); err != nil {
		t.Skip("systemd-analyze unavailable")
	}
	info, err := exec.Command(analyze, "--help").Output()
	if err != nil || !strings.Contains(string(info), "--recursive-errors=") {
		t.Skip("systemd-analyze 255 or newer required")
	}
	q := tree{temp(t)}
	must(t, q.write(service, []byte(firstUnit), 0644))
	must(t, q.write(binPath, []byte("placeholder"), 0755))
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, analyze, "verify", "--man=no", "--generators=no", "--recursive-errors=no", "--root="+q.root, "/"+service)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("systemd-analyze: %v, %s", err, out)
	}
}
