package provision

import (
	"strings"
	"testing"
)

func TestLateCommandMediaMount(t *testing.T) {
	const root = "30 20 253:2 / /target rw,relatime - ext4 /dev/vda2 rw\n"
	const iso = "31 20 7:1 / /cdrom ro,relatime shared:12 - iso9660 /dev/loop1 ro\n"
	const bind = "32 30 7:1 / /target/cdrom ro,relatime - iso9660 /dev/loop1 ro\n"
	for _, table := range []string{root, root + iso, iso + root + bind, root + bind + iso} {
		if err := checkMountTable(strings.NewReader(table), "/target", false); err != nil {
			t.Fatal(err)
		}
	}
	for _, table := range []string{
		root + bind, root + iso + bind + bind,
		root + iso + strings.Replace(bind, "7:1", "7:11", 1),
		root + iso + strings.Replace(bind, "ro,relatime", "rw,relatime", 1),
		root + iso + strings.Replace(bind, " / /target", " /subdir /target", 1),
		root + iso + strings.Replace(bind, "iso9660", "ext4", 1),
		root + iso + strings.Replace(bind, "/target/cdrom", "/target/etc", 1),
		root + iso + bind + strings.Replace(bind, "/target/cdrom", "/target/cdrom/sub", 1),
		root + strings.Replace(iso, "ro,relatime", "rw,relatime", 1) + bind,
	} {
		if checkMountTable(strings.NewReader(table), "/target", false) == nil {
			t.Fatalf("accepted unexpected mount:\n%s", table)
		}
	}
	if checkMountTable(strings.NewReader(root+iso+bind), "/target", true) == nil {
		t.Fatal("accepted nested installation media while sealing")
	}
}
