package fixture_test

import (
	"testing"

	"hcb/deploy/internal/provision"
	"hcb/deploy/internal/provision/testdata/fixture"
)

func TestSyntheticRoot(t *testing.T) {
	root := t.TempDir()
	if err := fixture.Create(root); err != nil {
		t.Fatal(err)
	}
	if err := provision.CheckSeal(root); err != nil {
		t.Fatal(err)
	}
	if err := fixture.Create(root); err == nil {
		t.Fatal("accepted a non-empty fixture directory")
	}
}
