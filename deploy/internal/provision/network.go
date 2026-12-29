package provision

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"net/netip"
	"os"
	"regexp"
	"strings"
	"time"

	"hcb/deploy/internal/model"
)

const (
	netplanFile   = "etc/netplan/99-hcb-deploy.yaml"
	netplanHeader = "# Managed by HCB Deploy\n"
	hostsTag      = " # HCB Deploy"
	journalFile   = private + "/network.pending"
	nmcli         = "/usr/bin/nmcli"
	generate      = "/usr/libexec/netplan/generate"
)

var (
	connectionID = regexp.MustCompile(`^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$`)
	ifaceName    = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,14}$`)
)

func profileID(mac string) string {
	return "8ea02d32-c425-41d1-9d70-" + strings.ReplaceAll(mac, ":", "")
}

// Use NetworkManager's IPv4 address conflict detection before activation.
// Requiring IPv4 prevents an available IPv6 link from masking DAD failure.
func renderNetwork(p model.Plan) []byte {
	var b strings.Builder
	fmt.Fprintf(&b, netplanHeader+`network:
  version: 2
  ethernets:
    hcb-lan:
      renderer: NetworkManager
      match:
        macaddress: %q
      dhcp4: %t
`, p.MAC, p.Network.Mode == "dhcp")
	if p.Network.Mode == "static" {
		fmt.Fprintf(&b, "      addresses: [%q]\n", p.Network.Address)
		if p.Network.Gateway != "" {
			fmt.Fprintf(&b, "      routes:\n        - to: default\n          via: %q\n", p.Network.Gateway)
		}
		if len(p.Network.DNS) > 0 {
			fmt.Fprintf(&b, "      nameservers:\n        addresses: [%s]\n", strings.Join(p.Network.DNS, ", "))
		}
	}
	fmt.Fprintf(&b, `      networkmanager:
        name: "HCB-Contest"
        uuid: %q
        passthrough:
          connection.autoconnect-priority: "990"
          ipv4.may-fail: "false"
          ipv4.dad-timeout: "3000"
`, profileID(p.MAC))
	return []byte(b.String())
}

func hostsWithHCB(old []byte, hostIP string) ([]byte, error) {
	if hostIP == "" {
		return old, nil
	}
	var lines []string
	present := false
	for _, line := range strings.Split(strings.TrimRight(string(old), "\n"), "\n") {
		if strings.HasSuffix(line, hostsTag) {
			continue
		}
		data, _, _ := strings.Cut(line, "#")
		f := strings.Fields(data)
		for i := 1; i < len(f); i++ {
			if !strings.EqualFold(f[i], "hcb") {
				continue
			}
			if f[0] != hostIP {
				return nil, errors.New("existing hcb alias points to a different server")
			}
			present = true
		}
		lines = append(lines, line)
	}
	if !present {
		lines = append(lines, hostIP+" hcb"+hostsTag)
	}
	return []byte(strings.Join(lines, "\n") + "\n"), nil
}

type linkResult struct {
	IP            string
	Hydro, Deploy bool
}

type network struct {
	tree
	run    runner
	find   func(string) (string, error)
	verify func(context.Context, string, model.Plan) (linkResult, error)
}

func device(mac string) (string, error) {
	all, err := net.Interfaces()
	if err != nil {
		return "", err
	}
	var name string
	for _, i := range all {
		if i.HardwareAddr.String() != mac {
			continue
		}
		if name != "" || !ifaceName.MatchString(i.Name) {
			return "", errors.New("ambiguous or unsupported network interface")
		}
		name = i.Name
	}
	if name == "" {
		return "", errors.New("approved network interface not found")
	}
	return name, nil
}

func currentIP(name, expected string) string {
	dev, err := net.InterfaceByName(name)
	if err != nil || dev.Flags&net.FlagUp == 0 {
		return ""
	}
	addrs, err := dev.Addrs()
	if err != nil {
		return ""
	}
	for _, a := range addrs {
		prefix, err := netip.ParsePrefix(a.String())
		if err == nil && prefix.Addr().Is4() && prefix.Addr().IsGlobalUnicast() && (expected == "" || prefix.String() == expected) {
			return prefix.Addr().String()
		}
	}
	return ""
}

func (trust deployTrust) client(base, ip string) *http.Client {
	d := net.Dialer{Timeout: 3 * time.Second}
	if ip != "" {
		d.LocalAddr = &net.TCPAddr{IP: net.ParseIP(ip).To4()}
	}
	return &http.Client{
		Transport:     &http.Transport{TLSClientConfig: &tls.Config{RootCAs: trust.pool, MinVersion: tls.VersionTLS12}, DialContext: model.DialContextFor(base, d), DisableKeepAlives: true, MaxResponseHeaderBytes: 64 << 10},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Timeout:       5 * time.Second,
	}
}

func (trust deployTrust) probe(ctx context.Context, base, ip string) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, base, nil)
	if err != nil {
		return false
	}
	resp, err := trust.client(base, ip).Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	// A protected origin may require sign-in or not have a HEAD route.
	return resp.StatusCode >= 200 && resp.StatusCode < 500
}

func (trust deployTrust) probeEndpoints(ctx context.Context, p model.Plan, ip string) linkResult {
	type result struct{ hydro, ok bool }
	ch := make(chan result, 2)
	go func() { ch <- result{true, (deployTrust{}).probe(ctx, p.Server, ip)} }()
	go func() { ch <- result{false, trust.probe(ctx, p.DeployURL, ip)} }()
	r := linkResult{IP: ip}
	for i := 0; i < 2; i++ {
		x := <-ch
		if x.hydro {
			r.Hydro = x.ok
		} else {
			r.Deploy = x.ok
		}
	}
	return r
}

func (trust deployTrust) verifyLink(ctx context.Context, name string, p model.Plan) (linkResult, error) {
	ctx, cancel := context.WithTimeout(ctx, 22*time.Second)
	defer cancel()
	var r linkResult
	dynamic := p.SeatNetwork && p.Network.Mode == "static"
	for delay := 500 * time.Millisecond; ; delay = min(delay*2, 4*time.Second) {
		if ip := currentIP(name, p.Network.Address); ip != "" {
			r = trust.probeEndpoints(ctx, p, ip)
			if r.Hydro || r.Deploy && !dynamic {
				return r, nil
			}
		}
		select {
		case <-ctx.Done():
			if dynamic {
				return r, errors.New("Hydro unreachable from proposed seat address")
			}
			return r, errors.New("approved IPv4 or deployment network unavailable")
		case <-time.After(delay):
		}
	}
}

// Persistent checkpoint for a link loss, rejected address, or power cut.
// It never contains the report bearer or enrollment credentials.
type checkpoint struct {
	MAC     string
	Managed bool
	Prior   string
	Netplan []byte
	Hosts   []byte
}

func (n network) prior(ctx context.Context, name string) (string, error) {
	active, err := n.run(ctx, nmcli, "--get-values", "GENERAL.CON-UUID", "device", "show", name)
	if err != nil {
		return "", err
	}
	if active == "--" || active == "" {
		return "", nil
	}
	if !connectionID.MatchString(active) {
		return "", errors.New("unable to determine prior network profile")
	}
	return active, nil
}

// Netplan 1.2 split NetworkManager profile generation out of its
// systemd generator. Ubuntu 24.04 ships the earlier combined program.
func profileGenerator() string {
	const configure = "/usr/libexec/netplan/configure"
	if _, err := os.Stat(configure); !errors.Is(err, fs.ErrNotExist) {
		return configure
	}
	return generate
}

func (n network) reload(ctx context.Context) error {
	if _, err := n.run(ctx, profileGenerator()); err != nil {
		return err
	}
	_, err := n.run(ctx, nmcli, "connection", "reload")
	return err
}

func (n network) up(ctx context.Context, name, uuid string) error {
	if uuid == "" {
		_, err := n.run(ctx, nmcli, "--wait", "25", "device", "connect", name)
		return err
	}
	_, err := n.run(ctx, nmcli, "--wait", "25", "connection", "up", "uuid", uuid, "ifname", name)
	return err
}

func (n network) recover(ctx context.Context, mac string) error {
	raw, err := n.read(journalFile, 4<<20)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var c checkpoint
	if json.Unmarshal(raw, &c) != nil || c.MAC != mac || c.Prior != "" && !connectionID.MatchString(c.Prior) ||
		c.Netplan != nil && !bytes.HasPrefix(c.Netplan, []byte(netplanHeader)) {
		return errors.New("invalid network recovery checkpoint")
	}
	name, err := n.find(mac)
	if err != nil {
		return err
	}
	return n.restore(ctx, name, c)
}

func (n network) restore(ctx context.Context, name string, c checkpoint) error {
	if c.Hosts != nil {
		if err := n.write("etc/hosts", c.Hosts, 0644); err != nil {
			return err
		}
	}
	if c.Managed {
		if c.Netplan == nil {
			if err := n.unlink(netplanFile); err != nil {
				return err
			}
		} else if err := n.write(netplanFile, c.Netplan, 0600); err != nil {
			return err
		}
		if err := n.reload(ctx); err != nil {
			return err
		}
		if err := n.up(ctx, name, c.Prior); err != nil {
			return err
		}
	}
	return n.unlink(journalFile)
}

func (n network) activate(ctx context.Context, p model.Plan, name string) error {
	if err := n.write(netplanFile, renderNetwork(p), 0600); err != nil {
		return err
	}
	if err := n.reload(ctx); err != nil {
		return err
	}
	uuid := profileID(p.MAC)
	if p.Network.Mode == "static" {
		values, err := n.run(ctx, nmcli, "--get-values", "ipv4.dad-timeout,ipv4.may-fail", "connection", "show", "uuid", uuid)
		parts := strings.Fields(values)
		if err != nil || len(parts) != 2 || parts[0] != "3000" || parts[1] != "no" {
			return errors.New("NetworkManager did not enable mandatory IPv4 conflict detection")
		}
	}
	if err := n.up(ctx, name, uuid); err != nil {
		return errors.New("address conflict or network activation failed")
	}
	return nil
}

func (n network) apply(ctx context.Context, p model.Plan) (result linkResult, err error) {
	if err = validNetwork(p); err != nil {
		return
	}
	if err = n.recover(ctx, p.MAC); err != nil {
		return
	}
	name, err := n.find(p.MAC)
	if err != nil {
		return result, err
	}
	c := checkpoint{MAC: p.MAC, Managed: p.Network.Mode != "keep"}
	if c.Managed {
		c.Netplan, err = n.read(netplanFile, 65536)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return result, err
		}
		if c.Netplan != nil && !bytes.HasPrefix(c.Netplan, []byte(netplanHeader)) {
			return result, errors.New("refusing to overwrite an unmanaged network profile")
		}
		c.Prior, err = n.prior(ctx, name)
		if err != nil {
			return result, err
		}
	}
	var hosts []byte
	if p.Network.HostIP != "" {
		c.Hosts, err = n.read("etc/hosts", 1<<20)
		if err != nil {
			return result, err
		}
		hosts, err = hostsWithHCB(c.Hosts, p.Network.HostIP)
		if err != nil {
			return result, err
		}
		if bytes.Equal(hosts, c.Hosts) {
			c.Hosts = nil
		}
	}
	if !c.Managed && c.Hosts == nil {
		return n.verify(ctx, name, p)
	}
	if err = n.json(journalFile, c); err != nil {
		return result, err
	}
	defer func() {
		if err == nil {
			return
		}
		// A timed-out operation must not cancel the rollback itself.
		undo, cancel := context.WithTimeout(context.Background(), 40*time.Second)
		defer cancel()
		if rollback := n.restore(undo, name, c); rollback != nil {
			err = fmt.Errorf("%w, network recovery pending: %v", err, rollback)
		} else {
			err = fmt.Errorf("%w, previous configuration restored", err)
		}
	}()
	if c.Hosts != nil {
		if err = n.write("etc/hosts", hosts, 0644); err != nil {
			return result, err
		}
	}
	if c.Managed {
		if err = n.activate(ctx, p, name); err != nil {
			return result, err
		}
	}
	if result, err = n.verify(ctx, name, p); err != nil {
		return result, err
	}
	err = n.unlink(journalFile)
	return
}

// ApplyNetwork is injected only into the root-owned seat service. Neither
// the Agent nor a shell command can supply raw settings to the provisioner.
func ApplyNetwork(ctx context.Context, p model.Plan) error {
	if !p.SeatNetwork || p.Network.Mode != "static" {
		return errors.New("expected an approved seat address")
	}
	t, err := live()
	if err != nil {
		return err
	}
	if err := t.checkLinks(); err != nil {
		return err
	}
	if stamp, err := t.read(marker, 1024); err != nil || string(stamp) != p.MAC {
		return errors.New("workstation has not completed first boot")
	}
	trust, err := t.trust()
	if err != nil {
		return err
	}
	_, err = (network{t, run, device, trust.verifyLink}).apply(ctx, p)
	return err
}
