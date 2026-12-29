package pxe

import (
	"bytes"
	"fmt"
	"net/url"
	"strings"
	"testing"
)

// Keep the original per-request parser and formatter as a test-only
// baseline. Compare the entire script before timing this path.
func legacyBootScript(cfg Config, raw string) string {
	if cfg.CanBoot == nil {
		return localBoot
	}
	if raw == "" {
		return "#!ipxe\nchain --replace " + cfg.BaseURL + "/pxe/boot.ipxe?mac=${netX/mac:hexhyp} || exit\n"
	}
	q, err := url.ParseQuery(raw)
	if err != nil || len(q) != 1 || len(q["mac"]) != 1 {
		return localBoot
	}
	mac, err := MAC(q.Get("mac"))
	if err != nil || !cfg.CanBoot(mac) {
		return localBoot
	}
	return fmt.Sprintf(`#!ipxe
kernel %s/pxe/vmlinuz initrd=initrd boot=hcb netboot=hcb ip=dhcp BOOTIF=01-%s hcb_url=%s nopersistent noprompt noresume autoinstall subiquity.autoinstallpath=/run/hcb/autoinstall.yaml --- || exit
initrd --name initrd %s/pxe/initrd || exit
boot || exit
`, cfg.BaseURL, strings.ReplaceAll(mac, ":", "-"), cfg.BaseURL, cfg.BaseURL)
}

// Run from deploy with
// go test -run '^$' -bench 'Benchmark.*BootScript' -benchmem -count=6 -cpu=1 ./internal/pxe
func BenchmarkLegacyBootScript(b *testing.B) {
	cfg := fixture(b)
	if bootScript(cfg)("mac=52-54-00-12-34-56") != legacyBootScript(cfg, "mac=52-54-00-12-34-56") {
		b.Fatal("different script")
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if !bytes.HasPrefix([]byte(legacyBootScript(cfg, "mac=52-54-00-12-34-56")), []byte("#!ipxe")) {
			b.Fatal("invalid iPXE")
		}
	}
}
