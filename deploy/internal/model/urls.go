package model

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"syscall"
)

var (
	domainPath = regexp.MustCompile("^/d/[A-Za-z0-9_-]{1,128}$")
	hostLabel  = regexp.MustCompile("^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")
	invalidURL = errors.New("请填写无尾斜杠的 HTTPS 站点。仅允许在明确受信的内网使用 HTTP")
)

// ValidateServer accepts a normalized Hydro origin with optional /d/<domain>.
// It does not contact DNS. Pair it with DialContextFor for credentialed calls.
func ValidateServer(rawURL string, trustedLAN bool) error {
	return validateURL(rawURL, trustedLAN, true)
}

// ValidateDeployURL requires the controller origin, without a path.
func ValidateDeployURL(rawURL string, trustedLAN bool) error {
	return validateURL(rawURL, trustedLAN, false)
}

func validateURL(raw string, trustedLAN, hydro bool) error {
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 2048 || u.Hostname() == "" || u.User != nil || u.Opaque != "" ||
		u.RawQuery != "" || u.ForceQuery || u.RawPath != "" || u.Fragment != "" || u.String() != raw ||
		strings.ContainsAny(raw, "\\%?#") || strings.HasSuffix(u.Host, ":") ||
		(u.Path != "" && (!hydro || !domainPath.MatchString(u.Path))) {
		return invalidURL
	}
	if port := u.Port(); port != "" {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil || n == 0 {
			return invalidURL
		}
	}
	host := strings.ToLower(u.Hostname())
	if ip, err := netip.ParseAddr(host); err == nil {
		if ip.Is4In6() || ip.IsUnspecified() || ip.IsMulticast() ||
			ip.Is6() != strings.HasPrefix(u.Host, "[") {
			return invalidURL
		}
		if u.Scheme == "https" || (u.Scheme == "http" && (ip.IsLoopback() || trustedLAN && ip.Is4() && ip.IsPrivate())) {
			return nil
		}
		return invalidURL
	}
	if len(host) > 253 || strings.ContainsAny(u.Host, "[]") || strings.Trim(host, ".0123456789") == "" {
		return invalidURL
	}
	for _, label := range strings.Split(host, ".") {
		if !hostLabel.MatchString(label) {
			return invalidURL
		}
	}
	if u.Scheme == "https" {
		return nil
	}
	if u.Scheme == "http" && trustedLAN && (!strings.Contains(host, ".") || strings.HasSuffix(host, ".local") ||
		strings.HasSuffix(host, ".lan") || strings.HasSuffix(host, ".internal") || strings.HasSuffix(host, ".home.arpa")) {
		return nil
	}
	return invalidURL
}

// DialContextFor restricts plain HTTP connections to a loopback or private
// IPv4 peer. Check the actual socket destination after DNS resolution, before
// connect, so an internal name cannot redirect a secret to a public address.
// The URL must first pass ValidateServer or ValidateDeployURL. Use a fresh
// direct dialer, disable proxies and reject redirects on credentialed calls.
func DialContextFor(base string, d net.Dialer) func(context.Context, string, string) (net.Conn, error) {
	if strings.HasPrefix(base, "http://") {
		d.ControlContext = checkLANPeer
	}
	return d.DialContext
}

func checkLANPeer(_ context.Context, _, addr string, _ syscall.RawConn) error {
	peer, err := netip.ParseAddrPort(addr)
	ip := peer.Addr()
	if err != nil || ip.Zone() != "" || ip.Is4In6() || !(ip.IsLoopback() || ip.Is4() && ip.IsPrivate()) {
		return invalidURL
	}
	return nil
}
