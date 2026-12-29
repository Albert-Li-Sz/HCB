package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

type roomWindow interface {
	Done() <-chan struct{}
	Close() error
}

type roomLaunch func(url string, waiting bool) (roomWindow, error)

type roomController struct {
	remote   roomRemote
	proofs   roomProofFiles
	launch   roomLaunch
	handoff  roomHandoff
	browser  string
	out      io.Writer
	portal   *roomPortal
	kiosk    roomKiosk
	lifetime context.Context
	unlocked bool
	retired  bool
	retryAt  time.Time

	// Serialize transitions, including both the periodic poll and local actions.
	transition   sync.Mutex
	registered   bool
	enrollment   roomEnrollment
	network      *roomSeatNetwork
	waiting      roomWindow
	contest      roomWindow
	contestScope roomHandoffScope
	report       roomLaunchReport
	binding      string
	managed      roomHandoffScope
	lastBeat     time.Time
	captureOn    bool
	captureOff   func()

	state     sync.RWMutex
	snapshot  roomView
	logoPath  string
	logoURL   string
	logoBytes []byte
	logoType  string
}

func (c *roomController) view() roomView {
	c.state.RLock()
	defer c.state.RUnlock()
	return c.snapshot
}

func (c *roomController) accept(reply roomReply) roomView {
	c.binding = reply.BindingRevision
	view := reply.roomView
	c.enrollment.decorate(&view)
	view.Network = c.seatNetworkStatus(reply)
	if networkHeld(view) {
		view.CanCorrect = false
	}
	if view.State != "waiting" && !enteredRoom(view) {
		view.Seat, view.TeamName, view.TeamEnglish, view.School, view.Logo = "", "", "", "", ""
	}
	c.state.Lock()
	// The server is fixed for this controller. Resolve and fingerprint a new
	// same-site path once, rather than parsing both URLs every heartbeat.
	if view.Logo != c.logoPath {
		c.logoPath = view.Logo
		c.logoURL = sameSiteRoomLogo(c.remote.api.base, view.Logo)
		c.logoBytes, c.logoType = nil, ""
		c.snapshot.LogoVersion = ""
		if c.logoURL != "" {
			c.snapshot.LogoVersion = roomDigest(c.logoURL)[:16]
		}
	}
	view.Logo, view.LogoVersion = "", c.snapshot.LogoVersion
	if c.logoURL != "" {
		view.Logo = "/logo"
	}
	c.snapshot = view
	c.state.Unlock()
	return view
}

func (c *roomController) offline(err error) {
	previous := c.view()
	deployment := c.enrollment.status
	var remote roomServerError
	if !c.registered && errors.As(err, &remote) {
		switch remote.status {
		case http.StatusLocked:
			deployment = "closed"
		case http.StatusForbidden, http.StatusConflict:
			deployment = "denied"
		}
	}
	c.state.Lock()
	defer c.state.Unlock()
	// Preserve the contest and support short code, while clearing stale identity.
	c.snapshot = roomView{State: previous.State, Title: previous.Title, English: previous.English, SiteID: previous.SiteID, SiteName: previous.SiteName,
		ID: previous.ID, Error: err.Error(), Deployment: deployment}
	c.logoPath, c.logoURL, c.logoType, c.logoBytes = "", "", "", nil
}

func (c *roomController) bind(ctx context.Context, seat, from string) (roomView, error) {
	c.transition.Lock()
	defer c.transition.Unlock()
	view := c.view()
	if c.unlocked || c.retired || view.NeedsKiosk || networkHeld(view) {
		return view, roomServerError{status: http.StatusForbidden}
	}
	action, binding := "bind", ""
	if from != "" {
		if !view.Online || !view.CanCorrect || view.State != "waiting" || from != view.Seat ||
			!roomSecretPattern.MatchString(c.binding) {
			return view, roomServerError{status: http.StatusConflict}
		}
		action, binding = "correct", c.binding
	} else if !view.Online || view.State != "unbound" || !view.CanBind {
		return view, roomServerError{status: http.StatusForbidden}
	}
	reply, err := c.remote.request(ctx, action, seat, binding, roomLaunchReport{})
	if err != nil {
		return view, err
	}
	return c.accept(reply), nil
}

func windowRunning(window roomWindow) bool {
	if window == nil {
		return false
	}
	select {
	case <-window.Done():
		return false
	default:
		return true
	}
}

func enteredRoom(view roomView) bool {
	return view.State == "released" || view.State == "opened"
}

func (c *roomController) enter(ctx context.Context) error {
	c.transition.Lock()
	defer c.transition.Unlock()
	return c.enterLocked(ctx)
}

func (c *roomController) enterLocked(ctx context.Context) error {
	current := c.view()
	if c.retired || !current.Online || !enteredRoom(current) || current.NeedsKiosk || networkHeld(current) {
		return roomServerError{status: http.StatusForbidden}
	}
	if c.unlocked && (current.ID != c.contestScope.Device || current.Seat != c.contestScope.Seat ||
		c.binding != c.contestScope.BindingRevision) {
		return roomServerError{status: http.StatusConflict}
	}
	if windowRunning(c.contest) || c.managed.BindingRevision != "" {
		return nil
	}
	expectedBinding := c.binding
	reply, err := c.remote.request(ctx, "enter", "", "", roomLaunchReport{})
	if err != nil {
		return err
	}
	accepted := c.accept(reply)
	if !enteredRoom(accepted) || networkHeld(accepted) || reply.NeedsKiosk || reply.Seat == "" || reply.Seat != current.Seat ||
		reply.ID == "" || reply.ID != current.ID || reply.BindingRevision != expectedBinding ||
		!roomSecretPattern.MatchString(reply.BindingRevision) {
		return roomServerError{status: http.StatusConflict}
	}
	target, err := c.remote.contestURL(reply)
	if err != nil {
		return err
	}
	c.report = roomLaunchReport{attempt: roomDigest(reply.Ticket), stage: "failed"}
	scope := roomHandoffScope{Site: c.remote.api.base, Contest: c.remote.tid,
		Device: reply.ID, Seat: reply.Seat, BindingRevision: reply.BindingRevision}
	if c.handoff != nil {
		request, err := scope.request(target)
		if err != nil {
			return err
		}
		if err := c.handoff(ctx, request); err != nil {
			return err
		}
		// The school worker opens Hydro in the confirmed contest account. The
		// waiting account does not store the Agent proof or start a contest window.
		c.managed = scope
		c.report.stage = "desktop"
		return nil
	}
	if c.kiosk != nil && !c.unlocked {
		// The waiting browser disconnects as the compositor changes. Tie
		// the transition to the Agent, not to that browser's HTTP request.
		grant, cancel := context.WithTimeout(c.lifetime, 25*time.Second)
		defer cancel()
		if err := c.kiosk.unlock(grant, c.waiting); err != nil {
			return err
		}
		c.unlocked = true
		c.contestScope = scope
		if c.waiting != nil {
			_ = c.waiting.Close()
			c.waiting = nil
		}
		// A hold, replacement, or withdrawal during desktop startup must
		// never install the old team's terminal proof or browser ticket.
		fresh, e := c.remote.request(grant, "status", "", "", roomLaunchReport{})
		if e != nil {
			return e
		}
		c.accept(fresh)
		if fresh.ID != scope.Device || fresh.Seat != scope.Seat || fresh.BindingRevision != scope.BindingRevision ||
			fresh.ManualLogin != reply.ManualLogin || !enteredRoom(fresh.roomView) || fresh.NeedsKiosk {
			return roomServerError{status: http.StatusConflict}
		}
	}
	if reply.ManualLogin {
		c.proofs.clear()
	} else if err := c.proofs.save(reply.Proof); err != nil {
		return err
	}
	window, err := c.launch(target, false)
	if err != nil {
		c.proofs.clearOwn()
		return errors.New("未能打开比赛浏览器，请联系技术组或重试")
	}
	c.contest = window
	c.contestScope = scope
	c.report.stage = "browser"
	if c.unlocked {
		c.report.stage = "desktop"
	}
	// Only Hydro's ticket flow can record an actual browser login.
	return nil
}

func (c *roomController) startWaiting() error {
	target, err := c.portal.browserURL()
	if err != nil {
		return err
	}
	c.waiting, err = c.launch(target, true)
	if err != nil || c.kiosk == nil {
		return err
	}
	// Require a successful one-time handshake from this new browser before
	// reporting a managed session, including after a browser restart.
	select {
	case <-c.portal.initialized():
		if windowRunning(c.waiting) {
			return nil
		}
	case <-c.waiting.Done():
	case <-c.lifetime.Done():
	case <-time.After(20 * time.Second):
	}
	_ = c.waiting.Close()
	c.waiting = nil
	return errors.New("候赛页未能在独立会话内启动，请技术组核对浏览器和显示设置")
}

func (c *roomController) stopCapture() {
	if c.captureOff != nil {
		c.captureOff()
		c.captureOff = nil
	}
	c.captureOn = false
}

func (c *roomController) pingCapture(ctx context.Context) {
	proof := c.proofs.current()
	if proof == "" {
		c.stopCapture()
		return
	}
	if time.Since(c.lastBeat) < 15*time.Second {
		return
	}
	c.lastBeat = time.Now()
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	status, err := c.remote.api.handshakeContext(ctx, proof, "heartbeat", c.remote.tid)
	if err != nil || !status.Active {
		return
	}
	if status.Capture && !c.captureOn {
		c.captureOff, err = c.remote.api.captureWindowContext(ctx, proof, c.remote.tid, c.out, c.browser, false)
		c.captureOn = err == nil
	} else if !status.Capture {
		c.stopCapture()
	}
}

func (c *roomController) poll(ctx context.Context) {
	c.transition.Lock()
	defer c.transition.Unlock()
	if c.retired {
		return
	}
	if c.kiosk != nil && !c.unlocked && !windowRunning(c.waiting) && c.report.stage != "failed" {
		if ctx.Err() != nil {
			return
		}
		if err := c.startWaiting(); err != nil {
			fmt.Fprintln(c.out, err)
			return
		}
	}
	if c.report.stage == "browser" && !windowRunning(c.contest) {
		c.report = roomLaunchReport{}
	}
	reply, err := c.refresh(ctx)
	if err != nil {
		c.offline(err)
	} else {
		c.registered = true
		c.syncSeatNetwork(ctx, reply)
		c.accept(reply)
		// Network loss and ordinary schedule adjustments preserve a live contest
		// browser. A new binding can reuse the exact same seat label.
		changed := func(scope roomHandoffScope) bool {
			return scope.BindingRevision != "" && (reply.ID != scope.Device ||
				reply.Seat != scope.Seat || reply.BindingRevision != scope.BindingRevision)
		}
		if reply.State == "revoked" || reply.State == "unbound" || reply.State == "ended" || changed(c.contestScope) || changed(c.managed) {
			// Once the OS desktop has opened, a different binding requires
			// a fresh supervised login. Never pair another team in this one.
			c.retired = c.unlocked
			c.stopCapture()
			if c.contest != nil {
				_ = c.contest.Close()
				c.contest = nil
			}
			c.contestScope = roomHandoffScope{}
			c.managed = roomHandoffScope{}
			c.report = roomLaunchReport{}
			c.proofs.clear()
		}
	}
	if c.kiosk != nil && c.report.stage == "failed" && !windowRunning(c.waiting) && err == nil &&
		enteredRoom(reply.roomView) && time.Now().After(c.retryAt) {
		c.retryAt = time.Now().Add(6 * time.Second)
		_ = c.enterLocked(ctx)
	}
	if windowRunning(c.contest) || c.managed.BindingRevision != "" || c.unlocked {
		if c.waiting != nil {
			_ = c.waiting.Close()
			c.waiting = nil
		}
		if err == nil && c.handoff == nil {
			c.pingCapture(ctx)
		}
	} else if ctx.Err() == nil && !windowRunning(c.waiting) {
		if err := c.startWaiting(); err != nil {
			fmt.Fprintln(c.out, "未能恢复候赛浏览器，请技术组检查浏览器")
		}
	}
}

func sameSiteRoomLogo(server, address string) string {
	if address == "" || len(address) > 2048 || !strings.HasPrefix(address, "/") || strings.HasPrefix(address, "//") {
		return ""
	}
	base, err := url.Parse(server)
	if err != nil {
		return ""
	}
	path, err := url.Parse(address)
	if err != nil || path.IsAbs() || path.Host != "" || path.Fragment != "" {
		return ""
	}
	return base.ResolveReference(path).String()
}

func (c *roomController) logo(ctx context.Context, version string) ([]byte, string) {
	c.state.RLock()
	snapshot, address := c.snapshot, c.logoURL
	cached, mimeType := c.logoBytes, c.logoType
	c.state.RUnlock()
	if !snapshot.Online || (version != "" && snapshot.LogoVersion != version) || address == "" {
		return nil, ""
	}
	if len(cached) != 0 {
		return cached, mimeType
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, ""
	}
	resp, err := c.remote.api.http.Do(req)
	if err != nil {
		return nil, ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, ""
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, (2<<20)+1))
	if err != nil || len(raw) > 2<<20 {
		return nil, ""
	}
	mimeType = http.DetectContentType(raw)
	switch mimeType {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
	default:
		return nil, ""
	}
	c.state.Lock()
	defer c.state.Unlock()
	if c.logoURL != address || c.snapshot.LogoVersion != snapshot.LogoVersion || !c.snapshot.Online {
		return nil, ""
	}
	c.logoBytes, c.logoType = raw, mimeType
	return raw, mimeType
}

func runRoom(api *apiClient, o options, out io.Writer) error {
	cfg := installedConfig()
	tid := o.tid
	if tid == "" {
		tid = cfg.Tid
	}
	if !contestIDPattern.MatchString(tid) {
		return errors.New("请使用 --tid 指定 24 位比赛编号")
	}
	siteID, err := roomSiteID(o.siteID, tid, cfg)
	if err != nil {
		return err
	}
	handoff, err := configuredRoomHandoff(o.server, o.tid, api.base)
	if err != nil {
		return err
	}
	exe, err := roomBrowserFor(o)
	if err != nil {
		return err
	}
	var kiosk roomKiosk
	var sessionDone <-chan struct{}
	var guard string
	if o.kiosk {
		if err = checkKiosk(api.base, exe, true); err != nil {
			return err
		}
		kiosk, err = platformKiosk()
		if err != nil {
			return err
		}
		defer kiosk.close()
		sessionDone = kiosk.done()
		guard = kiosk.mode()
	} else if handoff != nil {
		guard = "adapter"
	}
	proofFile, err := agentFile(api.base)
	if err != nil {
		return err
	}
	roomKey, owner := proofFile+".room-key", roomOwner(tid, siteID)
	if siteID != "" {
		roomKey += "." + roomDigest(owner)[:24]
	}
	key, err := roomIdentity(roomKey)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer listener.Close()
	host, _ := os.Hostname()
	c := &roomController{
		remote: roomRemote{api: api, tid: tid, siteID: siteID, key: key, host: host, guard: guard},
		kiosk:  kiosk, lifetime: ctx,
		proofs:  roomProofFiles{proof: proofFile, marker: proofFile + ".room-owner", tid: owner},
		browser: exe, out: out,
		snapshot: roomView{State: "pending"},
		launch: func(target string, waiting bool) (roomWindow, error) {
			profile, err := makeRoomBrowserProfile(exe)
			if err != nil {
				return nil, err
			}
			spec := roomBrowserSpec{Executable: exe, ProfileDir: profile, URL: target, App: waiting, Wayland: guard == "ubuntu"}
			var process roomWindow
			if waiting && kiosk != nil {
				process, err = kiosk.start(ctx, spec)
			} else {
				process, err = startRoomBrowser(ctx, spec)
			}
			if err != nil {
				_ = os.RemoveAll(profile)
				return nil, err
			}
			go func() { <-process.Done(); _ = os.RemoveAll(profile) }()
			return process, nil
		},
	}
	c.network, err = platformSeatNetwork(c.remote)
	if err != nil {
		return err
	}
	if configured, e := serverURL(cfg.Server); e == nil && configured == api.base && cfg.Tid == tid && cfg.SiteID == siteID {
		c.enrollment = loadRoomEnrollment(filepath.Join(filepath.Dir(proofFile), "deploy.json"), c.remote)
	}
	if handoff != nil {
		// Changing GUI sessions may close the initiating HTTP connection. Bound
		// the adapter by the Agent lifetime and its deadline, not that connection.
		c.handoff = func(_ context.Context, request roomHandoffRequest) error {
			return handoff(ctx, request)
		}
	}
	c.portal, err = newRoomPortal(listener.Addr().String(), c)
	if err != nil {
		return err
	}
	server := &http.Server{Handler: c.portal, ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 8 * time.Second,
		WriteTimeout: 12 * time.Second, IdleTimeout: 15 * time.Second, MaxHeaderBytes: 8 << 10}
	done := make(chan error, 1)
	go func() { done <- server.Serve(listener) }()
	defer func() {
		_ = server.Close()
		c.transition.Lock()
		defer c.transition.Unlock()
		c.stopCapture()
		c.proofs.clearOwn()
		for _, window := range []roomWindow{c.waiting, c.contest} {
			if window != nil {
				_ = window.Close()
			}
		}
	}()
	c.transition.Lock()
	err = c.startWaiting()
	c.transition.Unlock()
	if err != nil {
		return fmt.Errorf("无法打开候赛浏览器，请核对本机浏览器配置：%w", err)
	}
	fmt.Fprintln(out, "HCB Agent 已启动本机候赛。配机和放行由技术组管理。")
	tick := time.NewTicker(3 * time.Second)
	defer tick.Stop()
	for {
		c.poll(ctx)
		var lost <-chan struct{}
		c.transition.Lock()
		retired := c.retired
		if c.kiosk != nil && c.waiting != nil && !c.unlocked {
			lost = c.waiting.Done()
		}
		c.transition.Unlock()
		if retired {
			fmt.Fprintln(out, "本轮机位授权已结束，如需重新配机，请先保存文件并退出本轮会话。")
			if sessionDone != nil {
				// Keep GDM's session leader alive until the user logs out.
				select {
				case <-ctx.Done():
				case <-sessionDone:
				}
			}
			return nil
		}
		select {
		case <-sessionDone:
			return nil
		case <-lost:
			// Reopen a closed kiosk on the waiting desktop without a new
			// grant. Bound the retry rate if a browser repeatedly crashes.
			select {
			case <-ctx.Done():
				return nil
			case <-time.After(450 * time.Millisecond):
			}
		case <-ctx.Done():
			return nil
		case <-tick.C:
		case err := <-done:
			return err
		}
	}
}
