// This file enters the test package only via make-fixture.sh's overlay.
// It cannot create a product image and never opens a physical device.
package clone

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"hcb/deploy/internal/provision"
	sealedfixture "hcb/deploy/internal/provision/testdata/fixture"
)

func TestSyntheticCloneFixture(t *testing.T) {
	out := os.Getenv("HCB_TEST_CLONE")
	if os.Getenv("HCB_PXE_ISOLATED_TEST") != "1" || !filepath.IsAbs(out) || filepath.Ext(out) != ".hcbimg" {
		t.Fatal("use make-fixture.sh in an isolated container")
	}
	root, tmp := t.TempDir(), t.TempDir()
	if err := sealedfixture.Create(root); err != nil {
		t.Fatal(err)
	}
	if err := provision.CheckSeal(root); err != nil {
		t.Fatal(err)
	}

	// Match the QEMU harness's 1 GiB virtual target. Keep the EFI headers
	// synthetic too: this test stops after provisioning and the reboot signal.
	t.Setenv("HCB_EFI_FIXTURES", "")
	l := testLayout()
	l.Root.Size = 900 << 20
	_, esp := bootTree(t, l)
	ctx := context.Background()
	if err := buildRoot(ctx, tmp, root, l); err != nil {
		t.Fatal(err)
	}
	if err := buildESP(ctx, tmp, esp, l); err != nil {
		t.Fatal(err)
	}
	local := filepath.Join(tmp, "fixture.hcbimg")
	m, err := publish(ctx, tmp, local, l, nil)
	if err != nil {
		t.Fatal(err)
	}

	// /out may be on another filesystem. Only export the compressed file.
	src, err := os.Open(local)
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close()
	dst, err := os.OpenFile(out, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		t.Fatal(err)
	}
	_, err = io.Copy(dst, src)
	if err = errors.Join(err, dst.Sync(), dst.Close()); err != nil {
		t.Fatal(err)
	}
	got, err := Inspect(ctx, out, m.SHA256)
	if err != nil || got != m {
		t.Fatalf("fixture verification failed: %v", err)
	}
	t.Logf("HCB_TEST_CLONE=%s bytes=%d sha256=%s disk=%d sector=%d", out, m.Bytes, m.SHA256, m.Size, m.Sector)
}
