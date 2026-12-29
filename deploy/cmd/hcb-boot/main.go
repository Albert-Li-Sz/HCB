// hcb-boot prepares a network boot overlay. Its other commands run only in
// the matching HCB initramfs or the live installer, never on the controller.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"runtime"
	"strings"

	"hcb/deploy/internal/pxe"
)

const (
	runDir  = "/run/hcb"
	toolDir = "/opt/hcb-boot"
	usage   = "usage: hcb-boot prepare --iso IMAGE.iso --dir NEW_DIR --boot hcb-boot --provision hcb-provision --agent hcb-agent --installer install-contest-agent.py [--ca PUBLIC.pem]"
)

func main() {
	if err := run(context.Background(), os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "HCB Deploy:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New(usage)
	}
	switch args[0] {
	case "prepare":
		flags := flag.NewFlagSet("prepare", flag.ContinueOnError)
		var o pxe.PrepareOptions
		flags.StringVar(&o.ISO, "iso", "", "read-only ICPC Ubuntu amd64 ISO")
		flags.StringVar(&o.Dir, "dir", "", "new output directory")
		flags.StringVar(&o.Boot, "boot", "", "static Linux amd64 hcb-boot")
		flags.StringVar(&o.Provision, "provision", "", "static Linux amd64 hcb-provision")
		flags.StringVar(&o.Agent, "agent", "", "static Linux amd64 HCB Agent")
		flags.StringVar(&o.Installer, "installer", "", "scripts/install-contest-agent.py")
		flags.StringVar(&o.CA, "ca", "", "public CA bundle for the HTTPS deployment service only")
		if err := flags.Parse(args[1:]); err != nil {
			if errors.Is(err, flag.ErrHelp) {
				return nil
			}
			return err
		}
		if flags.NArg() != 0 {
			return errors.New(usage)
		}
		meta, err := pxe.Prepare(ctx, o)
		if err != nil {
			return err
		}
		fmt.Printf("HCB boot assets prepared in %s\nSource ISO  %d bytes  SHA-256 %s\n", o.Dir, meta.Size, meta.SHA256)
		return nil
	case "fetch", "claim", "finish", "failed":
		if len(args) != 1 || runtime.GOOS != "linux" || runtime.GOARCH != "amd64" || os.Geteuid() != 0 {
			return errors.New("requires an HCB amd64 network boot session")
		}
		cmdline, err := os.ReadFile("/proc/cmdline")
		if err != nil {
			return err
		}
		origin, mac, err := bootArgs(string(cmdline))
		if err != nil {
			return err
		}
		if err := checkRunDir(); err != nil {
			return err
		}
		return execute(ctx, args[0], origin, mac)
	case "--help", "-h", "help":
		fmt.Println(usage)
		return nil
	default:
		return errors.New(usage)
	}
}

func bootArgs(line string) (string, string, error) {
	args := map[string]string{}
	for _, word := range strings.Fields(line) {
		name, val, _ := strings.Cut(word, "=")
		switch name {
		case "BOOTIF", "hcb_url", "boot", "netboot", "autoinstall", "subiquity.autoinstallpath":
			if _, dup := args[name]; dup {
				return "", "", errors.New("duplicate HCB boot option")
			}
			args[name] = val
		}
	}
	_, auto := args["autoinstall"]
	if !auto || args["autoinstall"] != "" || args["boot"] != "hcb" || args["netboot"] != "hcb" ||
		args["subiquity.autoinstallpath"] != runDir+"/autoinstall.yaml" || !strings.HasPrefix(args["BOOTIF"], "01-") {
		return "", "", errors.New("missing HCB initramfs options")
	}
	origin := args["hcb_url"]
	if err := pxe.ValidateOrigin(origin); err != nil {
		return "", "", err
	}
	mac, err := pxe.MAC(strings.TrimPrefix(args["BOOTIF"], "01-"))
	return origin, mac, err
}

func checkRunDir() error {
	info, err := os.Lstat(runDir)
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0700 {
		return errors.New("missing private HCB runtime directory")
	}
	// Never stage an image on a workstation disk, even if a mount failed.
	data, err := os.ReadFile("/proc/self/mounts")
	if err != nil {
		return err
	}
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 3 && fields[1] == runDir+"/cache" && fields[2] == "tmpfs" {
			return nil
		}
	}
	return errors.New("HCB cache must be on a dedicated tmpfs")
}
