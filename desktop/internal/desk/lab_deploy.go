package desk

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// The Deploy controller is a separate principal. Its short-lived Desktop
// bearer stays on the native side, under one Hydro user, contest and site.
// Only the three scoped routes below are reachable through this bridge.
type labDeployment struct {
	origin, token, session string
	operator               int
	siteRevision           int64
	client, hydro          *http.Client
}

func requestsDeployTickets(body json.RawMessage) bool {
	// JSON property names are case sensitive in Hydro. A struct decoder
	// could let a second, differently cased key hide the real action.
	var fields map[string]json.RawMessage
	var action string
	return json.Unmarshal(body, &fields) == nil && json.Unmarshal(fields["action"], &action) == nil && action == "deploy-issue"
}

func containsDeployTickets(body []byte) bool {
	// Keep ordinary, frequently refreshed lab snapshots on the fast path.
	if !bytes.Contains(body, []byte(`"tokens"`)) && !bytes.Contains(body, []byte(`\u`)) {
		return false
	}
	var fields map[string]json.RawMessage
	return json.Unmarshal(body, &fields) == nil && len(fields["batchId"]) > 0 && len(fields["tokens"]) > 0
}

func (s *labScope) disconnectDeploy() {
	if s.deploy != nil {
		s.deploy.client.CloseIdleConnections()
		s.deploy.hydro.CloseIdleConnections()
		s.deploy.token = ""
		s.deploy = nil
	}
}

var (
	deployMachineID = regexp.MustCompile(`^PC-[0-9A-F]{12}$`)
	deployToken     = regexp.MustCompile(`^[a-f0-9]{64}$`)
	deployArea      = regexp.MustCompile(`^[A-Z0-9]{1,64}$`)
	deployLabel     = regexp.MustCompile(`^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$`)
	deployDomain    = regexp.MustCompile(`^/d/[a-zA-Z0-9_-]{1,128}$`)
	deployMAC       = strings.NewReplacer(":", "", "-", "")
)

// Align with deploy/internal/model/urls.go. Desktop is distributed as a
// standalone Go module. The UI may trim a pasted trailing slash first.
func deployOrigin(raw string, allowLAN bool) string {
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 300 || u.User != nil || u.Hostname() == "" || u.Path != "" ||
		u.Opaque != "" || u.String() != raw || strings.ContainsAny(raw, "\\%?#") || strings.HasSuffix(u.Host, ":") {
		return ""
	}
	if port := u.Port(); port != "" {
		if n, err := strconv.ParseUint(port, 10, 16); err != nil || n == 0 {
			return ""
		}
	}
	host := strings.ToLower(u.Hostname())
	if ip, err := netip.ParseAddr(host); err == nil {
		if ip.Is4In6() || ip.IsMulticast() || ip.IsUnspecified() || ip.Is6() != strings.HasPrefix(u.Host, "[") {
			return ""
		}
		if u.Scheme == "https" || u.Scheme == "http" && (ip.IsLoopback() || allowLAN && ip.Is4() && ip.IsPrivate()) {
			return raw
		}
		return ""
	}
	if len(host) > 253 || strings.ContainsAny(u.Host, "[]") || strings.Trim(host, ".0123456789") == "" {
		return ""
	}
	for label := range strings.SplitSeq(host, ".") {
		if !deployLabel.MatchString(label) {
			return ""
		}
	}
	if u.Scheme == "https" || u.Scheme == "http" && allowLAN && (!strings.Contains(host, ".") ||
		strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".lan") ||
		strings.HasSuffix(host, ".internal") || strings.HasSuffix(host, ".home.arpa")) {
		return raw
	}
	return ""
}

// Check the actual peer after DNS resolution and before the socket connects.
// Neither the scoped bearer nor Hydro's grant can go through ambient proxies.
func deployLANPeer(_ context.Context, _, address string, _ syscall.RawConn) error {
	peer, err := netip.ParseAddrPort(address)
	ip := peer.Addr()
	if err != nil || ip.Is4In6() || ip.Zone() != "" || !(ip.IsLoopback() || ip.Is4() && ip.IsPrivate()) {
		return errors.New("装机网络只能使用回环地址或私网 IPv4")
	}
	return nil
}

func deployHTTP(base string) *http.Client {
	dialer := net.Dialer{}
	if strings.HasPrefix(base, "http://") {
		dialer.ControlContext = deployLANPeer
	}
	return &http.Client{
		Transport:     &http.Transport{DialContext: dialer.DialContext, IdleConnTimeout: 30 * time.Second, MaxIdleConnsPerHost: 1},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

type deployScope struct {
	Server string `json:"server"`
	TID    string `json:"tid"`
	SiteID string `json:"siteId"`
}

// Decode an allowlist. Unknown controller fields (notably boot credentials,
// file paths, download URLs and raw grants) must never reach the UI.
type deployHTTPPlan struct {
	BytesPerSecond    int64 `json:"bytesPerSecond"`
	RemainingBytes    int64 `json:"remainingBytes"`
	Seconds           int64 `json:"seconds"`
	Machines          int   `json:"machines"`
	SuggestedMachines int   `json:"suggestedMachines"`
	ExpiresAt         int64 `json:"expiresAt"`
	AtRisk            bool  `json:"atRisk"`
	Fallback          bool  `json:"fallback"`
}

type deployBatch struct {
	deployScope
	ID                 string          `json:"id"`
	Name               string          `json:"name"`
	Area               string          `json:"area"`
	ImageID            string          `json:"imageId"`
	State              string          `json:"state"`
	Stream             string          `json:"stream,omitempty"`
	ExpiresAt          int64           `json:"expiresAt"`
	HTTPBytesPerSecond int64           `json:"httpBytesPerSecond,omitempty"`
	HTTPPlan           *deployHTTPPlan `json:"httpPlan,omitempty"`
	Pool               struct {
		Mode string `json:"mode"`
	} `json:"pool"`
}
type deployMachine struct {
	MachineID         string `json:"machineId"`
	MAC               string `json:"mac"`
	Order             int64  `json:"order"`
	SeenAt            int64  `json:"seenAt"`
	Source            string `json:"source,omitempty"`
	RequestedIP       string `json:"requestedIP,omitempty"`
	RequestedSeat     string `json:"requestedSeat,omitempty"`
	State             string `json:"state"`
	BatchID           string `json:"batchId"`
	Hostname          string `json:"hostname"`
	Seat              string `json:"seat"`
	CPU               string `json:"cpu"`
	RAM               int64  `json:"ram"`
	AvailableRAM      *int64 `json:"availableRam,omitempty"`
	RequiredRAM       int64  `json:"requiredRam,omitempty"`
	RAMShortfall      int64  `json:"ramShortfall,omitempty"`
	Firmware          string `json:"firmware"`
	Serial            string `json:"serial,omitempty"`
	NIC               string `json:"nic,omitempty"`
	Enrollment        string `json:"enrollment"`
	EnrollBatchID     string `json:"enrollBatchId"`
	EnrollmentExpires int64  `json:"enrollmentExpires"`
	Revision          int64  `json:"revision"`
	Network           struct {
		Mode    string `json:"mode"`
		Address string `json:"address"`
	} `json:"network"`
	Disk struct {
		Name   string `json:"name"`
		Model  string `json:"model"`
		Serial string `json:"serial"`
		Size   int64  `json:"size"`
	} `json:"disk"`
	Report struct {
		BatchID string `json:"batchId,omitempty"`
		Phase   string `json:"phase"`
		IP      string `json:"ip"`
		Bytes   int64  `json:"bytes"`
		Total   int64  `json:"total"`
		Message string `json:"message"`
		Checks  []struct {
			Name   string `json:"name"`
			OK     bool   `json:"ok"`
			Detail string `json:"detail"`
		} `json:"checks,omitempty"`
	} `json:"report"`
}

type deploySummary struct {
	HTTPBytesPerSecond int64           `json:"httpBytesPerSecond,omitempty"`
	Batches            []deployBatch   `json:"batches"`
	Machines           []deployMachine `json:"machines"`
}

func (d *labDeployment) request(ctx context.Context, path string, body, out any) response {
	ctx, cancel := context.WithTimeout(ctx, 3500*time.Millisecond)
	defer cancel()
	method := http.MethodGet
	var payload []byte
	if body != nil {
		method = http.MethodPost
		payload, _ = json.Marshal(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, d.origin+path, bytes.NewReader(payload))
	if err != nil {
		return fail("请核对 Deploy 地址", 400)
	}
	req.Header.Set("Authorization", "Bearer "+d.token)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	r, err := d.client.Do(req)
	if err != nil {
		return fail("Deploy 连接失败，请检查网络和证书", 502)
	}
	defer r.Body.Close()
	// A Deploy failure must neither disconnect Hydro (status 401 in the
	// Desktop RPC), nor disclose arbitrary controller errors or tickets.
	if r.StatusCode == 401 || r.StatusCode == 403 {
		return fail("Deploy 授权已失效，或授权范围与比赛、考点不符", 403)
	}
	if r.StatusCode == 409 {
		return fail("Deploy 批次或设备状态已变化，请刷新后重试", 409)
	}
	if out == nil && r.StatusCode == http.StatusNoContent {
		return response{}
	}
	if out == nil || r.StatusCode != http.StatusOK {
		return fail("Deploy 请求失败，请检查服务地址和版本", 502)
	}
	const max = 12 << 20
	raw, err := io.ReadAll(io.LimitReader(r.Body, max+1))
	if err != nil || len(raw) > max || bytes.Contains(raw, []byte(d.token)) || json.Unmarshal(raw, out) != nil {
		return fail("无法读取 Deploy 结果，请核对服务版本和设备数量", 502)
	}
	return response{}
}

func (d *labDeployment) list(ctx context.Context, scope deployScope) (deploySummary, response) {
	var result deploySummary
	query := url.Values{"server": {scope.Server}, "tid": {scope.TID}, "siteId": {scope.SiteID}}
	if err := d.request(ctx, "/v1/desk/machines?"+query.Encode(), nil, &result); err.Error != "" {
		return deploySummary{}, err
	}
	invalid := fail("Deploy 返回了其他场次、考点或无法核实的设备，请核对授权", 403)
	if result.Batches == nil || result.Machines == nil {
		return deploySummary{}, invalid
	}
	batches := make(map[string]bool, len(result.Batches))
	for _, b := range result.Batches {
		if b.deployScope != scope || !stationID.MatchString(b.ID) || batches[b.ID] || !deployArea.MatchString(b.Area) {
			return deploySummary{}, invalid
		}
		batches[b.ID] = true
	}
	machines := make(map[string]bool, len(result.Machines))
	for _, m := range result.Machines {
		physical := "PC-" + strings.ToUpper(deployMAC.Replace(m.MAC))
		if !batches[m.BatchID] || machines[m.MachineID] || physical != m.MachineID || !deployMachineID.MatchString(m.MachineID) ||
			m.Revision < 1 || (m.Report.BatchID != "" && m.Report.BatchID != m.BatchID) ||
			(m.EnrollBatchID != "" && !stationID.MatchString(m.EnrollBatchID)) {
			return deploySummary{}, invalid
		}
		machines[m.MachineID] = true
	}
	return result, response{}
}

type deployConnect struct {
	Origin       string
	Token        string
	AllowLAN     bool
	Operator     int
	SiteRevision int64
}

type deploySelection struct {
	Session       string
	Revision      int64
	Minutes       int
	DeployBatchID string
	PairArea      string
	Targets       []struct {
		MachineID string
		Revision  int64
	}
}

type deployRevocation struct {
	Session  string
	Revision int64
	BatchID  string
}

func (c *client) runLabDeploy(ctx context.Context, s *labScope, action string, body json.RawMessage) response {
	scope := deployScope{Server: c.base, TID: s.contest, SiteID: s.siteID}
	d := s.deploy
	var request struct{ Session string }
	var selection deploySelection
	var revoke deployRevocation
	bad := fail("无效的 Deploy 操作", 400)
	switch action {
	case "labDeployConnect":
		var params deployConnect
		if s.siteID == "" {
			return fail("请先选择明确的线下考点", 400)
		}
		if !decodeLab(body, &params) || !deployToken.MatchString(params.Token) || params.Token == c.secret || params.Operator < 1 {
			return fail("请粘贴本考点的 Deploy 桌面授权码", 400)
		}
		origin := deployOrigin(params.Origin, params.AllowLAN)
		hydro, err := url.Parse(scope.Server)
		if origin == "" || err != nil || !deployDomain.MatchString(hydro.Path) ||
			deployOrigin(hydro.Scheme+"://"+hydro.Host, params.AllowLAN)+hydro.Path != scope.Server {
			return fail("请核对站点、域 ID 和协议。隔离内网允许明确启用私网 HTTP", 400)
		}
		s.disconnectDeploy()
		d = &labDeployment{
			origin: origin, token: params.Token, operator: params.Operator, siteRevision: params.SiteRevision,
			session: rand.Text(), client: deployHTTP(origin), hydro: deployHTTP(scope.Server),
		}
		s.deploy = d
		request.Session = d.session
	case "labDeployEnroll":
		if !decodeLab(body, &selection) {
			return bad
		}
		if selection.Revision < 0 || selection.Minutes < 1 || selection.Minutes > 180 || len(selection.Targets) == 0 ||
			len(selection.Targets) > 1000 || !stationID.MatchString(selection.DeployBatchID) || !deployArea.MatchString(selection.PairArea) {
			return fail("请选择同一批次的 1–1000 台设备，并填写 1–180 分钟的有效期", 400)
		}
		request.Session = selection.Session
	case "labDeployRevoke":
		if !decodeLab(body, &revoke) || !stationID.MatchString(revoke.BatchID) || revoke.Revision < 0 {
			return bad
		}
		request.Session = revoke.Session
	default:
		if !decodeLab(body, &request) {
			return bad
		}
	}
	if d == nil || d.session != request.Session {
		return fail("Deploy 连接已切换，请在本考点重新连接", 409)
	}
	if action == "labDeployDisconnect" {
		s.disconnectDeploy()
		return data(true)
	}
	a, err := loadLabAuthorization(ctx, d.hydro, c.base, c.secret, s.contest, s.siteID)
	if err.Error != "" || !a.Permissions.allows("pair") || a.Operator != d.operator || a.SiteRevision != d.siteRevision || len(a.AgentAreas) == 0 {
		s.disconnectDeploy()
		if err.Error != "" {
			return err
		}
		return fail("考点、分区或操作人员已变化，请重新连接 Deploy", 403)
	}
	if action == "labDeployRevoke" {
		if err := c.revokeDeploy(ctx, s, revoke.BatchID, revoke.Revision); err.Error != "" {
			return err
		}
		return data(map[string]bool{"cleared": d.clearBatch(ctx, scope, revoke.BatchID)})
	}
	if action == "labDeployEnroll" && !slices.Contains(a.AgentAreas, selection.PairArea) {
		return fail("请选择本考点使用 Agent 的分区", 403)
	}
	summary, failure := d.list(ctx, scope)
	if failure.Error != "" {
		if action == "labDeployConnect" || failure.Code == 403 {
			s.disconnectDeploy()
		}
		return failure
	}
	if action == "labDeployEnroll" {
		return c.enrollDeploy(ctx, s, scope, summary, selection)
	}
	return labData(struct {
		deploySummary
		Session string `json:"session"`
		Origin  string `json:"origin"`
	}{summary, d.session, d.origin})
}

func (c *client) changeDeploy(ctx context.Context, s *labScope, revision int64, cmd map[string]any) response {
	cmd["revision"] = revision
	cmd["siteId"] = s.siteID
	cmd["siteRevision"] = s.deploy.siteRevision
	body, _ := json.Marshal(cmd)
	ctx, cancel := context.WithTimeout(ctx, 3500*time.Millisecond)
	defer cancel()
	hydro := client{base: c.base, secret: c.secret, http: s.deploy.hydro}
	result := hydro.run(ctx, "api", input{Path: "/contest/" + s.contest + "/workstations/lab", Body: body,
		deployIssue: cmd["action"] == "deploy-issue"})
	if result.Error != "" {
		// Hydro may include a validation error with part of a credential.
		return fail("Hydro 配机操作未确认，请刷新并核对配机窗口、分区与现有授权", result.Code)
	}
	return result
}

func (c *client) revokeDeploy(ctx context.Context, s *labScope, batchID string, revision int64) response {
	r := c.changeDeploy(ctx, s, revision, map[string]any{"action": "deploy-revoke", "batchId": batchID})
	if r.Error != "" {
		return r
	}
	var updated struct{ Revision int64 }
	if json.Unmarshal(r.Data, &updated) != nil || updated.Revision <= revision {
		return fail("Hydro 未确认撤销，请刷新并核对授权批次", 502)
	}
	return response{}
}

func (d *labDeployment) clearBatch(ctx context.Context, scope deployScope, batchID string) bool {
	payload := struct {
		deployScope
		BatchID string `json:"batchId"`
	}{scope, batchID}
	return d.request(ctx, "/v1/desk/revoke", payload, nil).Error == ""
}

type deployInvitation struct {
	MachineID string `json:"machineId"`
	Token     string `json:"token"`
}

func (c *client) enrollDeploy(ctx context.Context, s *labScope, scope deployScope, summary deploySummary, q deploySelection) response {
	// Re-read on confirmation and pin each reviewed revision again at commit.
	if !slices.ContainsFunc(summary.Batches, func(b deployBatch) bool {
		return b.ID == q.DeployBatchID && b.Area == q.PairArea && b.State == "draft"
	}) {
		return fail("装机批次已启动或分区已变化，请重新选择", 409)
	}
	now := time.Now().UnixMilli()
	staged := make(map[string]int64, len(q.Targets))
	for _, m := range summary.Machines {
		if m.BatchID == q.DeployBatchID && m.State == "staged" && (m.EnrollBatchID == "" || m.EnrollmentExpires <= now) {
			staged[m.MachineID] = m.Revision
		}
	}
	ids := make([]string, 0, len(q.Targets))
	revisions := make(map[string]int64, len(q.Targets))
	for _, t := range q.Targets {
		if t.Revision < 1 || staged[t.MachineID] != t.Revision || revisions[t.MachineID] != 0 {
			return fail("设备已变化、重复或已有授权，请刷新装机清单", 409)
		}
		ids = append(ids, t.MachineID)
		revisions[t.MachineID] = t.Revision
	}
	result := c.changeDeploy(ctx, s, q.Revision, map[string]any{
		"action": "deploy-issue", "pairArea": q.PairArea, "machineIds": ids, "minutes": q.Minutes,
	})
	if result.Error != "" {
		return result
	}
	var issued struct {
		Revision  int64
		BatchID   string
		ExpiresAt int64
		Tokens    []deployInvitation
	}
	if json.Unmarshal(result.Data, &issued) != nil || issued.Revision <= q.Revision || !stationID.MatchString(issued.BatchID) {
		return fail("Hydro 返回的授权批次无效，未转交。请核对并撤销未使用的授权", 502)
	}
	// Neither service offers a distributed transaction. If acknowledgement
	// is missing, revoke unused invitations at their issuer before clearing
	// the controller. Never retry issuance implicitly.
	rollback := func() response {
		if err := c.revokeDeploy(ctx, s, issued.BatchID, issued.Revision); err.Error != "" {
			return fail("转交与撤销未确认，请立即核对 Hydro 批次 "+issued.BatchID+"，撤销剩余授权", 502)
		}
		if !s.deploy.clearBatch(ctx, scope, issued.BatchID) {
			return fail("转交未确认，已撤销剩余授权。请在 Deploy 移出并重新加入这些设备", 502)
		}
		return fail("转交未确认，已撤销剩余授权。请刷新并核对两端设备", 502)
	}
	if len(issued.Tokens) != len(ids) || issued.ExpiresAt <= time.Now().UnixMilli() {
		return rollback()
	}
	pending := make(map[string]bool, len(ids))
	seen := make(map[string]bool, len(ids))
	for _, t := range issued.Tokens {
		if revisions[t.MachineID] == 0 || pending[t.MachineID] || seen[t.Token] || !deployToken.MatchString(t.Token) ||
			t.Token == c.secret || t.Token == s.deploy.token {
			return rollback()
		}
		pending[t.MachineID] = true
		seen[t.Token] = true
	}
	payload := struct {
		deployScope
		DeployBatchID string             `json:"deployBatchId"`
		Revisions     map[string]int64   `json:"revisions"`
		BatchID       string             `json:"batchId"`
		ExpiresAt     int64              `json:"expiresAt"`
		PairArea      string             `json:"pairArea"`
		Tokens        []deployInvitation `json:"tokens"`
	}{scope, q.DeployBatchID, revisions, issued.BatchID, issued.ExpiresAt, q.PairArea, issued.Tokens}
	var reply struct{ Accepted []string }
	if err := s.deploy.request(ctx, "/v1/desk/enroll", payload, &reply); err.Error != "" || len(reply.Accepted) != len(ids) {
		return rollback()
	}
	for _, id := range reply.Accepted {
		if !pending[id] {
			return rollback()
		}
		delete(pending, id)
	}
	return data(map[string]any{"batchId": issued.BatchID, "accepted": len(ids), "expiresAt": issued.ExpiresAt})
}
