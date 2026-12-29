package bootnet

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func example() Config {
	return Config{
		Mode: "isolated", Interface: "enp2s0.20", Server: "10.20.0.2/22",
		Deploy: "http://10.20.0.2:8090/", InstallDir: "/srv/hcb/bootnet",
		Pool: "10.20.0.100-10.20.3.240", BIOS: "bios", UEFI: "uefi",
	}
}

func TestInvalidNetworkPlans(t *testing.T) {
	for name, edit := range map[string]func(*Config){
		"no mode":          func(c *Config) { c.Mode = "" },
		"proxy plus pool":  func(c *Config) { c.Mode = "proxy" },
		"proxy plus DNS":   func(c *Config) { c.Mode, c.Pool, c.DNS = "proxy", "", "10.20.0.3" },
		"interface option": func(c *Config) { c.Interface = "eno1\nport=53" },
		"wildcard":         func(c *Config) { c.Interface = "en*" },
		"loopback":         func(c *Config) { c.Interface = "lo" },
		"shell expansion":  func(c *Config) { c.InstallDir = "/srv/$(test)" },
		"parent":           func(c *Config) { c.InstallDir = "/srv/../tmp" },
		"loader omitted":   func(c *Config) { c.BIOS, c.UEFI = "", "" },
		"pin only":         func(c *Config) { c.UEFI, c.UEFIHash = "", "abc" },
		"server missing":   func(c *Config) { c.Server = "" },
		"ipv6":             func(c *Config) { c.Server = "fc00::1/64" },
		"public network":   func(c *Config) { c.Server = "10.20.0.2/7" },
		"network address":  func(c *Config) { c.Server = "10.20.0.0/22" },
		"broadcast":        func(c *Config) { c.Server = "10.20.3.255/22" },
		"server overlap":   func(c *Config) { c.Pool = "10.20.0.2-10.20.0.100" },
		"empty pool":       func(c *Config) { c.Pool = "" },
		"reversed pool":    func(c *Config) { c.Pool = "10.20.0.5-10.20.0.4" },
		"cross subnet":     func(c *Config) { c.Pool = "10.20.0.5-10.20.4.5" },
		"pool broadcast":   func(c *Config) { c.Pool = "10.20.0.100-10.20.3.255" },
		"reserved overlap": func(c *Config) { c.Reserved = "10.20.0.4-10.20.0.8,10.20.3.240-10.20.3.250" },
		"bad reservation":  func(c *Config) { c.Reserved = "10.20.0.4" },
		"gateway overlap":  func(c *Config) { c.Router = "10.20.0.100" },
		"gateway subnet":   func(c *Config) { c.Router = "10.20.4.1" },
		"DNS overlap":      func(c *Config) { c.DNS = "10.20.0.100" },
		"DNS broadcast":    func(c *Config) { c.DNS = "10.20.3.255" },
		"deploy overlap":   func(c *Config) { c.Deploy = "http://10.20.0.100:8080" },
		"no gateway":       func(c *Config) { c.Deploy = "http://10.21.0.2" },
		"public origin":    func(c *Config) { c.Deploy = "https://8.8.8.8" },
		"bad port":         func(c *Config) { c.Deploy = "http://10.20.0.2:65536" },
		"url credential":   func(c *Config) { c.Deploy = "http://guest@10.20.0.2" },
		"ipxe injection":   func(c *Config) { c.Deploy = "http://10.20.0.2\nshell" },
		"query string":     func(c *Config) { c.Deploy = "http://10.20.0.2/?token=x" },
	} {
		t.Run(name, func(t *testing.T) {
			c := example()
			edit(&c)
			if _, err := c.validate(); err == nil {
				t.Fatal("accepted invalid configuration")
			}
		})
	}
}

func rendered(t *testing.T, c Config) string {
	t.Helper()
	l, err := c.validate()
	if err != nil {
		t.Fatal(err)
	}
	return c.render(l)
}

func requireLines(t *testing.T, conf string, lines ...string) {
	t.Helper()
	for _, line := range lines {
		if !strings.Contains("\n"+conf, "\n"+line+"\n") {
			t.Errorf("missing line %s", line)
		}
	}
}

func TestIsolated(t *testing.T) {
	c := example()
	c.Reserved = "10.20.0.4-10.20.0.99,10.20.3.241-10.20.3.254"
	conf := rendered(t, c)
	requireLines(t, conf,
		"port=0", "interface=enp2s0.20", "bind-interfaces", "except-interface=lo",
		"enable-tftp=enp2s0.20", "tftp-root=/srv/hcb/bootnet/tftp",
		"dhcp-range=10.20.0.100,10.20.3.240,255.255.252.0,2h", "dhcp-lease-max=909",
		"dhcp-ignore-clid", "dhcp-option=option:router", "dhcp-option=option:dns-server",
		"dhcp-userclass=set:ipxe,iPXE", "dhcp-match=set:ipxe,175",
		"dhcp-boot=tag:!ipxe,tag:arch0,undionly.kpxe,,10.20.0.2",
		"dhcp-boot=tag:!ipxe,tag:arch7,ipxe.efi,,10.20.0.2",
		"dhcp-boot=tag:!ipxe,tag:arch9,ipxe.efi,,10.20.0.2")
	if strings.Contains(conf, "pxe-service") || strings.Contains(conf, "dhcp-ignore=") {
		t.Fatal("isolated DHCP must also serve the installer OS")
	}
	c.Router, c.DNS, c.Deploy = "10.20.0.1", "10.21.0.3", "https://10.21.0.4"
	requireLines(t, rendered(t, c), "dhcp-option=option:router,10.20.0.1", "dhcp-option=option:dns-server,10.21.0.3")
}

func TestProxy(t *testing.T) {
	c := example()
	c.Mode, c.Pool = "proxy", ""
	conf := rendered(t, c)
	requireLines(t, conf, "dhcp-range=10.20.0.2,proxy,255.255.252.0",
		"pxe-service=tag:!ipxe,0,HCB Deploy,undionly.kpxe,10.20.0.2",
		"pxe-service=tag:!ipxe,7,HCB Deploy,ipxe.efi,10.20.0.2",
		"pxe-service=tag:!ipxe,9,HCB Deploy,ipxe.efi,10.20.0.2",
		"dhcp-ignore=tag:!arch0,tag:!arch7,tag:!arch9")
	if strings.Contains(conf, "dhcp-lease") || strings.Contains(conf, "dhcp-option=") || strings.Count(conf, "dhcp-range=") != 1 {
		t.Fatal("proxy must not lease addresses or supply routing options")
	}
	c.BIOS = ""
	if conf := rendered(t, c); strings.Contains(conf, "arch0") || strings.Contains(conf, "undionly.kpxe") {
		t.Fatal("advertised a missing BIOS loader")
	}
	c.UEFI, c.BIOS = "", "bios"
	if conf := rendered(t, c); strings.Contains(conf, "arch7") || strings.Contains(conf, "ipxe.efi") {
		t.Fatal("advertised a missing UEFI loader")
	}
}

func TestNoLoaderLoop(t *testing.T) {
	c := example()
	for _, mode := range []string{"isolated", "proxy"} {
		c.Mode = mode
		if mode == "proxy" {
			c.Pool = ""
		}
		conf := rendered(t, c)
		for _, arch := range []string{"0", "7", "9"} {
			requireLines(t, conf, "dhcp-boot=tag:ipxe,tag:arch"+arch+",http://10.20.0.2:8090/pxe/boot.ipxe,,10.20.0.2")
		}
		for _, line := range strings.Split(conf, "\n") {
			if (strings.Contains(line, "undionly.kpxe") || strings.Contains(line, "ipxe.efi")) && !strings.Contains(line, "tag:!ipxe,") {
				t.Fatalf("unconditional loader in %s", line)
			}
		}
	}
}

// Optional parser check. --test never starts a daemon or binds any port.
func TestDnsmasqSyntax(t *testing.T) {
	binary, err := exec.LookPath("dnsmasq")
	if err != nil {
		t.Skip("dnsmasq unavailable")
	}
	c := example()
	for _, mode := range []string{"isolated", "proxy"} {
		c.Mode = mode
		if mode == "proxy" {
			c.Pool = ""
		}
		path := filepath.Join(t.TempDir(), "dnsmasq.conf")
		if err := os.WriteFile(path, []byte(rendered(t, c)), 0600); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command(binary, "--test", "--conf-file="+path).CombinedOutput(); err != nil {
			t.Fatalf("%s %v\n%s", mode, err, out)
		}
	}
}
