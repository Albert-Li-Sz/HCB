// Hydro print client: one file, no installation. It connects to Hydro with the connection code
// from 打印服务器管理, reports this PC's printers, takes the print requests assigned to it and
// prints them, balancing between the printers by their weights.
package engine

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

// Set at build time (scripts/build-print-client.mjs) to the plugin version.
var version = "dev"
var currentSystem = sync.OnceValue(systemName)

// A printer as the operating system reports it.
type SysPrinter struct {
	Name      string `json:"name"`
	Status    string `json:"status"` // idle, printing, paused, error, offline
	Queue     int    `json:"queue"`
	Message   string `json:"message"`
	IsDefault bool   `json:"isDefault"`
	Virtual   bool   `json:"virtual"`
}

var virtualName = regexp.MustCompile(`(?i)pdf|xps|onenote|fax|传真|send to|microsoft print`)

// PDF, XPS, fax and OneNote printers are files, not paper: off by default on the management page.
func virtualPrinter(name string) bool { return virtualName.MatchString(name) }

type Connection struct {
	URL   string `json:"url"`
	ID    string `json:"id"`
	Token string `json:"token"`
}

type Config struct {
	Connection
	Paper    string `json:"paper,omitempty"`
	Insecure bool   `json:"insecure,omitempty"`
}

var validServerID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func parseCode(code string) (Connection, error) {
	code = strings.TrimSpace(code)
	const prefix = "hydro-print:"
	if !strings.HasPrefix(code, prefix) {
		return Connection{}, errors.New("连接信息应以 hydro-print: 开头，请从“打印服务器管理”中完整复制")
	}
	data, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(code[len(prefix):], "="))
	if err != nil {
		return Connection{}, errors.New("连接信息不完整，请重新复制")
	}
	var c Connection
	if err := json.Unmarshal(data, &c); err != nil || c.URL == "" || c.ID == "" || c.Token == "" {
		return Connection{}, errors.New("连接信息无效，请重新复制")
	}
	c.URL = strings.TrimRight(c.URL, "/")
	u, err := url.Parse(c.URL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return Connection{}, errors.New("连接信息中的服务器地址无效，请重新复制")
	}
	if !validServerID.MatchString(c.ID) {
		return Connection{}, errors.New("连接信息中的服务器编号无效，请重新复制")
	}
	return c, nil
}

// The config lives next to the program, so the folder can be copied as is; elsewhere when that is read-only.
func configPath() string {
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		if f, err := os.CreateTemp(dir, ".hydro-print-write-test-*"); err == nil {
			f.Close()
			os.Remove(f.Name())
			return filepath.Join(dir, "hydro-print-client.json")
		}
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	os.MkdirAll(filepath.Join(dir, "hydro-print-client"), 0o700)
	return filepath.Join(dir, "hydro-print-client", "config.json")
}

func loadConfig(path string) (Config, bool) {
	var c Config
	data, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(data, &c) != nil || c.Token == "" {
		return c, false
	}
	return c, true
}

func saveConfig(path string, c Config) error {
	data, _ := json.MarshalIndent(c, "", "  ")
	return os.WriteFile(path, data, 0o600)
}

// ---------------------------------------------------------------- Hydro

type Client struct {
	conn Connection
	http *http.Client
}

var errUnauthorized = errors.New("连接信息无效或已重新生成")

// The server answered and refused (4xx): retrying the same request cannot help.
type refusedError struct{ message string }

func (e refusedError) Error() string { return e.message }

func (c *Client) call(action string, body any, out any) error {
	data, _ := json.Marshal(body)
	req, err := http.NewRequest("POST", fmt.Sprintf("%s/xcpcio-print/%s/%s", c.conn.URL, c.conn.ID, action), bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.conn.Token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "hydro-print-client/"+version)
	res, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("无法连接 %s：%v", c.conn.URL, err)
	}
	defer res.Body.Close()
	payload, err := io.ReadAll(io.LimitReader(res.Body, 64<<20))
	if err != nil {
		return fmt.Errorf("读取 Hydro 响应失败：%v", err)
	}
	if res.StatusCode >= 300 && res.StatusCode < 400 {
		return fmt.Errorf("Hydro 返回意外重定向 %d，请检查服务器地址配置", res.StatusCode)
	}
	if res.StatusCode == 401 {
		return errUnauthorized
	}
	if res.StatusCode != 200 {
		var e struct {
			Error any `json:"error"`
		}
		json.Unmarshal(payload, &e)
		message := fmt.Sprintf("Hydro 返回 %d", res.StatusCode)
		if text, ok := e.Error.(string); ok {
			message = text
		} else if m, ok := e.Error.(map[string]any); ok && m["message"] != nil {
			message = fmt.Sprint(m["message"])
		}
		if res.StatusCode >= 400 && res.StatusCode < 500 {
			return refusedError{message}
		}
		return errors.New(message)
	}
	if out != nil {
		return json.Unmarshal(payload, out)
	}
	return nil
}

type Preference struct {
	Enabled bool `json:"enabled"`
	Weight  int  `json:"weight"`
	Receipt struct {
		Width int    `json:"width"`
		Mode  string `json:"mode"`
	} `json:"receipt"`
	Kind string `json:"kind"` // "receipt": a 小票机, which prints only balloon tickets
}

// Whether the printer takes printouts (code): enabled and not a receipt printer.
func (p Preference) documents() bool { return p.Enabled && p.Kind != "receipt" }

type heartbeatReply struct {
	Name        string                `json:"name"`
	Enabled     bool                  `json:"enabled"`
	PollMs      int                   `json:"pollMs"`
	Preferences map[string]Preference `json:"preferences"`
}

// ---------------------------------------------------------------- Balancing

// Smooth weighted round robin (as nginx): over time each printer gets its weight's share, interleaved.
type Balancer struct {
	mu      sync.Mutex
	current map[string]int
	resting map[string]time.Time // printers that just failed sit out a minute
}

// Caller holds b.mu.
func (b *Balancer) restingNow(name string) bool {
	until, resting := b.resting[name]
	return resting && time.Now().Before(until)
}

func (b *Balancer) pick(printers []SysPrinter, prefs map[string]Preference) (string, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.current == nil {
		b.current = map[string]int{}
	}
	total, best := 0, ""
	for _, p := range printers {
		pref, ok := prefs[p.Name]
		if !ok || !pref.documents() || p.Status == "offline" || p.Status == "error" || p.Status == "paused" {
			continue
		}
		if b.restingNow(p.Name) {
			continue
		}
		weight := pref.Weight
		if weight < 1 {
			weight = 1
		}
		b.current[p.Name] += weight
		total += weight
		if best == "" || b.current[p.Name] > b.current[best] {
			best = p.Name
		}
	}
	if best == "" {
		return "", false
	}
	b.current[best] -= total
	return best, true
}

// How many printers can take a job right now: enabled, working and not resting after a failure.
func (b *Balancer) available(printers []SysPrinter, prefs map[string]Preference) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	n := 0
	for _, p := range printers {
		pref, ok := prefs[p.Name]
		if !ok || !pref.documents() || p.Status == "offline" || p.Status == "error" || p.Status == "paused" {
			continue
		}
		if b.restingNow(p.Name) {
			continue
		}
		n++
	}
	return n
}

// Receipt printers that can print a ticket now.
func receiptPrinters(printers []SysPrinter, prefs map[string]Preference) int {
	n := 0
	for _, p := range printers {
		if pref, ok := prefs[p.Name]; ok && pref.Enabled && pref.Kind == "receipt" && p.Status != "offline" && p.Status != "error" && p.Status != "paused" {
			n++
		}
	}
	return n
}

func (b *Balancer) rest(name string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.resting == nil {
		b.resting = map[string]time.Time{}
	}
	b.resting[name] = time.Now().Add(time.Minute)
}

func usable(printers []SysPrinter, prefs map[string]Preference) int {
	n := 0
	for _, p := range printers {
		if pref, ok := prefs[p.Name]; ok && pref.documents() && p.Status != "offline" && p.Status != "error" && p.Status != "paused" {
			n++
		}
	}
	return n
}

// ---------------------------------------------------------------- Running

func run(ctx context.Context, client *Client, paper Paper) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	host, _ := os.Hostname()
	system := currentSystem()
	var (
		stateMu  sync.Mutex
		beatMu   sync.Mutex
		printers []SysPrinter
		reply    heartbeatReply
		balancer Balancer
		lastBeat time.Time
		lastWarn string
	)
	beat := func() error {
		// A poll and the heartbeat timer may coincide. Scan the spooler
		// once and publish one complete snapshot, even on a slow driver.
		beatMu.Lock()
		defer beatMu.Unlock()
		if time.Since(lastBeat) < 10*time.Second {
			return nil
		}
		list, err := allPrinters()
		stateMu.Lock()
		prevCount := len(printers)
		prevDocs := usable(printers, reply.Preferences)
		prevReceipts := receiptPrinters(printers, reply.Preferences)
		if err != nil {
			if err.Error() != lastWarn {
				display.line(failed, "读取打印机失败：%v", err)
				lastWarn = err.Error()
			}
			// Do not dispatch against a stale "ready" snapshot.
			for i := range printers {
				printers[i].Status = "offline"
			}
		} else {
			lastWarn = ""
			printers = list
		}
		currentPrinters := append([]SysPrinter(nil), printers...)
		prevReply := reply
		firstBeat := lastBeat.IsZero()
		stateMu.Unlock()

		var next heartbeatReply
		// "receipt": this client prints balloon tickets, so the server may use its receipt printers.
		if err := client.call("heartbeat", map[string]any{"version": version, "host": host, "os": system, "printers": currentPrinters, "capabilities": []string{"receipt"}}, &next); err != nil {
			return err
		}
		docs := usable(currentPrinters, next.Preferences)
		receipts := receiptPrinters(currentPrinters, next.Preferences)
		if next.Name != prevReply.Name || next.Enabled != prevReply.Enabled || firstBeat ||
			len(currentPrinters) != prevCount || docs != prevDocs || receipts != prevReceipts {
			state := "已启用"
			level := ready
			if !next.Enabled {
				state = "已在管理页停用，暂不领取打印请求"
				level = warning
			} else if docs+receipts == 0 {
				state = "暂无可用设备，请检查打印队列和用途"
				level = warning
			}
			display.line(level, "已连接打印服务器“%s”（%s），本机 %d 台打印机，%d 台参与打印，%d 台小票机", next.Name, state, len(currentPrinters), docs, receipts)
		}
		stateMu.Lock()
		reply = next
		lastBeat = time.Now()
		stateMu.Unlock()
		return nil
	}
	if err := beat(); err != nil {
		return err
	}
	// Keep heartbeats flowing while long print/report batches run so Hydro does not mark this PC offline.
	stopBeat := make(chan struct{})
	beatDone := make(chan struct{})
	unauthCh := make(chan error, 1)
	defer func() {
		close(stopBeat)
		<-beatDone
	}()
	go func() {
		defer close(beatDone)
		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-stopBeat:
				return
			case <-ticker.C:
				if err := beat(); errors.Is(err, errUnauthorized) {
					select {
					case unauthCh <- err:
					default:
					}
					return
				}
			}
		}
	}()
	wait := func(delay time.Duration) error {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-unauthCh:
			return err
		case <-timer.C:
			return nil
		}
	}
	failures := 0
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-unauthCh:
			return err
		default:
		}
		stateMu.Lock()
		needBeat := time.Since(lastBeat) > 10*time.Second
		stateMu.Unlock()
		if needBeat {
			if err := beat(); err != nil {
				if errors.Is(err, errUnauthorized) {
					return err
				}
				failures++
				display.line(retry, "%v（%d 秒后重试）", err, min(30, failures*3))
				if err := wait(time.Duration(min(30, failures*3)) * time.Second); err != nil {
					return err
				}
				continue
			}
		}
		stateMu.Lock()
		currentPrinters := append([]SysPrinter(nil), printers...)
		currentReply := reply
		stateMu.Unlock()

		poll := time.Duration(currentReply.PollMs) * time.Millisecond
		if poll < time.Second {
			poll = 3 * time.Second
		}
		// Only printers that can print now: one resting after a failure takes no new jobs.
		slots := balancer.available(currentPrinters, currentReply.Preferences)
		// Receipt printers take balloon tickets also when no printer is free for printouts.
		receipts := receiptPrinters(currentPrinters, currentReply.Preferences) > 0
		if !currentReply.Enabled || (slots == 0 && !receipts) {
			if err := wait(poll); err != nil {
				return err
			}
			continue
		}
		var next struct {
			Jobs []Job `json:"jobs"`
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := client.call("next", map[string]any{"slots": slots, "receipts": receipts}, &next); err != nil {
			if errors.Is(err, errUnauthorized) {
				return err
			}
			failures++
			display.line(retry, "领取打印请求失败：%v（%d 秒后重试）", err, min(30, failures*3))
			if err := wait(time.Duration(min(30, failures*3)) * time.Second); err != nil {
				return err
			}
			continue
		}
		failures = 0
		released := dispatch(client, paper, next.Jobs, currentPrinters, currentReply.Preferences, &balancer)
		if len(next.Jobs) == 0 || released {
			if err := wait(poll); err != nil {
				return err
			}
		}
	}
}

// Keep an explicitly routed document or ticket on the correct device.
// Release unavailable destinations without spending one of the job's attempts.
func dispatch(client *Client, paper Paper, jobs []Job, printers []SysPrinter, prefs map[string]Preference, balancer *Balancer) bool {
	if len(jobs) == 0 {
		return false
	}
	display.start(len(jobs))
	released := false
	byPrinter := make(map[string][]Job)
	for _, job := range jobs {
		printer, ok := balancer.Destination(job, printers, prefs)
		if !ok {
			// Keep returns on their own queue; a report retry must not
			// stall submissions for other printers in this batch.
			released = true
			printer = ""
		}
		byPrinter[printer] = append(byPrinter[printer], job)
	}
	// Distinct devices run concurrently. Within one device, preserve order.
	var wg sync.WaitGroup
	for printer, batch := range byPrinter {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for _, job := range batch {
				if printer == "" {
					display.line(warning, "暂时没有可用的目标设备，退回任务  %s", job.Title)
					if err := report(client, map[string]any{"id": job.ID, "status": "released", "message": "没有可用的打印机"}); err != nil {
						display.line(failed, "回报结果失败：%v", err)
					}
					display.advance()
					continue
				}
				start := time.Now()
				var err error
				kind := ""
				switch {
				case job.Kind == "receipt":
					kind = "小票"
					err = printReceipt(printer, job)
				case job.Receipt != nil:
					err = errors.New("任务类型与内容不一致")
				default:
					err = printTo(printer, job, paper)
				}
				result := map[string]any{"id": job.ID, "printer": printer, "status": "printed"}
				if err != nil {
					if job.Kind != "receipt" {
						balancer.rest(printer)
					}
					result["status"], result["message"] = "failed", err.Error()
					display.line(failed, "%s打印失败  %s → %s：%v", kind, job.Title, printer, err)
				} else {
					verb := "已打印" + kind
					if display.interactive {
						verb = kind + "已交给系统队列"
						if folderPrinter(printer) {
							verb = "已保存" + kind + " PDF"
						}
					}
					display.line(sent, "%s  %s → %s（%.1f 秒）", verb, job.Title, printer, time.Since(start).Seconds())
				}
				if err := report(client, result); err != nil {
					display.line(failed, "回报结果失败：%v", err)
				}
				display.advance()
			}
		}()
	}
	wg.Wait()
	return released
}

// reportRetries spaces the attempts to report a result. A printout whose result never reaches Hydro
// goes back to the queue after five minutes and is printed again, so a short outage must not lose it.
var reportRetries = []time.Duration{2 * time.Second, 4 * time.Second, 8 * time.Second, 16 * time.Second, 30 * time.Second}

func report(client *Client, body map[string]any) error {
	var err error
	for attempt := 0; ; attempt++ {
		if err = client.call("report", body, nil); err == nil {
			return nil
		}
		var refused refusedError
		if errors.Is(err, errUnauthorized) || errors.As(err, &refused) || attempt >= len(reportRetries) {
			return err
		}
		display.line(retry, "回报结果失败：%v（%d 秒后重试）", err, int(reportRetries[attempt].Seconds()))
		time.Sleep(reportRetries[attempt])
	}
}

// Folder printers (--to-folder) save each printout as a PDF instead of printing: for trying the
// setup without paper, or keeping copies.
var folder string
var folderCount int
var folderOnly bool

func folderPrinter(printer string) bool {
	return folder != "" && strings.HasPrefix(printer, "保存到文件夹 ")
}

func saveOutput(name string, data []byte) error {
	mode := os.FileMode(0o644)
	if folderOnly {
		mode = 0o600
	}
	return os.WriteFile(filepath.Join(folder, name), data, mode)
}

func folderPrinters() []SysPrinter {
	var list []SysPrinter
	for i := 1; i <= folderCount; i++ {
		list = append(list, SysPrinter{Name: fmt.Sprintf("保存到文件夹 %d", i), Status: "idle", Message: folder})
	}
	return list
}

func allPrinters() ([]SysPrinter, error) {
	if folderOnly {
		return folderPrinters(), nil
	}
	list, err := listPrinters()
	if folder != "" {
		return append(list, folderPrinters()...), nil
	}
	return list, err
}

var folderSeq atomic.Uint64

func folderOutputBase(printer string, job Job) string {
	tag := job.ID
	if tag == "" {
		tag = fmt.Sprintf("n%d", folderSeq.Add(1))
	}
	name := safeName.ReplaceAllString(fmt.Sprintf("%s-%s-%s-%s", time.Now().Format("150405"), strings.TrimPrefix(printer, "保存到文件夹 "), tag, job.Title), "_")
	// The server's 120-character title can exceed a filesystem's 255-byte
	// component limit. Keep the leading job ID and leave room for .escpos.
	if len(name) > 240 {
		end := 240
		for !utf8.RuneStart(name[end]) {
			end--
		}
		name = name[:end]
	}
	return name
}

func printTo(printer string, job Job, paper Paper) error {
	if folderPrinter(printer) {
		name := folderOutputBase(printer, job)
		return saveOutput(name+".pdf", WritePDF(Layout(job, paper), paper, job.Title))
	}
	if folderOnly {
		return errors.New("仅保存文件模式不能使用实体设备")
	}
	return printOn(printer, job, paper)
}

func prompt(reader *bufio.Reader) (Connection, error) {
	if display.interactive {
		fmt.Println(display.paint("1", "\n连接打印服务器"))
		fmt.Println("  打开「打印服务器管理」，复制完整的 hydro-print: 连接信息。")
		fmt.Println("  连接信息含有凭据，请勿截图或发给他人。")
	}
	for {
		if display.interactive {
			fmt.Print("\n粘贴后按回车  › ")
		} else {
			fmt.Print("\n请粘贴“打印服务器管理”中复制的连接信息，然后按回车：\n> ")
		}
		line, err := reader.ReadString('\n')
		if strings.TrimSpace(line) == "" && err != nil {
			return Connection{}, errors.New("没有输入连接信息")
		}
		conn, perr := parseCode(line)
		if perr == nil {
			return conn, nil
		}
		fmt.Println(perr)
	}
}

func RunCLI(buildVersion string) {
	version = buildVersion
	connect := flag.String("connect", "", "使用连接信息连接（保存后下次直接运行即可）")
	reset := flag.Bool("reset", false, "清除已保存的连接信息")
	list := flag.Bool("printers", false, "列出本机打印机后退出")
	sample := flag.String("sample", "", "把打印样张写入 PDF 文件后退出（检查排版）")
	samplePrint := flag.String("print-sample", "", "在指定打印机上打印样张后退出")
	paperName := flag.String("paper", "", "纸张：A4（默认）或 Letter，仅 macOS、Linux；Windows 使用打印机的纸张")
	insecure := flag.Bool("insecure", false, "不校验 HTTPS 证书（自签名证书时使用）")
	showVersion := flag.Bool("version", false, "显示版本")
	plain := flag.Bool("plain", false, "使用纯文本日志，关闭终端颜色和进度提示")
	flag.StringVar(&folder, "to-folder", "", "另外提供“保存到文件夹”打印机，把打印内容存为 PDF（试运行或留档）")
	flag.IntVar(&folderCount, "folder-printers", 1, "“保存到文件夹”打印机的数量（试验负载均衡）")
	flag.BoolVar(&folderOnly, "folder-only", false, "只使用 --to-folder 输出，不连接实体打印机，不读写已保存的连接信息。仍会领取任务，请使用演练服务器")
	flag.Usage = func() {
		fmt.Fprintf(os.Stderr, "Hydro 打印客户端 %s\n\n直接运行，按提示粘贴连接信息即可。\n\n  查看设备    --printers\n  离线样张    --sample sample.pdf\n  文件演练    --folder-only --to-folder ./training --folder-printers 2\n\n可选参数：\n", version)
		flag.PrintDefaults()
	}
	flag.Parse()
	if *showVersion {
		fmt.Println(version)
		return
	}
	display = newConsole(os.Stdout, *plain)
	display.header(version, currentSystem())
	exit := func(code int) {
		waitBeforeExit()
		os.Exit(code)
	}
	if folderOnly && (folder == "" || *samplePrint != "" || *reset) {
		fmt.Println("--folder-only 需搭配 --to-folder，不能同时使用 --print-sample 或 --reset")
		exit(1)
	}
	if folder != "" {
		if folderCount < 1 || folderCount > 50 {
			fmt.Println("--folder-printers 需为 1 至 50")
			exit(1)
		}
		mode := os.FileMode(0o755)
		if folderOnly {
			mode = 0o700
		}
		if err := os.MkdirAll(folder, mode); err != nil {
			fmt.Println(err)
			exit(1)
		}
		if folderOnly {
			display.line(warning, "仅保存文件 · %d 台文件夹打印机 · 不使用实体设备", folderCount)
			if !*list && *sample == "" {
				display.line(warning, "仍会领取并回报任务。请使用演练服务器，本次连接不会保存。")
			}
		} else if display.interactive {
			display.line(warning, "文件夹打印机与实体设备同时可用。仅保存文件请加 --folder-only。")
		}
	}
	if *list {
		printers, err := allPrinters()
		if err != nil {
			fmt.Println(err)
			exit(1)
		}
		if len(printers) == 0 {
			fmt.Println("本机没有打印机。请先在系统设置中添加打印机。")
		}
		if display.interactive && len(printers) > 0 {
			fmt.Printf("\n本机打印队列 · %d 台\n", len(printers))
		}
		for _, p := range printers {
			display.printer(p)
		}
		exit(0)
	}
	var path string
	var config Config
	var saved bool
	if !folderOnly {
		path = configPath()
		config, saved = loadConfig(path)
	}
	// Flags override the saved choices and are saved with them.
	changed := false
	if *paperName != "" {
		choice := "A4"
		if strings.EqualFold(*paperName, "letter") {
			choice = "Letter"
		} else if !strings.EqualFold(*paperName, "a4") {
			fmt.Println("纸张只能是 A4 或 Letter")
			exit(1)
		}
		if config.Paper != choice {
			config.Paper, changed = choice, true
		}
	}
	insecureSet := false
	flag.Visit(func(f *flag.Flag) {
		if f.Name == "insecure" {
			insecureSet = true
		}
	})
	if insecureSet && config.Insecure != *insecure {
		config.Insecure, changed = *insecure, true
	}
	paper := A4
	if strings.EqualFold(config.Paper, "letter") {
		paper = Letter
	}
	if *sample != "" {
		if err := os.WriteFile(*sample, WritePDF(Layout(sampleJob(), paper), paper, "打印样张"), 0o644); err != nil {
			fmt.Println(err)
			exit(1)
		}
		fmt.Println("已写入", *sample)
		return
	}
	if *samplePrint != "" {
		if err := printOn(*samplePrint, sampleJob(), paper); err != nil {
			fmt.Println("打印失败：", err)
			exit(1)
		}
		fmt.Println("已发送样张到", *samplePrint)
		exit(0)
	}
	if *reset {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			fmt.Println("无法清除连接信息：", err)
			exit(1)
		}
		fmt.Println("已清除连接信息")
		exit(0)
	}
	reader := bufio.NewReader(os.Stdin)
	if *connect != "" {
		conn, err := parseCode(*connect)
		if err != nil {
			fmt.Println(err)
			exit(1)
		}
		config.Connection, saved = conn, false
	} else if !saved {
		conn, err := prompt(reader)
		if err != nil {
			fmt.Println(err)
			exit(1)
		}
		config.Connection = conn
	}
	for {
		transport := http.DefaultTransport.(*http.Transport).Clone()
		if config.Insecure {
			transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true}
		}
		client := &Client{conn: config.Connection, http: &http.Client{
			Timeout:   30 * time.Second,
			Transport: transport,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}}
		if !folderOnly && (!saved || changed) {
			if err := saveConfig(path, config); err == nil {
				fmt.Println("连接信息已保存到", path)
				saved, changed = true, false
			} else {
				display.line(warning, "无法保存连接信息，重启后请重新连接：%v", err)
			}
		}
		fmt.Printf("连接 %s …\n", logText(config.URL))
		if display.interactive {
			fmt.Println("Ctrl+C 停止接单，已领取的任务将继续处理。")
		}
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		// The first interrupt drains claimed work. Restore normal signal
		// handling while it drains, in case a driver is stuck.
		removeHook := context.AfterFunc(ctx, stop)
		err := run(ctx, client, paper)
		interrupted := ctx.Err() != nil
		removeHook()
		stop()
		transport.CloseIdleConnections()
		if interrupted {
			return
		}
		if errors.Is(err, errUnauthorized) {
			fmt.Println("连接信息无效或已在管理页重新生成。")
			if !folderOnly {
				os.Remove(path)
			}
			conn, perr := prompt(reader)
			if perr != nil {
				exit(1)
			}
			config.Connection, saved = conn, false
			continue
		}
		fmt.Println(logText(err.Error()))
		fmt.Println("10 秒后重新连接…")
		time.Sleep(10 * time.Second)
	}
}
