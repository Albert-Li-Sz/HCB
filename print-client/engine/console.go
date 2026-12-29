package engine

import (
	"fmt"
	"io"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode"
)

// Scripts retain timestamped plain output. The terminal redraws just one
// short line when a job advances. No timer, polling animation or cursor hide.
type console struct {
	out         io.Writer
	interactive bool
	color       bool
	progress    bool
	mu          sync.Mutex
	done, total int
}

var display = &console{out: os.Stdout}

func newConsole(out *os.File, plain bool) *console {
	c := &console{out: out}
	stat, err := out.Stat()
	term := os.Getenv("TERM")
	if plain || err != nil || stat.Mode()&os.ModeCharDevice == 0 || term == "dumb" || os.Getenv("CI") != "" {
		return c
	}
	c.interactive = true
	// Older Windows consoles may print literal ANSI escapes.
	vt := term != "" && runtime.GOOS != "windows" || os.Getenv("WT_SESSION") != ""
	_, noColor := os.LookupEnv("NO_COLOR")
	c.color = vt && !noColor && os.Getenv("CLICOLOR") != "0"
	c.progress = c.color && os.Getenv("NO_ANIMATION") == "" && os.Getenv("REDUCE_MOTION") == ""
	return c
}

// Printer names, job titles, queue messages and HTTP errors may contain
// terminal control characters. A status always occupies one logical line.
func logText(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == '\u2028' || r == '\u2029' || unicode.Is(unicode.Bidi_Control, r) {
			return ' '
		}
		return r
	}, s)
}

func (c *console) paint(code, text string) string {
	if !c.color {
		return text
	}
	return "\x1b[" + code + "m" + text + "\x1b[0m"
}

func (c *console) header(build, system string) {
	title := fmt.Sprintf("Hydro 打印客户端 %s · %s · %s/%s", build, system, runtime.GOOS, runtime.GOARCH)
	if c.interactive {
		fmt.Fprintln(c.out, c.paint("1;36", "HCB")+"  "+c.paint("1", title))
		return
	}
	fmt.Fprintln(c.out, title)
}

type notice string

const (
	ready   notice = "就绪"
	sent    notice = "完成"
	retry   notice = "重试"
	warning notice = "注意"
	failed  notice = "失败"
)

func (c *console) line(level notice, format string, args ...any) {
	text := logText(fmt.Sprintf(format, args...))
	c.mu.Lock()
	defer c.mu.Unlock()
	stamp := time.Now().Format("15:04:05")
	if !c.interactive {
		fmt.Fprintf(c.out, "%s  %s\n", stamp, text)
		return
	}
	code := "1;32"
	switch level {
	case warning, retry:
		code = "1;33"
	case failed:
		code = "1;31"
	case ready:
		code = "1;36"
	}
	if c.total > 0 {
		fmt.Fprint(c.out, "\r\x1b[K")
	}
	fmt.Fprintf(c.out, "%s  %s  %s\n", stamp, c.paint(code, string(level)), text)
	c.draw()
}

func (c *console) start(total int) {
	if !c.progress || total < 2 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.done, c.total = 0, total
	c.draw()
}

func (c *console) advance() {
	if !c.progress {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.total == 0 {
		return
	}
	c.done++
	if c.done == c.total {
		fmt.Fprint(c.out, "\r\x1b[K")
		c.total = 0
		return
	}
	c.draw()
}

func (c *console) draw() {
	if c.total == 0 {
		return
	}
	n := c.done * 10 / c.total
	bar := strings.Repeat("=", n) + strings.Repeat("·", 10-n)
	fmt.Fprintf(c.out, "\r处理中  [%s]  %d/%d", c.paint("36", bar), c.done, c.total)
}

func (c *console) printer(p SysPrinter) {
	name := logText(p.Name)
	if p.IsDefault {
		name += "（默认）"
	}
	if !c.interactive {
		fmt.Fprintf(c.out, "  %s  状态 %s  排队 %d  %s\n", name, logText(p.Status), p.Queue, logText(p.Message))
		return
	}
	state := map[string]string{"idle": "空闲", "printing": "打印中", "paused": "暂停", "offline": "离线", "error": "故障"}[p.Status]
	if state == "" {
		state = logText(p.Status)
	}
	color := "1;32"
	switch p.Status {
	case "paused":
		color = "1;33"
	case "error", "offline":
		color = "1;31"
	case "printing":
		color = "1;36"
	}
	if p.Virtual {
		name += "（虚拟）"
	}
	fmt.Fprintf(c.out, "  %s  %s  ·  排队 %d\n", c.paint(color, state), name, p.Queue)
	if p.Message != "" {
		fmt.Fprintln(c.out, "        "+logText(p.Message))
	}
}
