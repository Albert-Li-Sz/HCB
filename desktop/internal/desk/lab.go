package desk

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/Albert-Li-Sz/HCB/desktop/internal/labremote"
)

var labSiteID = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)

const (
	labRefresh        = 5 * time.Second
	labAuthTimeout    = 4 * time.Second
	labReadLease      = 10 * time.Second
	labResultLifetime = 15 * time.Minute
	labRememberTasks  = 24
	labMaxTargets     = 512
	labMaxConcurrency = 16
)

type labBridge struct {
	ctx       context.Context
	profile   string
	scope     *labScope
	jobSlots  chan struct{}
	termSlots chan struct{}
	workers   sync.WaitGroup
}

type labPermissions struct {
	Manage     bool
	Pair       bool
	Terminal   bool
	Command    bool
	Distribute bool
	Collect    bool
}

func (p labPermissions) allows(permission string) bool {
	switch permission {
	case "manage":
		return p.Manage
	case "pair":
		return p.Pair
	case "terminal":
		return p.Terminal
	case "command":
		return p.Command
	case "distribute":
		return p.Distribute
	case "collect":
		return p.Collect
	}
	return false
}

type labAuthorization struct {
	SiteID           string
	SiteName         string
	SiteRevision     int64
	AgentAreas       []string
	Permissions      labPermissions
	Assets           []labremote.Asset
	Operator         int
	PublishedVersion int
}

func (a labAuthorization) approve(permission string, requested []string) ([]labremote.Asset, bool) {
	if !a.Permissions.allows(permission) {
		return nil, false
	}
	byID := make(map[string]labremote.Asset, len(a.Assets))
	duplicates := make(map[string]bool)
	for _, asset := range a.Assets {
		if _, exists := byID[asset.ID]; exists {
			duplicates[asset.ID] = true
		}
		byID[asset.ID] = asset
	}
	selected := make([]labremote.Asset, 0, len(requested))
	seen := make(map[string]bool)
	for _, id := range requested {
		asset, exists := byID[id]
		if id == "" || !exists || duplicates[id] || seen[id] {
			return nil, false
		}
		seen[id] = true
		selected = append(selected, asset)
	}
	return selected, true
}

func labTrustedTransport(base string) bool {
	u, err := url.Parse(base)
	if err != nil {
		return false
	}
	// Literal loopback only. A hostname's DNS record can change between checks.
	return u.Scheme == "https" || (u.Scheme == "http" && net.ParseIP(u.Hostname()).IsLoopback())
}

// Uses the pairing's exact origin, Hydro domain and proof without browser cookies.
func loadLabAuthorization(ctx context.Context, hc *http.Client, base, secret, contest, siteID string) (labAuthorization, response) {
	ctx, cancel := context.WithTimeout(ctx, labAuthTimeout)
	defer cancel()
	target := base + "/contest/" + contest + "/workstations/lab?view=authorization"
	if siteID != "" {
		target += "&siteId=" + url.QueryEscape(siteID)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return labAuthorization{}, fail("无法核对机房授权", 400)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-HCB-Desktop", secret)
	req.Header.Set("X-Requested-With", "XMLHttpRequest")
	req.Header.Set("Referer", base+"/hcb-desktop")
	r, err := hc.Do(req)
	if err != nil {
		return labAuthorization{}, fail("无法核对机房授权，请检查站点连接", 0)
	}
	defer r.Body.Close()
	if r.StatusCode != http.StatusOK {
		return labAuthorization{}, fail("无法核对本场机房权限", r.StatusCode)
	}
	const max = 12 << 20
	raw, err := io.ReadAll(io.LimitReader(r.Body, max+1))
	var a labAuthorization
	if err != nil || len(raw) > max || json.Unmarshal(raw, &a) != nil {
		return labAuthorization{}, fail("无法读取本场机房授权", 0)
	}
	// Fail closed if an older server ignores the site selection or another
	// workstation changes the venue while this device still has a task open.
	if a.SiteID != siteID {
		return labAuthorization{}, fail("机房所属考点已变化，请刷新后重新选择", 409)
	}
	return a, response{}
}

type labScope struct {
	ctx         context.Context
	cancel      context.CancelFunc
	contest     string
	siteID      string
	profile     string
	trusted     bool
	fetch       func(context.Context) (labAuthorization, response)
	mu          sync.Mutex
	tasks       map[string]*labTask
	pickTickets map[string]labPick
	paths       map[string]labPick
	rosterFile  labRosterFile
	taskOrder   []string
	deploy      *labDeployment
}

func (b *labBridge) clear() {
	if b.scope != nil {
		b.scope.disconnectDeploy()
		b.scope.cancel()
		b.scope = nil
	}
}

func (b *labBridge) shutdown() {
	b.clear()
	done := make(chan struct{})
	go func() {
		b.workers.Wait()
		close(done)
	}()
	timer := time.NewTimer(400 * time.Millisecond)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
	}
}

func (c *client) labScope(ctx context.Context, contest, siteID string) response {
	if contest == "" {
		c.lab.clear()
		return data(map[string]bool{"ok": true})
	}
	if !stationID.MatchString(contest) || (siteID != "" && !labSiteID.MatchString(siteID)) {
		return fail("无效的比赛或考点编号", 400)
	}
	if c.secret == "" {
		return fail("请重新授权桌面端", 401)
	}
	if s := c.lab.scope; s != nil && s.contest == contest && s.siteID == siteID {
		return data(map[string]bool{"ok": true})
	}
	c.lab.clear()
	base, secret, hc := c.base, c.secret, c.http
	fetch := func(ctx context.Context) (labAuthorization, response) {
		return loadLabAuthorization(ctx, hc, base, secret, contest, siteID)
	}
	if _, err := fetch(ctx); err.Error != "" {
		return err
	}
	parent := c.lab.ctx
	if parent == nil {
		parent = context.Background()
	}
	scopeCtx, cancel := context.WithCancel(parent)
	if c.lab.jobSlots == nil {
		c.lab.jobSlots = make(chan struct{}, 2)
		c.lab.termSlots = make(chan struct{}, 4)
	}
	s := &labScope{
		ctx: scopeCtx, cancel: cancel, contest: contest, siteID: siteID, profile: c.lab.profile,
		fetch: fetch, trusted: labTrustedTransport(base),
		tasks: make(map[string]*labTask), pickTickets: make(map[string]labPick), paths: make(map[string]labPick),
	}
	c.lab.scope = s
	go s.monitor()
	return data(map[string]bool{"ok": true})
}

func decodeLab(body json.RawMessage, v any) bool {
	if len(body) == 0 {
		body = json.RawMessage("{}")
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	return dec.Decode(v) == nil
}

func labData(value any) response {
	encoded, err := json.Marshal(value)
	if err != nil || len(encoded) > 15<<20 {
		return fail("本机结果过大，缩小操作范围后重试", 413)
	}
	return response{Data: encoded}
}

func (c *client) runLab(ctx context.Context, action string, in input) response {
	if action == "labScope" {
		return c.labScope(ctx, in.Path, in.SiteID)
	}
	s := c.lab.scope
	if c.secret == "" {
		return fail("请重新授权桌面端", 401)
	}
	if s == nil || s.contest != in.Path || s.siteID != in.SiteID || s.ctx.Err() != nil {
		return fail("机房操作已失效，请切回本场后重试", 409)
	}
	if strings.HasPrefix(action, "labRemote") && !s.trusted {
		return fail("远程机房操作需要 HTTPS 或回环地址，以便安全核对设备名单", 403)
	}
	switch action {
	case "labDeployConnect", "labDeployList", "labDeployEnroll", "labDeployRevoke", "labDeployDisconnect":
		return c.runLabDeploy(ctx, s, action, in.Body)
	case "labPickTicket":
		return s.newPickTicket(ctx, in.Body)
	case "labImport", "labRemap", "labExportCsv", "labExportLabels", "labTemplate", "labBadge", "labRemotePick":
		return s.labFile(ctx, action, in)
	case "labRemoteConnect", "labRemoteCommand", "labRemoteTransfer":
		return c.startLabBatch(ctx, s, action, in.Body)
	case "labRemoteTerminalOpen":
		return c.startLabTerminal(ctx, s, in.Body)
	case "labRemotePoll", "labRemoteCancel", "labRemoteTerminalRead", "labRemoteTerminalWrite", "labRemoteTerminalResize", "labRemoteTerminalClose":
		return s.labTaskAction(action, in.Body)
	default:
		return fail("不支持此机房操作", 400)
	}
}

func (s *labScope) require(ctx context.Context, permission string, targets []string) (labAuthorization, []labremote.Asset, response) {
	a, failure := s.fetch(ctx)
	if failure.Error != "" {
		return a, nil, failure
	}
	assets, ok := a.approve(permission, targets)
	if !ok {
		return a, nil, fail("本场权限或已批准设备名单已变化，请刷新机房", 403)
	}
	return a, assets, response{}
}

func (s *labScope) monitor() {
	tick := time.NewTicker(labRefresh)
	defer tick.Stop()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-tick.C:
			s.refreshTasks()
		}
	}
}

func (s *labScope) refreshTasks() {
	s.mu.Lock()
	pending := make([]*labTask, 0, len(s.tasks))
	retained := s.taskOrder[:0]
	now := time.Now()
	for _, id := range s.taskOrder {
		task := s.tasks[id]
		if !task.finishedAt.IsZero() && now.Sub(task.finishedAt) >= labResultLifetime {
			delete(s.tasks, id)
			continue
		}
		retained = append(retained, id)
		if !task.revoked {
			pending = append(pending, task)
		}
	}
	s.taskOrder = retained
	s.mu.Unlock()
	if len(pending) == 0 {
		return
	}
	a, failure := s.fetch(s.ctx)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, task := range pending {
		targets, ok := a.approve(task.permission, task.targets)
		if failure.Error != "" || !ok || a.Operator != task.actor || !sameLabAssets(targets, task.assets) {
			task.revoke()
		} else {
			task.authorizedUntil = time.Now().Add(labReadLease)
		}
	}
}

func sameLabAssets(a, b []labremote.Asset) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
