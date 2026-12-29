package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

const configName = "submit-server.json"

var agentCommands = [...]string{"submit", "hcb-agent", "printfile"}

type config struct {
	Server              string `json:"server"`
	Tid                 string `json:"tid,omitempty"`
	SiteID              string `json:"siteId,omitempty"`
	Room                bool   `json:"room,omitempty"`
	TrustedLAN          bool   `json:"trustedLAN,omitempty"`
	LegacyPrintCommands bool   `json:"printCommands,omitempty"`
}

func configuredServer(explicit string) (string, error) {
	if explicit != "" {
		return serverURL(explicit)
	}
	if env := os.Getenv("HYDRO_SUBMIT_SERVER"); env != "" {
		return serverURL(env)
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(exe), configName))
	if err != nil {
		return "", fmt.Errorf("未找到服务器配置，请解压比赛提供的完整安装包，或用 --server 指定地址：%w", err)
	}
	var cfg config
	if err = json.Unmarshal(raw, &cfg); err != nil {
		return "", err
	}
	return serverURL(cfg.Server)
}

func writableDir(dir string) bool {
	if !filepath.IsAbs(dir) {
		return false
	}
	tmp, err := os.CreateTemp(dir, ".submit-write-*")
	if err != nil {
		return false
	}
	tmp.Close()
	os.Remove(tmp.Name())
	return true
}

func inPath(dir string) bool {
	for _, p := range filepath.SplitList(os.Getenv("PATH")) {
		if runtime.GOOS == "windows" {
			if strings.EqualFold(filepath.Clean(dir), filepath.Clean(p)) {
				return true
			}
		} else if filepath.Clean(dir) == filepath.Clean(p) {
			return true
		}
	}
	return false
}

func installDirectory(requested string) (string, error) {
	if requested != "" {
		return filepath.Abs(requested)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	userBin := filepath.Join(home, ".local", "bin")
	if runtime.GOOS == "windows" {
		local := os.Getenv("LOCALAPPDATA")
		if local == "" {
			local = filepath.Join(home, "AppData", "Local")
		}
		userBin = filepath.Join(local, "Hydro", "bin")
	}
	candidates := []string{userBin}
	if runtime.GOOS != "windows" {
		candidates = append(candidates, "/usr/local/bin", "/opt/homebrew/bin")
	}
	// Also honor a writable bin supplied by the venue on PATH (e.g. /opt/contest/bin).
	for _, p := range filepath.SplitList(os.Getenv("PATH")) {
		clean := filepath.Clean(p)
		if filepath.IsAbs(clean) && filepath.Base(clean) == "bin" && clean != "/bin" && clean != "/usr/bin" && clean != filepath.Join(runtime.GOROOT(), "bin") {
			candidates = append(candidates, p)
		}
	}
	for _, p := range candidates {
		if inPath(p) && writableDir(p) {
			return p, nil
		}
	}
	return userBin, nil
}

func addUserPath(dir string) error {
	if inPath(dir) {
		return nil
	}
	if runtime.GOOS == "windows" {
		// Fixed PowerShell code; the chosen directory is passed as data (it may contain quotes).
		const command = `$d=$env:HYDRO_SUBMIT_BINDIR;$p=[Environment]::GetEnvironmentVariable('Path','User');if(($p -split ';') -notcontains $d){[Environment]::SetEnvironmentVariable('Path',(($p+';'+$d).Trim(';')),'User')}`
		cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command)
		cmd.Env = append(os.Environ(), "HYDRO_SUBMIT_BINDIR="+dir)
		return cmd.Run()
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	// Quote a shell literal for login profiles. Fish gets its native configuration syntax.
	quoted := "'" + strings.ReplaceAll(dir, "'", "'\"'\"'") + "'"
	profile := ".profile"
	line := "export PATH=" + quoted + ":\"$PATH\""
	switch filepath.Base(os.Getenv("SHELL")) {
	case "zsh":
		profile = ".zshrc"
	case "bash":
		profile = ".bashrc"
	case "fish":
		profile = filepath.Join(".config", "fish", "conf.d", "hydro-submit.fish")
		fishQuoted := "'" + strings.NewReplacer("\\", "\\\\", "'", "\\'").Replace(dir) + "'"
		line = "fish_add_path " + fishQuoted
	}
	filename := filepath.Join(home, profile)
	if err := os.MkdirAll(filepath.Dir(filename), 0755); err != nil {
		return err
	}
	existing, err := os.ReadFile(filename)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	for _, old := range strings.Split(string(existing), "\n") {
		if old == line {
			return nil
		}
	}
	file, err := os.OpenFile(filename, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0644)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(file, "\n%s\n", line)
	closeErr := file.Close()
	if err != nil {
		return err
	}
	return closeErr
}

func atomicCopy(target string, src io.Reader, mode os.FileMode) error {
	tmp, err := os.CreateTemp(filepath.Dir(target), ".submit-install-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err = io.Copy(tmp, src); err == nil {
		err = tmp.Chmod(mode)
	}
	closeErr := tmp.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(tmp.Name(), target)
}

func install(base, requested string, out io.Writer) error {
	dir, err := installDirectory(requested)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	source, err := os.Executable()
	if err != nil {
		return err
	}
	suffix := ""
	if runtime.GOOS == "windows" {
		suffix = ".exe"
	}
	configFile := filepath.Join(dir, configName)
	current, err := os.Stat(source)
	if err != nil {
		return err
	}
	executable, err := os.ReadFile(source)
	if err != nil {
		return err
	}
	var prior config
	raw, err := os.ReadFile(configFile)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	knownInstall := json.Unmarshal(raw, &prior) == nil && prior.Server != ""
	var updates []string
	installedAgent := filepath.Join(dir, "hcb-agent"+suffix)
	for _, name := range agentCommands {
		target := filepath.Join(dir, name+suffix)
		dest, err := os.Lstat(target)
		if os.IsNotExist(err) {
			updates = append(updates, target)
			continue
		}
		if err != nil {
			return err
		}
		if dest.Mode().IsRegular() && os.SameFile(current, dest) {
			continue
		}
		if dest.Mode().IsRegular() && dest.Size() == current.Size() {
			binary, err := os.ReadFile(target)
			if err == nil && bytes.Equal(executable, binary) {
				continue
			}
		}
		if !dest.Mode().IsRegular() || !knownInstall || (name == "printfile" && !sameRoomCommand(installedAgent, target)) {
			return fmt.Errorf("安装目录已有同名程序 %s，请用 --dir 选择其他目录", target)
		}
		updates = append(updates, target)
	}
	// The legacy installer copied the Agent under both names. Check ownership
	// against the previous binary before replacing it. Never touch system print.
	if knownInstall && prior.LegacyPrintCommands {
		for _, name := range []string{"print", "hcb-print"} {
			old := filepath.Join(dir, name+suffix)
			if sameRoomCommand(installedAgent, old) {
				if err := os.Remove(old); err != nil {
					return fmt.Errorf("清理旧打印命令 %s 失败：%w", old, err)
				}
			}
		}
	}
	for _, target := range updates {
		if err := atomicCopy(target, bytes.NewReader(executable), 0755); err != nil {
			return err
		}
	}
	cfg := installedConfig()
	installedBase, _ := serverURL(cfg.Server)
	raw, err = json.Marshal(config{Server: base, Tid: cfg.Tid, SiteID: cfg.SiteID, Room: cfg.Room,
		TrustedLAN: cfg.TrustedLAN && installedBase == base})
	if err != nil {
		return err
	}
	if err := atomicCopy(configFile, strings.NewReader(string(raw)+"\n"), 0644); err != nil {
		return err
	}
	if err := addUserPath(dir); err != nil {
		return fmt.Errorf("HCB Agent、submit 与 printfile 已安装到 %s，添加到 PATH 失败：%w", dir, err)
	}
	fmt.Fprintf(out, "HCB Agent、submit 与 printfile 已安装到 %s\n服务器：%s\n", dir, base)
	if !inPath(dir) {
		fmt.Fprintln(out, "请重新打开终端。")
	}
	fmt.Fprintln(out, "配机前运行 hcb-agent doctor，离线检查比赛配置、浏览器和终端命令。")
	printCommand := filepath.Join(dir, "printfile"+suffix)
	if runtime.GOOS == "windows" {
		fmt.Fprintln(out, "在 PowerShell 中用 Get-Command printfile -All 核对命令，在 cmd 中用 where printfile 核对命令。")
		fmt.Fprintf(out, "也可在 PowerShell 中运行 & '%s'，在 cmd 中运行 \"%s\"。\n",
			strings.ReplaceAll(printCommand, "'", "''"), printCommand)
	} else {
		fmt.Fprintln(out, "用 type -a printfile 核对命令。")
		fmt.Fprintf(out, "比赛打印的完整路径为 '%s'。\n", strings.ReplaceAll(printCommand, "'", "'\"'\"'"))
	}
	return nil
}
