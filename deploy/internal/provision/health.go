package provision

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
	"unicode"

	"hcb/deploy/internal/model"
)

func brief(s string, max int) string {
	var b strings.Builder
	for _, r := range s {
		if max <= 0 {
			break
		}
		if unicode.IsControl(r) {
			r = ' '
		}
		b.WriteRune(r)
		max--
	}
	return strings.TrimSpace(b.String())
}

// Resolve a fixed executable path inside the target. An absolute symlink in
// a test fixture must never be resolved against the developer workstation.
func (t tree) installed(name string) bool {
	for hops := 0; hops < 12; hops++ {
		rel := strings.TrimPrefix(filepath.Clean(name), "/")
		if !filepath.IsLocal(rel) {
			return false
		}
		dir, err := t.path(filepath.Dir(rel))
		if err != nil {
			return false
		}
		path := filepath.Join(dir, filepath.Base(rel))
		st, err := os.Lstat(path)
		if err != nil {
			return false
		}
		if st.Mode()&os.ModeSymlink == 0 {
			return st.Mode().IsRegular() && st.Mode().Perm()&0111 != 0 && localOwner(st)
		}
		name, err = os.Readlink(path)
		if err != nil {
			return false
		}
		if !filepath.IsAbs(name) {
			name = filepath.Join(filepath.Dir(rel), name)
		}
	}
	return false
}

func (t tree) hardware(path string) string {
	// procfs files report zero length; readRegular still enforces a bound.
	data, err := t.read(path, 65536)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func (t tree) memory() uint64 {
	for _, s := range strings.Split(t.hardware("proc/meminfo"), "\n") {
		f := strings.Fields(s)
		if len(f) == 3 && f[0] == "MemTotal:" && f[2] == "kB" {
			n, _ := strconv.ParseUint(f[1], 10, 54)
			return n * 1024
		}
	}
	return 0
}

func (t tree) profileOK(p model.Plan) bool {
	data, err := t.read(configPath, 65536)
	var c publicConfig
	if err != nil || json.Unmarshal(data, &c) != nil || c.Scope != scope(p) || !c.Room || c.TrustedLAN != p.TrustedLAN {
		return false
	}
	auto, err := t.read(autostart, 16384)
	return err == nil && strings.Contains(string(auto), "Exec=/opt/hcb/start-room\n") && t.installed("opt/hcb/start-room")
}

func (t tree) health(ctx context.Context, p model.Plan, r linkResult, exec runner) ([]model.Check, bool) {
	out := make([]model.Check, 0, 25)
	essential := true
	check := func(name string, ok bool, detail string, required bool) {
		out = append(out, model.Check{Name: brief(name, 64), OK: ok, Detail: brief(detail, 256)})
		if required && !ok {
			essential = false
		}
	}
	version, err := t.read("usr/lib/os-release", 16384)
	check("操作系统", err == nil && releaseID(version, "ID", "ubuntu") && releaseID(version, "VERSION_ID", "24.04"), "Ubuntu 24.04", true)
	kernel := t.hardware("proc/sys/kernel/osrelease")
	check("内核", kernel != "" && runtime.GOARCH == "amd64", kernel+" "+runtime.GOARCH, false)
	ram := t.memory()
	check("内存", ram >= 3500<<20, fmt.Sprintf("%.1f GiB", float64(ram)/(1<<30)), false)
	free, err := freeBytes(t.root)
	check("可用空间", err == nil && free >= 5<<30, fmt.Sprintf("%.1f GiB", float64(free)/(1<<30)), false)
	name := t.hardware("proc/sys/kernel/hostname")
	check("主机名", name == p.Hostname, name, false)
	id := t.hardware("etc/machine-id")
	check("系统标识", len(id) == 32 && strings.Trim(id, "0") != "", "machine-id", true)
	check("IPv4 地址", r.IP != "", r.IP, true)
	check("装机服务", r.Deploy, p.DeployURL, false)
	check("比赛网站", r.Hydro, p.Server, false)
	check("Agent 配置", t.profileOK(p), p.SiteID, true)
	links := t.checkLinks() == nil
	for _, program := range []struct {
		name, path string
		critical   bool
	}{
		{"Agent", "opt/hcb/hcb-agent", true},
		{"submit", "usr/local/bin/submit", true},
		{"printfile", "usr/local/bin/printfile", true},
		{"Firefox ESR", "usr/bin/firefox-esr", true},
		{"GCC 14", "usr/bin/gcc-14", false},
		{"G++ 14", "usr/bin/g++-14", false},
		{"Java", "usr/bin/javac", false},
		{"Python 3", "usr/bin/python3", false},
		{"VS Code", "usr/bin/code", false},
		{"CLion", "usr/bin/clion", false},
		{"IntelliJ IDEA", "usr/bin/intellij-idea-community", false},
		{"PyCharm", "usr/bin/pycharm-community", false},
		{"Code::Blocks", "usr/bin/codeblocks", false},
	} {
		ok := t.installed(program.path)
		if !ok && program.name == "VS Code" {
			// The ICPC 2026 ISO ships a group-writable shell wrapper at
			// /usr/bin/code. Check the installed desktop binary directly
			// without relaxing executable ownership or permissions.
			program.path = "usr/share/code/code"
			ok = t.installed(program.path)
		}
		if program.name == "submit" || program.name == "printfile" {
			ok = ok && links
		}
		check(program.name, ok, "/"+program.path, program.critical)
	}
	clockCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	sync, err := exec(clockCtx, "/usr/bin/timedatectl", "show", "--property=NTPSynchronized", "--value")
	check("时钟同步", err == nil && sync == "yes", time.Now().UTC().Format(time.RFC3339), false)
	return out, essential
}
