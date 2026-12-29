package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"testing"
	"time"
)

// TestDeployChain is a pipe-only bridge for test/deploy-chain.cjs. The waiting
// window is inert. It never launches a browser, switches a network or opens a
// contest desktop. Only a disposable Hydro profile on IPv4 loopback is allowed.
func TestDeployChain(t *testing.T) {
	if os.Getenv("HCB_DEPLOY_CHAIN_AGENT") != "1" {
		t.Skip("run through the isolated Hydro Deploy chain trial")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	input := json.NewDecoder(io.LimitReader(os.Stdin, 8192))
	loopback := regexp.MustCompile(`^http://127\.0\.0\.1:[0-9]{1,5}/d/trial$`)
	boot := func(machine string) (*roomController, deployGrant) {
		t.Helper()
		var raw json.RawMessage
		var grant deployGrant
		if input.Decode(&raw) != nil || json.Unmarshal(raw, &grant) != nil ||
			!loopback.MatchString(grant.Server) || grant.MachineID != machine || grant.SiteID != "main" {
			t.Fatal("invalid isolated grant")
		}
		dir := t.TempDir()
		path := filepath.Join(dir, "deploy.json")
		if os.Chmod(dir, 0700) != nil || os.WriteFile(path, raw, 0600) != nil {
			t.Fatal("cannot prepare test profile")
		}
		key, err := roomIdentity(filepath.Join(dir, "room.key"))
		if err != nil {
			t.Fatal("cannot create isolated room identity")
		}
		c := &roomController{
			remote:  roomRemote{api: newClient(grant.Server), key: key, tid: grant.Tid, siteID: grant.SiteID, host: "trial"},
			proofs:  roomProofFiles{proof: filepath.Join(dir, "proof"), marker: filepath.Join(dir, "marker"), tid: roomOwner(grant.Tid, grant.SiteID)},
			waiting: fakeWindow(), out: io.Discard, snapshot: roomView{State: "pending"},
		}
		c.enrollment = loadRoomEnrollment(path, c.remote)
		if c.enrollment.grant == nil {
			t.Fatal("Agent rejected installer handoff")
		}
		c.poll(ctx)
		if _, err = os.Stat(path); !os.IsNotExist(err) || !c.registered || !c.view().Online {
			t.Fatal("registration did not finish and retire the grant")
		}
		return c, grant
	}
	c, grant := boot("PC-024843420001")
	if view := c.view(); view.State != "unbound" || !view.CanBind || view.PairArea != "A" {
		t.Fatal("unexpected initial authorization")
	}
	receipt, err := c.remote.requestWithGrant(ctx, "register", "", "", roomLaunchReport{}, &grant)
	if err != nil || !receipt.Enrolled || receipt.MachineID != grant.MachineID || receipt.ID != c.view().ID {
		t.Fatal("lost acknowledgement could not be retried on the original Agent")
	}
	other := c.remote
	other.key, err = newRoomSecret()
	if err != nil {
		t.Fatal("cannot create second local identity")
	}
	var denied roomServerError
	_, err = other.requestWithGrant(ctx, "register", "", "", roomLaunchReport{}, &grant)
	if !errors.As(err, &denied) || denied.status != http.StatusForbidden {
		t.Fatal("a different installation could reuse a consumed grant")
	}
	if _, err = c.bind(ctx, "B-01", ""); !errors.As(err, &denied) || denied.status != http.StatusForbidden {
		t.Fatal("wrong area was not rejected")
	}
	if view, err := c.bind(ctx, "A1", ""); err != nil || view.State != "waiting" || view.Seat != "A-01" {
		t.Fatal("Agent seat confirmation failed")
	}
	c.poll(ctx)
	if view := c.view(); !view.Online || view.State != "waiting" || view.Seat != "A-01" || !roomSecretPattern.MatchString(c.binding) {
		t.Fatal("status did not confirm a bound desk")
	}
	// Only a synchronization marker crosses the pipe. The parent withdraws
	// both the unused grants and this approved Agent before sending the next.
	fmt.Fprintln(os.Stdout, "HCB_CHAIN_BOUND")
	pending, _ := boot("PC-024843420002")
	if view := pending.view(); view.State != "pending" || view.Deployment != "manual" || view.CanBind {
		t.Fatal("withdrawn grant did not fall back to manual approval")
	}
	c.poll(ctx)
	if view := c.view(); !view.Online || view.State != "revoked" || view.Seat != "" || view.CanBind {
		t.Fatal("Desktop revocation did not reach the active Agent")
	}
	fmt.Fprintln(os.Stdout, "HCB_CHAIN_REVOKED")
}
