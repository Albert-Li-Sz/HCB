package provision

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"hcb/deploy/internal/model"
)

const priorUUID = "22e3c20a-7750-4c76-8b44-5c2277e2d183"

type fakeLink struct {
	calls                        []string
	prior                        string
	dad                          string
	failUp, failRestore, offline bool
	verified                     int
	hydro                        bool
}

func (f *fakeLink) command(_ context.Context, bin string, args ...string) (string, error) {
	cmd := bin + " " + strings.Join(args, " ")
	f.calls = append(f.calls, cmd)
	switch {
	case strings.Contains(cmd, "GENERAL.CON-UUID"):
		return f.prior, nil
	case strings.Contains(cmd, "ipv4.dad-timeout"):
		return f.dad, nil
	case strings.Contains(cmd, "connection up uuid "+priorUUID) && f.failRestore:
		return "", errors.New("recovery interrupted")
	case strings.Contains(cmd, "connection up uuid 8ea02") && f.failUp:
		return "", errors.New("address already active")
	case bin == "/usr/bin/timedatectl":
		return "yes", nil
	}
	return "", nil
}

func newLink(t *testing.T, q tree) (network, *fakeLink) {
	t.Helper()
	must(t, q.mkdir(private, 0700))
	f := &fakeLink{prior: priorUUID, dad: "3000\nno"}
	n := network{q, f.command,
		func(mac string) (string, error) {
			if mac != plan().MAC {
				return "", errors.New("wrong MAC")
			}
			return "enp2s0", nil
		},
		func(_ context.Context, name string, p model.Plan) (linkResult, error) {
			f.verified++
			if name != "enp2s0" {
				t.Errorf("expected the approved NIC")
			}
			if f.offline {
				return linkResult{}, errors.New("no endpoint")
			}
			ip := strings.Split(p.Network.Address, "/")[0]
			if ip == "" {
				ip = "10.99.0.200"
			}
			return linkResult{IP: ip, Deploy: true, Hydro: f.hydro}, nil
		},
	}
	return n, f
}

func TestStaticNetworkAndSeatAssignment(t *testing.T) {
	p, q := plan(), fresh(t)
	n, f := newLink(t, q)
	must(t, q.write("etc/netplan/50-unrelated.yaml", []byte("original\n"), 0600))
	r, err := n.apply(context.Background(), p)
	must(t, err)
	if r.IP != "10.99.0.21" || !r.Deploy || r.Hydro {
		t.Fatal("did not allow offline Hydro")
	}
	mode(t, q, netplanFile, 0600)
	data := get(t, q, netplanFile)
	for _, v := range []string{
		`macaddress: "02:00:00:00:01:ff"`, `addresses: ["10.99.0.21/24"]`, `via: "10.99.0.1"`, `addresses: [10.99.0.2, 10.99.0.3]`,
		`ipv4.dad-timeout: "3000"`, `ipv4.may-fail: "false"`, `dhcp4: false`, `uuid: "8ea02d32-c425-41d1-9d70-0200000001ff"`,
	} {
		if !strings.Contains(data, v) {
			t.Errorf("missing %q in %s", v, data)
		}
	}
	if get(t, q, "etc/netplan/50-unrelated.yaml") != "original\n" {
		t.Fatal("changed another interface")
	}
	if !strings.Contains(get(t, q, "etc/hosts"), "10.99.0.9 hcb"+hostsTag) {
		t.Fatal("hcb mapping unavailable")
	}
	if !strings.Contains(f.calls[len(f.calls)-1], "ifname enp2s0") {
		t.Fatal("activation not restricted to approved NIC")
	}
	absent(t, q, journalFile)
	// A single-step reassignment writes the same managed profile.
	f.prior = profileID(p.MAC)
	p.Network.Address = "10.99.0.32/24"
	p.Network.HostIP = "10.99.0.10"
	p.SeatNetwork = true
	f.hydro = true
	_, err = n.apply(context.Background(), p)
	must(t, err)
	if hosts := get(t, q, "etc/hosts"); strings.Count(hosts, hostsTag) != 1 || strings.Contains(hosts, "10.99.0.9 ") {
		t.Fatal("stale aliased host")
	}
}

func TestKeepAndDHCP(t *testing.T) {
	p, q := plan(), fresh(t)
	n, f := newLink(t, q)
	p.Network = model.Network{Mode: "keep"}
	_, err := n.apply(context.Background(), p)
	must(t, err)
	if len(f.calls) != 0 || f.verified != 1 {
		t.Fatal("keep changed the active connection")
	}
	absent(t, q, netplanFile)
	p.Network = model.Network{Mode: "dhcp"}
	_, err = n.apply(context.Background(), p)
	must(t, err)
	raw := get(t, q, netplanFile)
	if !strings.Contains(raw, "dhcp4: true") || strings.Contains(raw, "addresses:") || strings.Contains(raw, "routes:") {
		t.Fatal("bad DHCP configuration")
	}
}

func TestNetworkRollback(t *testing.T) {
	for _, tc := range []struct {
		name  string
		fault func(*fakeLink)
		prior bool
	}{
		{"missing duplicate checks", func(f *fakeLink) { f.dad = "0\nyes" }, false},
		{"IP conflict", func(f *fakeLink) { f.failUp = true }, false},
		{"unreachable", func(f *fakeLink) { f.offline = true }, true},
		{"DHCP fallback", func(f *fakeLink) { f.prior = "--"; f.offline = true }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, q := plan(), fresh(t)
			n, f := newLink(t, q)
			hosts := get(t, q, "etc/hosts")
			if tc.prior {
				must(t, q.write(netplanFile, []byte(netplanHeader+"old\n"), 0600))
			}
			tc.fault(f)
			_, err := n.apply(context.Background(), p)
			if err == nil || !strings.Contains(err.Error(), "restored") {
				t.Fatalf("did not roll back: %v", err)
			}
			if got := get(t, q, "etc/hosts"); got != hosts {
				t.Fatal("failed to restore hosts")
			}
			if tc.prior {
				if get(t, q, netplanFile) != netplanHeader+"old\n" {
					t.Fatal("old netplan lost")
				}
			} else {
				absent(t, q, netplanFile)
			}
			absent(t, q, journalFile)
			last := f.calls[len(f.calls)-1]
			if !strings.Contains(last, priorUUID) && !strings.Contains(last, "device connect enp2s0") {
				t.Fatal("old profile not reactivated")
			}
			if tc.name == "missing duplicate checks" && f.verified != 0 {
				t.Fatal("DAD was bypassed")
			}
		})
	}
}

func TestInterruptedNetworkChange(t *testing.T) {
	p, q := plan(), fresh(t)
	n, f := newLink(t, q)
	f.failRestore = true
	f.offline = true
	_, err := n.apply(context.Background(), p)
	if err == nil || !strings.Contains(err.Error(), "recovery pending") {
		t.Fatalf("expected interrupted rollback, got %v", err)
	}
	mode(t, q, journalFile, 0600)
	if strings.Contains(get(t, q, journalFile), p.Credential) {
		t.Fatal("checkpoint leaked credentials")
	}
	f.failRestore = false
	if n.recover(context.Background(), "other-mac") == nil {
		t.Fatal("restored to wrong device")
	}
	must(t, n.recover(context.Background(), p.MAC))
	absent(t, q, journalFile)
	absent(t, q, netplanFile)
}

func TestRejectUnmanagedInputs(t *testing.T) {
	for _, file := range []string{netplanFile, "etc/hosts", journalFile} {
		t.Run(file, func(t *testing.T) {
			p, q := plan(), fresh(t)
			n, _ := newLink(t, q)
			must(t, q.write(file, []byte("10.99.0.99 HCB # local override\n"), 0600))
			if _, err := n.apply(context.Background(), p); err == nil {
				t.Fatal("overwrote unmanaged data")
			}
			if get(t, q, file) != "10.99.0.99 HCB # local override\n" {
				t.Fatal("modified unmanaged file")
			}
		})
	}
	p, q := plan(), fresh(t)
	n, _ := newLink(t, q)
	dest := filepath.Join(temp(t), "sentinel")
	makeFile(t, dest, "not a network file", 0600)
	must(t, q.link(netplanFile, dest))
	if _, err := n.apply(context.Background(), p); err == nil {
		t.Fatal("followed symlink")
	}
	raw, err := os.ReadFile(dest)
	must(t, err)
	if string(raw) != "not a network file" {
		t.Fatal("modified an external file")
	}
}

func BenchmarkRenderNetwork(b *testing.B) {
	p := plan()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		_ = renderNetwork(p)
	}
}
