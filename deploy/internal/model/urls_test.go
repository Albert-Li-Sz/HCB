package model

import (
	"context"
	"strings"
	"testing"
)

func TestDeploymentURLs(t *testing.T) {
	origins := []string{"https://hcb", "https://10.0.0.8:8443", "https://[2001:db8::1]", "https://contest.example.org",
		"http://127.0.0.1:8080", "http://[::1]"}
	trusted := []string{"http://10.0.0.1", "http://172.16.0.2:8090", "http://192.168.2.4",
		"http://hcb", "http://contest.lan", "http://hcb.local", "http://judge.internal", "http://a.home.arpa"}
	for _, raw := range append(origins, trusted...) {
		for _, lan := range []bool{false, true} {
			want := lan || strings.HasPrefix(raw, "https://") || strings.HasPrefix(raw, "http://127.") || raw == "http://[::1]"
			if (ValidateServer(raw, lan) == nil) != want || (ValidateDeployURL(raw, lan) == nil) != want {
				t.Errorf("origin %q, trustedLAN=%v, want accepted=%v", raw, lan, want)
			}
			for _, suffix := range []string{"/d/system", "/d/ABC-123_u"} {
				if (ValidateServer(raw+suffix, lan) == nil) != want || ValidateDeployURL(raw+suffix, lan) == nil {
					t.Errorf("domain %q, trustedLAN=%v", raw+suffix, lan)
				}
			}
		}
	}
	for _, raw := range []string{
		"", " https://hcb", "HTTP://10.0.0.1", "https://", "ftp://hcb", "https:hcb", "http:///hcb",
		"https://hcb/", "https://hcb?", "https://hcb#", "https://hcb/d/system?a", "https://hcb/d/system#a",
		"https://user@hcb", "https://user:key@hcb", "https://hcb:", "https://hcb:0", "https://hcb:65536",
		"https://hcb/d/", "https://hcb/d/.", "https://hcb/d/..", "https://hcb/d/a/", "https://hcb/d/a/b",
		"https://hcb//d/a", "https://hcb/d/%41", "https://hcb/d/a%2fb", "https://hcb/d/a.b", "https://hcb\\d\\system",
		"https://hcb/path", "https://.lan", "https://a..lan", "https://a-.lan", "https://-a.lan", "https://hcb.",
		"https://hcb\nother", "https://[hcb]", "https://[10.0.0.2]", "https://[::ffff:127.0.0.1]", "https://[fe80::1%25eth0]",
		"https://0.0.0.0", "https://[::]", "https://239.5.5.5", "https://001.002.003.004", "https://127.1",
		"https://" + strings.Repeat("x", 64) + ".lan", "https://hcb/d/" + strings.Repeat("x", 129),
		"http://hcb.example.org", "http://host.lan.example", "http://example.com", "http://192.0.2.1",
		"http://169.254.1.1", "http://172.32.0.1", "http://[fc03::3]", "http://[::ffff:10.1.1.1]",
	} {
		if ValidateServer(raw, true) == nil || ValidateDeployURL(raw, true) == nil {
			t.Errorf("accepted %q", raw)
		}
	}
}

// Exercise the pre-connect check directly. No DNS or external sockets needed.
func TestResolvedLANPeer(t *testing.T) {
	for _, addr := range []string{"127.0.0.1:8123", "[::1]:80", "10.1.0.1:80", "192.168.9.3:8080", "172.31.0.1:80"} {
		if err := checkLANPeer(context.Background(), "tcp", addr, nil); err != nil {
			t.Errorf("rejected %s", addr)
		}
	}
	for _, addr := range []string{"", "hcb:80", "192.0.2.1:80", "0.0.0.0:80", "169.254.0.7:80", "[fc00::1]:80", "[::ffff:127.0.0.1]:80"} {
		if err := checkLANPeer(context.Background(), "tcp", addr, nil); err == nil {
			t.Errorf("accepted %s", addr)
		}
	}
}
