package station

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Albert-Li-Sz/HCB/print-client/engine"
)

type Drivers interface {
	List() ([]engine.SysPrinter, error)
	Submit(string, engine.Job) error
}
type Native struct{}

func (Native) List() ([]engine.SysPrinter, error)       { return engine.List() }
func (Native) Submit(name string, job engine.Job) error { return engine.Submit(name, job) }

type Device struct {
	Name      string `json:"name"`
	Status    string `json:"status"`
	Enabled   bool   `json:"enabled"`
	Receipt   bool   `json:"receipt"`
	Width     int    `json:"width"`
	Mode      string `json:"mode"`
	Queue     int    `json:"queue"`
	Virtual   bool   `json:"virtual"`
	IsDefault bool   `json:"isDefault,omitempty"`
}

// The local service may outlive a window. Match both the selected station
// and the paper settings shown in the confirmation, even if a poll intervened.
type sampleSelection struct {
	StationID string `json:"stationId"`
	Host      string `json:"host"`
	Name      string `json:"name"`
	Receipt   bool   `json:"receipt"`
	Width     int    `json:"width"`
	Mode      string `json:"mode"`
}

func (s *Station) selection(name string, p engine.Preference) sampleSelection {
	return sampleSelection{StationID: s.view.StationID, Host: s.view.Host, Name: name,
		Receipt: p.Kind == "receipt", Width: p.Receipt.Width, Mode: p.Receipt.Mode}
}

type View struct {
	CheckedSample bool     `json:"checkedSample"`
	Worker        string   `json:"worker"`
	Name          string   `json:"name"`
	Host          string   `json:"host"`
	StationID     string   `json:"stationId,omitempty"`
	Revoked       bool     `json:"revoked,omitempty"`
	Connected     bool     `json:"connected"`
	Online        bool     `json:"online"`
	Enabled       bool     `json:"enabled"`
	Paused        bool     `json:"paused"`
	Demo          bool     `json:"demo"`
	Notice        string   `json:"notice"`
	ScanError     string   `json:"scanError,omitempty"`
	PlainHTTP     bool     `json:"plainHttp,omitempty"`
	LastBeat      int64    `json:"lastBeat"`
	Prefixes      []string `json:"prefixes"`
	Contests      int      `json:"contests"`
	Devices       []Device `json:"devices"`
	Jobs          []Record `json:"jobs"`
}

// Polls and operator commands are serialized. Read-only snapshots remain
// responsive even when a native print driver or the network is slow.
type Station struct {
	mu        sync.Mutex
	snapshot  atomic.Pointer[View]
	db        journal
	vault     Vault
	hw        Drivers
	remote    *hydro
	prefs     heart
	view      View
	printers  []engine.SysPrinter
	nextScan  time.Time
	balancer  engine.Balancer
	demoCount int
	revoked   bool
	stopping  bool
	fatal     bool
}

func Open(path string, keys Vault, hw Drivers) (*Station, error) {
	db, err := openJournal(path)
	if err != nil {
		return nil, err
	}
	s := &Station{db: db, vault: keys, hw: hw}
	s.view.Paused = db.paused()
	if db.prune() != nil {
		db.Close()
		return nil, diskError
	}
	c, err := keys.Load()
	if err != nil {
		s.view.Notice = vaultError.Error()
		s.view.Paused = true
	}
	if err == nil && c.ID != "" {
		s.attach(newHydro(c))
	}
	s.publish()
	return s, nil
}
func (s *Station) Close() error   { s.mu.Lock(); defer s.mu.Unlock(); return s.db.Close() }
func (s *Station) Snapshot() View { return *s.snapshot.Load() }
func (s *Station) scope() string {
	if s.remote == nil {
		return ""
	}
	return s.remote.conn.URL + "#" + s.remote.conn.ID
}
func (s *Station) attach(h *hydro) {
	s.remote = h
	s.revoked = false
	host, _ := url.Parse(h.conn.URL)
	s.view = View{StationID: h.conn.ID, Connected: true, Host: host.Host, PlainHTTP: host.Scheme == "http", Paused: s.view.Paused}
	s.prefs = heart{}
	s.nextScan = time.Time{}
}
func (s *Station) publish() {
	v := s.view
	v.Worker = Version
	v.CheckedSample = true
	v.Revoked = s.revoked
	if !v.Demo {
		v.Devices = []Device{}
		for _, p := range s.printers {
			pref := s.prefs.Preferences[p.Name]
			v.Devices = append(v.Devices, Device{Name: p.Name, Status: p.Status, Queue: p.Queue, Enabled: pref.Enabled, IsDefault: p.IsDefault,
				Virtual: p.Virtual, Receipt: pref.Kind == "receipt", Width: pref.Receipt.Width, Mode: pref.Receipt.Mode})
		}
		var err error
		v.Jobs, err = s.db.list(s.scope(), false)
		if err != nil {
			s.fatal = true
		}
	}
	if s.fatal {
		v.Notice = diskError.Error()
		v.Paused = true
	}
	if v.Prefixes == nil {
		v.Prefixes = []string{}
	}
	if v.Jobs == nil {
		v.Jobs = []Record{}
	}
	s.snapshot.Store(&v)
}
func (s *Station) Poll(ctx context.Context) time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.view.Demo || s.fatal || s.revoked || s.stopping {
		return 5 * time.Second
	}
	defer s.publish()
	err := s.cycle(ctx, true)
	if err != nil {
		s.handleError(err)
		return 6 * time.Second
	}
	if s.remote == nil {
		return 12 * time.Second
	}
	return time.Duration(min(15000, max(1500, s.prefs.PollMS))) * time.Millisecond
}
func (s *Station) handleError(err error) {
	if errors.Is(err, diskError) {
		s.fatal = true
		s.db.pause(true)
	}
	if errors.Is(err, revoked) {
		s.revoked = true
		s.view.Paused = true
		s.db.pause(true)
	}
	s.view.Notice = err.Error()
	s.view.Online = false
}
func (s *Station) acceptHeartbeat(r heart) {
	s.prefs = r
	s.view.Name, s.view.Enabled, s.view.Prefixes, s.view.Contests = r.Name, r.Enabled, r.Prefixes, len(r.Contests)
	s.view.Online = true
	s.view.LastBeat = time.Now().UnixMilli()
}

func (s *Station) cycle(ctx context.Context, allowClaim bool) error {
	if time.Now().After(s.nextScan) {
		ps, err := s.hw.List()
		if err != nil {
			// A local driver failure must not interrupt result recovery.
			// Keep the names (and their routing) visible, never reuse stale readiness.
			s.view.ScanError = "无法读取系统打印队列，请检查打印服务后重新扫描"
			if runtime.GOOS != "windows" {
				s.view.ScanError = "无法读取系统打印队列，请检查 CUPS 和 lpstat 后重新扫描"
			}
			for i := range s.printers {
				s.printers[i].Status = "offline"
			}
			s.nextScan = time.Now().Add(5 * time.Second)
			// Non-printing Linux desks may not have a CUPS server.
			if runtime.GOOS != "linux" || s.remote != nil {
				s.view.Notice = s.view.ScanError
			}
		} else {
			s.printers = ps
			s.view.ScanError = ""
			s.view.Notice = ""
			s.nextScan = time.Now().Add(12 * time.Second)
		}
	}
	if s.remote == nil || s.revoked {
		return nil
	}
	if s.view.ScanError == "" {
		s.view.Notice = ""
	}
	r, err := s.remote.beat(ctx, s.printers, s.view.Paused)
	if err != nil {
		return err
	}
	s.acceptHeartbeat(r)
	// Results are retried while intake is paused, and before taking more work.
	if err = s.recover(ctx); err != nil {
		return err
	}
	if !allowClaim || s.view.Paused || !r.Enabled || s.view.ScanError != "" {
		return nil
	}
	slots := s.balancer.Slots(s.printers, r.Preferences)
	receipts := false
	for _, p := range s.printers {
		if _, ok := s.balancer.Destination(engine.Job{Kind: "receipt", Printer: p.Name}, s.printers, r.Preferences); ok {
			receipts = true
			break
		}
	}
	if slots == 0 && !receipts {
		return nil
	}
	var batch struct{ Jobs []engine.Job }
	err = s.remote.post(ctx, "next", map[string]any{"slots": slots, "receipts": receipts}, &batch)
	if err != nil {
		return err
	}
	if len(batch.Jobs) > 25 {
		return invalid
	}
	// Keep each printer serialized. Multiple printers can run concurrently.
	batches := map[string][]engine.Job{}
	for _, job := range batch.Jobs {
		if job.ID == "" || len(job.ID) > 150 {
			return invalid
		}
		target, _ := s.balancer.Destination(job, s.printers, r.Preferences)
		batches[target] = append(batches[target], job)
	}
	var wg sync.WaitGroup
	errs := make(chan error, len(batches))
	for printer, jobs := range batches {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for _, job := range jobs {
				if e := s.dispatch(ctx, printer, job); e != nil {
					errs <- e
					return
				}
			}
		}()
	}
	wg.Wait()
	close(errs)
	var first error
	for e := range errs {
		if first == nil || errors.Is(e, diskError) {
			first = e
		}
	}
	return first
}
func (s *Station) dispatch(ctx context.Context, printer string, job engine.Job) error {
	scope := s.scope()
	kind := "document"
	if job.Kind == "receipt" {
		kind = "receipt"
	}
	test := strings.HasPrefix(job.ID, "test-")
	if len([]rune(job.Title)) > 128 {
		job.Title = string([]rune(job.Title)[:128])
	}
	rec := Record{ID: job.ID, Title: job.Title, Printer: printer, Kind: kind, State: "dispatching", Detail: "准备提交"}
	if printer == "" {
		err := s.remote.ok(ctx, "report", map[string]string{"id": job.ID, "status": "released", "message": "指定打印机当前不可用"})
		if err != nil {
			return err
		}
		rec.State = "released"
		rec.Detail = "等待重新分配"
		_, err = s.db.reserve(scope, rec)
		return err
	}
	created, err := s.db.reserve(scope, rec)
	if err != nil || !created {
		return err
	}
	if !test {
		// Losing this response is ambiguous. Only an explicit first success
		// reaches the spooler. Never retry start or Submit on recovery.
		if err = s.remote.ok(ctx, "start", map[string]string{"id": job.ID, "printer": printer}); err != nil {
			if e := s.db.mark(scope, rec.ID, "review", "未取得开印确认，等待核对"); e != nil {
				return e
			}
			if errors.Is(err, rejected) {
				return nil
			}
			return err
		}
	}
	if err = s.hw.Submit(printer, job); err != nil {
		if test {
			if e := s.db.mark(scope, rec.ID, "settled", "测试页提交失败"); e != nil {
				return e
			}
			return s.remote.ok(ctx, "report", map[string]string{"id": rec.ID, "printer": printer, "status": "failed", "message": "系统未确认接收测试页"})
		}
		// A timeout from lp may still mean physical output. Do not let the
		// legacy failure retry mechanism start a second copy.
		return s.db.mark(scope, rec.ID, "review", "驱动结果不明，请检查纸张与打印队列")
	}
	if err = s.db.mark(scope, rec.ID, "report", "已交系统队列，等待回报"); err != nil {
		return err
	}
	return s.report(ctx, rec)
}
func (s *Station) report(ctx context.Context, r Record) error {
	err := s.remote.ok(ctx, "report", map[string]string{"id": r.ID, "status": "printed", "printer": r.Printer})
	if errors.Is(err, rejected) {
		return s.db.mark(s.scope(), r.ID, "review", "原回报已被拒绝，请核对")
	}
	if err != nil {
		return err
	}
	return s.db.mark(s.scope(), r.ID, "done", "已交系统队列并回报")
}
func (s *Station) recover(ctx context.Context) error {
	records, err := s.db.list(s.scope(), true)
	if err != nil {
		return err
	}
	for _, r := range records {
		if r.State == "report" {
			if err = s.report(ctx, r); err != nil {
				return err
			}
			continue
		}
		if strings.HasPrefix(r.ID, "test-") {
			if err = s.db.mark(s.scope(), r.ID, "settled", "测试中断，未重打"); err != nil {
				return err
			}
			continue
		}
		var state struct{ Guarded *bool }
		if err = s.remote.post(ctx, "check", map[string]string{"id": r.ID}, &state); err != nil {
			return err
		}
		if state.Guarded == nil {
			return invalid
		}
		if !*state.Guarded {
			if err = s.db.mark(s.scope(), r.ID, "settled", "原领取已失效或结案"); err != nil {
				return err
			}
		}
	}
	return nil
}
func (s *Station) Command(ctx context.Context, cmd, arg string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	defer s.publish()
	if s.fatal {
		return diskError
	}
	if s.stopping {
		return errors.New("后台即将关闭")
	}
	if cmd == "stopForUpgrade" {
		if s.remote != nil && !s.view.Paused {
			return errors.New("请先暂停接单，再安装更新")
		}
		var n int
		if err := s.db.QueryRow("SELECT count(*) FROM jobs WHERE scope=? AND state IN ('dispatching','report','review')", s.scope()).Scan(&n); err != nil {
			return diskError
		}
		if n > 0 {
			return errors.New("请先处理待回报和待核对任务")
		}
		s.stopping = true
		return nil
	}
	if cmd == "demo" && s.remote == nil && !s.view.Demo {
		s.startDemo()
		return nil
	}
	if s.view.Demo {
		return s.demoAction(cmd, arg)
	}
	switch cmd {
	case "pair":
		if s.remote != nil && !s.revoked {
			return errors.New("请先解除原工作站的本机连接")
		}
		h, err := exchange(ctx, arg)
		if err != nil {
			return err
		}
		if err = s.db.pause(true); err != nil {
			return err
		}
		if err = s.vault.Save(h.conn); err != nil {
			return err
		}
		s.view.Paused = true
		s.attach(h)
	case "disconnect":
		if err := s.db.pause(true); err != nil {
			return err
		}
		s.view.Paused = true
		if err := s.vault.Delete(); err != nil {
			return err
		}
		s.remote = nil
		s.revoked = false
		s.prefs = heart{}
		s.view = View{Paused: true}
		s.nextScan = time.Time{}
	case "pause", "resume":
		if s.remote == nil || s.revoked {
			return errors.New("请先连接工作站")
		}
		if cmd == "resume" && !s.view.Enabled {
			return errors.New("工作站未在 Hydro 启用")
		}
		if err := s.db.pause(cmd == "pause"); err != nil {
			return err
		}
		s.view.Paused = cmd == "pause"
	case "refresh":
		s.nextScan = time.Time{}
	case "sample", "sampleChecked":
		if s.remote == nil || s.revoked {
			return errors.New("请先连接工作站")
		}
		if s.view.ScanError != "" {
			return errors.New(s.view.ScanError)
		}
		var selected sampleSelection
		if cmd == "sampleChecked" {
			if json.Unmarshal([]byte(arg), &selected) != nil || selected.Name == "" ||
				selected.StationID != s.view.StationID || selected.Host != s.view.Host {
				return errors.New("试打已取消，请重新核对工作站")
			}
			arg = selected.Name
		} else {
			// An older window sends only a queue name.
			selected = s.selection(arg, s.prefs.Preferences[arg])
		}
		prefs, err := s.remote.beat(ctx, s.printers, s.view.Paused)
		if err != nil {
			return err
		}
		s.acceptHeartbeat(prefs)
		p := prefs.Preferences[arg]
		if !prefs.Enabled || !p.Enabled {
			return errors.New("此设备尚未启用")
		}
		if s.selection(arg, p) != selected {
			return errors.New("试打已取消，设备用途或纸张设置已变化，请重新扫描后确认")
		}
		job := engine.Sample()
		if p.Kind == "receipt" {
			job = engine.Job{Kind: "receipt", Title: "HCB 测试小票", Receipt: &engine.Receipt{Width: p.Receipt.Width, Mode: "driver", Lines: []engine.ReceiptLine{
				{Text: "HCB 测试小票", Size: "l", Align: "center"}, {Text: "A-023", Size: "xl", Bold: true, Align: "center"}, {Text: "F 题 · 红色气球", Size: "l"}, {Text: "仅供测试，无需配送", Size: "m"},
			}}}
			if p.Receipt.Mode == "escpos" {
				// Use ASCII, no cutter command. The real ticket comes from Hydro.
				job.Receipt.Mode = "escpos"
				job.Receipt.Raw = base64.StdEncoding.EncodeToString([]byte("\x1b@HCB DESKTOP - TEST ONLY\nA-023   F   RED\nDO NOT DELIVER\n\n\n\n"))
			}
		}
		job.Printer = arg
		if _, ok := s.balancer.Destination(job, s.printers, prefs.Preferences); !ok {
			return errors.New("打印机不可用")
		}
		if err = s.hw.Submit(arg, job); err != nil {
			return errors.New("系统未确认测试页，请检查打印队列")
		}
		return nil
	default:
		return errors.New("未知操作")
	}
	// A manual system scan must not pull work from a previously paired contest.
	if err := s.cycle(ctx, cmd != "refresh"); err != nil {
		s.handleError(err)
	}
	return nil
}

func (s *Station) startDemo() {
	s.demoCount = 0
	s.view = View{Name: "A 区打印室", Host: "仅本机演练", Demo: true, Online: true, Connected: true, Enabled: true, Contests: 1, Prefixes: []string{"A-"}, LastBeat: time.Now().UnixMilli(),
		Devices: []Device{{Name: "Laser A4 · 01", Status: "idle", Enabled: true}, {Name: "Ticket 80 · 02", Receipt: true, Width: 80, Mode: "escpos", Status: "idle", Enabled: true}}}
	// A little under an hour of simulated history for the activity graph.
	for i := 23; i >= 0; i-- {
		kind := "document"
		if i%3 == 1 {
			kind = "receipt"
		}
		s.demoAction("sample", kind)
		s.view.Jobs[0].At = s.view.LastBeat - int64(i*i*5720)
	}
}
func (s *Station) demoAction(cmd, arg string) error {
	switch cmd {
	case "disconnect":
		s.view = View{Paused: true}
		s.nextScan = time.Time{}
	case "pause", "resume":
		s.view.Paused = cmd == "pause"
	case "refresh":
		s.view.LastBeat = time.Now().UnixMilli()
	case "sample":
		ticket := arg == "receipt" || arg == s.view.Devices[1].Name
		n := s.demoCount
		s.demoCount++
		r := Record{ID: fmt.Sprintf("demo-%04d", 1003+n), At: time.Now().UnixMilli(), Kind: "document", Title: fmt.Sprintf("A-%03d · main.cpp", 1+n), Printer: s.view.Devices[0].Name, State: "done", Detail: "演练完成，未实际打印"}
		if ticket {
			r.Kind = "receipt"
			r.Title = fmt.Sprintf("气球 #%d · A-%03d · F", 304+n, 1+n)
			r.Printer = s.view.Devices[1].Name
		}
		s.view.Jobs = append([]Record{r}, s.view.Jobs[:min(99, len(s.view.Jobs))]...)
	default:
		return errors.New("请先退出演练")
	}
	return nil
}
