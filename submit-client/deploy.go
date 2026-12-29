package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var deployMachinePattern = regexp.MustCompile(`^PC-[0-9A-F]{12}$`)
var deploySeatPattern = regexp.MustCompile(`^([A-Za-z]{1,64})([1-9][0-9]{0,15})$`)
var deployDomain = regexp.MustCompile(`^/d/[A-Za-z0-9_-]{1,128}$`)
var deployHostLabel = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)

// Only the installer and Agent see the handoff. It must never be embedded in
// the shared server configuration, browser URL, roomView or command line.
type deployGrant struct {
	Server     string `json:"server"`
	Tid        string `json:"tid"`
	SiteID     string `json:"siteId"`
	MachineID  string `json:"machineId"`
	Token      string `json:"token"`
	Seat       string `json:"seat,omitempty"`
	ExpiresAt  int64  `json:"expiresAt,omitempty"`
	TrustedLAN bool   `json:"trustedLAN,omitempty"`

	path string
	file os.FileInfo
}

type roomEnrollment struct {
	grant *deployGrant
	// Local guidance only. A suggestion is tied to a confirmed device, and
	// never acts as an authorization or an implicit bind command.
	status, suggestedSeat, device string
}

func deploySeat(value string) string {
	if parts := deploySeatPattern.FindStringSubmatch(value); parts != nil {
		n := parts[2]
		if len(n) == 1 {
			n = "0" + n
		}
		value = parts[1] + "-" + n
	}
	if !roomSeatPattern.MatchString(value) {
		return ""
	}
	_, n, _ := strings.Cut(value, "-")
	if _, err := strconv.ParseUint(n, 10, 53); err != nil {
		return ""
	}
	return strings.ToUpper(value)
}

func deployHostAllowed(base string, trustedLAN bool) bool {
	u, err := url.Parse(base)
	if err != nil || len(base) > 2048 || u.Hostname() == "" || u.User != nil || u.Opaque != "" ||
		u.String() != base || strings.ContainsAny(base, "\\%?#") || strings.HasSuffix(u.Host, ":") ||
		(u.Path != "" && !deployDomain.MatchString(u.Path)) {
		return false
	}
	if port := u.Port(); port != "" {
		if n, err := strconv.ParseUint(port, 10, 16); err != nil || n == 0 {
			return false
		}
	}
	host := strings.ToLower(u.Hostname())
	if ip, err := netip.ParseAddr(host); err == nil {
		if ip.Is4In6() || ip.IsUnspecified() || ip.IsMulticast() || ip.Is6() != strings.HasPrefix(u.Host, "[") {
			return false
		}
		return u.Scheme == "https" || u.Scheme == "http" && (ip.IsLoopback() || trustedLAN && ip.Is4() && ip.IsPrivate())
	}
	if len(host) > 253 || strings.ContainsAny(u.Host, "[]") || strings.Trim(host, ".0123456789") == "" {
		return false
	}
	for _, label := range strings.Split(host, ".") {
		if !deployHostLabel.MatchString(label) {
			return false
		}
	}
	return u.Scheme == "https" || u.Scheme == "http" && trustedLAN &&
		(!strings.Contains(host, ".") || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".lan") ||
			strings.HasSuffix(host, ".internal") || strings.HasSuffix(host, ".home.arpa"))
}

func checkDeployPeer(_ context.Context, _, address string, _ syscall.RawConn) error {
	peer, err := netip.ParseAddrPort(address)
	ip := peer.Addr()
	if err != nil || ip.Zone() != "" || ip.Is4In6() || !(ip.IsLoopback() || ip.Is4() && ip.IsPrivate()) {
		return errors.New("内网比赛地址未指向本地网络")
	}
	return nil
}

// Apply the installer's HTTP opt-in to every socket, including subsequent
// Agent starts and terminal commands after the first-boot file is retired.
func (c *apiClient) configureLAN(cfg config) error {
	base, err := serverURL(cfg.Server)
	if !cfg.TrustedLAN || err != nil || base != c.base || !strings.HasPrefix(base, "http://") {
		return nil
	}
	if !deployHostAllowed(base, true) {
		return errors.New("内网比赛站点配置无效")
	}
	dialer := net.Dialer{Timeout: 20 * time.Second, KeepAlive: 30 * time.Second, ControlContext: checkDeployPeer}
	transport, ok := c.http.Transport.(*http.Transport)
	if !ok {
		return errors.New("未能启用内网地址检查")
	}
	transport.DialContext = dialer.DialContext
	c.trustedLAN = true
	return nil
}

// Bound file reads and refuse links or a file changed between inspection and
// open. The installer writes these small files atomically.
func readRoomFile(path string, file os.FileInfo) ([]byte, error) {
	const limit = 4096
	invalid := errors.New("本机配机文件无效")
	if !file.Mode().IsRegular() || file.Size() <= 0 || file.Size() > limit {
		return nil, invalid
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, invalid
	}
	defer f.Close()
	current, err := f.Stat()
	if err != nil || !os.SameFile(file, current) || current.Mode() != file.Mode() {
		return nil, invalid
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || len(data) > limit || int64(len(data)) != file.Size() {
		return nil, invalid
	}
	return data, nil
}

func readRoomConfig(path string, file os.FileInfo, dst any) error {
	data, err := readRoomFile(path, file)
	if err != nil {
		return err
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(dst) != nil || decoder.Decode(new(any)) != io.EOF {
		return errors.New("本机配机文件无效")
	}
	return nil
}

func loadRoomEnrollment(path string, remote roomRemote) roomEnrollment {
	file, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return roomEnrollment{}
	}
	invalid := roomEnrollment{status: "invalid"}
	if err != nil {
		return invalid
	}
	dir, err := os.Lstat(filepath.Dir(path))
	if err != nil || !dir.IsDir() || runtime.GOOS != "windows" && (dir.Mode().Perm() != 0700 || file.Mode().Perm() != 0600) {
		return invalid
	}
	g := &deployGrant{path: path, file: file}
	if readRoomConfig(path, file, g) != nil {
		return invalid
	}
	server, err := serverURL(g.Server)
	if err != nil || !contestIDPattern.MatchString(g.Tid) || !roomSitePattern.MatchString(g.SiteID) {
		return invalid
	}
	// A different contest may run from the same account. Do not consume or
	// disclose its private file, including on command line or site overrides.
	if server != remote.api.base || g.Tid != remote.tid || g.SiteID != remote.siteID {
		return roomEnrollment{}
	}
	if !deployHostAllowed(server, g.TrustedLAN && remote.api.trustedLAN) || !deployMachinePattern.MatchString(g.MachineID) ||
		!roomSecretPattern.MatchString(g.Token) || g.Token == remote.key || g.ExpiresAt < 0 {
		return invalid
	}
	g.Server, g.Seat = server, deploySeat(g.Seat)
	return roomEnrollment{grant: g}
}

// Retire only the grant we actually read. Never delete a replacement issued
// while registration was in flight.
func (e *roomEnrollment) retire(reason string) {
	g := e.grant
	e.grant, e.status = nil, reason
	file, err := os.Lstat(g.path)
	var current deployGrant
	if err == nil && os.SameFile(file, g.file) && readRoomConfig(g.path, file, &current) == nil &&
		current.Token == g.Token && current.MachineID == g.MachineID {
		_ = os.Remove(g.path)
	}
	g.Token = ""
}

func (c *roomController) refresh(ctx context.Context) (roomReply, error) {
	if c.registered {
		return c.remote.request(ctx, "status", "", "", c.report)
	}
	e := &c.enrollment
	if g := e.grant; g != nil && g.ExpiresAt > 0 && time.Now().UnixMilli() >= g.ExpiresAt {
		e.retire("expired")
	}
	if e.grant == nil {
		return c.remote.request(ctx, "register", "", "", c.report)
	}

	g := e.grant
	reply, err := c.remote.requestWithGrant(ctx, "register", "", "", c.report, g)
	e.status = ""
	if err != nil {
		var remote roomServerError
		if errors.As(err, &remote) && (remote.status == http.StatusForbidden || remote.status == http.StatusConflict) {
			// A rejected grant cannot approve this computer. Register the
			// ordinary identity and wait for staff as on a manual install.
			e.retire("manual")
			return c.remote.request(ctx, "register", "", "", c.report)
		}
		return roomReply{}, err
	}
	if !reply.Enrolled && reply.State == "pending" {
		// Older servers only support manual approval.
		e.retire("manual")
		return reply, nil
	}
	if !reply.Enrolled || reply.MachineID != g.MachineID || reply.ID == "" {
		e.status = "mismatch"
		return roomReply{}, errors.New("设备登记信息不匹配，请联系技术组")
	}
	e.device, e.suggestedSeat = reply.ID, g.Seat
	e.retire("")
	return reply, nil
}

func (e *roomEnrollment) decorate(view *roomView) {
	// Neither local field is accepted from server JSON.
	view.Deployment, view.SuggestedSeat = "", ""
	if view.State == "pending" {
		view.Deployment = e.status
	}
	if e.device != view.ID || (view.State != "unbound" && view.State != "pending") || view.ReplacementOnly {
		e.suggestedSeat = ""
	}
	if view.State == "unbound" && view.CanBind && !view.NeedsKiosk && (view.PairArea == "" || strings.HasPrefix(e.suggestedSeat, view.PairArea+"-")) {
		view.SuggestedSeat = e.suggestedSeat
	}
}
