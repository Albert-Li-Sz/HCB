package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"hcb/deploy/internal/model"
	"hcb/deploy/internal/pxe"
)

type fixture struct {
	t     *testing.T
	s     *Server
	h     http.Handler
	cfg   Config
	now   atomic.Int64
	admin string
	scope model.Scope
}
type record map[string]any

const imageContent = "ordinary test data; not an installation medium"

func writeFile(t *testing.T, file string, data []byte) {
	t.Helper()
	if err := os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
}
func makeFixture(t *testing.T) *fixture {
	t.Helper()
	root := t.TempDir()
	f := &fixture{t: t, scope: model.Scope{Server: "http://hcb/d/campus", Tid: "0123456789abcdef01234567", SiteID: "east"},
		cfg: Config{Data: filepath.Join(root, "db"), BootDir: root, BaseURL: "http://10.20.0.2:8090", TrustedLAN: true, Images: []string{filepath.Join(root, "lesson.iso")}}}
	if err := Init(f.cfg.Data); err != nil {
		t.Fatal(err)
	}
	f.now.Store(time.Now().UnixMilli())
	var err error
	if f.admin, err = AdminToken(f.cfg.Data); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(root, "vmlinuz"), []byte("kernel"))
	writeFile(t, filepath.Join(root, "initrd"), []byte("initrd"))
	writeFile(t, f.cfg.Images[0], []byte(imageContent))
	b, _ := json.Marshal(pxe.Metadata{KernelSHA256: fingerprint("kernel"), InitrdSHA256: fingerprint("initrd"), Size: int64(len(imageContent)), SHA256: fingerprint(imageContent)})
	writeFile(t, filepath.Join(root, "boot.json"), b)
	f.start()
	t.Cleanup(func() {
		if err := f.s.Close(); err != nil {
			t.Error(err)
		}
	})
	return f
}
func (f *fixture) start() {
	f.t.Helper()
	s, err := New(context.Background(), f.cfg)
	if err != nil {
		f.t.Fatal(err)
	}
	s.mu.Lock()
	s.now = f.now.Load
	s.mu.Unlock()
	f.s = s
	f.h = s.Handler()
}
func (f *fixture) advance(d time.Duration) {
	f.now.Add(d.Milliseconds())
	f.s.mu.Lock()
	defer f.s.mu.Unlock()
	f.s.tick()
}
func (f *fixture) restart() {
	f.t.Helper()
	if err := f.s.Close(); err != nil {
		f.t.Fatal(err)
	}
	f.start()
}
func (f *fixture) request(path, secret string, body any, edit ...func(*http.Request)) *httptest.ResponseRecorder {
	method := "GET"
	var raw []byte
	if body != nil {
		method = "POST"
		raw, _ = json.Marshal(body)
	}
	r := httptest.NewRequest(method, path, bytes.NewReader(raw))
	if secret != "" {
		r.Header.Set("Authorization", "Bearer "+secret)
	}
	r.Header.Set("Content-Type", "application/json")
	r.RemoteAddr = "10.20.0.100:4300"
	for _, fn := range edit {
		fn(r)
	}
	w := httptest.NewRecorder()
	f.h.ServeHTTP(w, r)
	return w
}
func (f *fixture) call(path, secret string, in, out any, want int, edit ...func(*http.Request)) *httptest.ResponseRecorder {
	f.t.Helper()
	w := f.request(path, secret, in, edit...)
	if w.Code != want {
		var detail struct{ Error string }
		_ = json.Unmarshal(w.Body.Bytes(), &detail)
		f.t.Fatalf("%s: expected %d, received %d (%s)", path, want, w.Code, detail.Error)
	}
	if out != nil {
		if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
			f.t.Fatalf("%s: %v", path, err)
		}
	}
	return w
}
func (f *fixture) dashboard() model.Dashboard {
	f.t.Helper()
	var d model.Dashboard
	f.call("/v1/admin/state", f.admin, nil, &d, 200)
	return d
}
func inventory(n int) model.Inventory {
	return model.Inventory{MAC: fmt.Sprintf("02:48:43:42:%02x:%02x", n/256, n%256), CPU: "Demo PC", Firmware: "UEFI", RAM: 16 << 30, Serial: fmt.Sprintf("CASE-%d", n), UUID: fmt.Sprintf("32100000-0000-0000-0000-%012d", n), NIC: "enp0s3",
		Disks: []model.Disk{{Name: "/dev/vda", Serial: fmt.Sprintf("DISK-%03d", n), Size: 64 << 30, Sector: 512, Model: "Test drive"}}}
}

type device struct {
	id, token string
	inv       model.Inventory
}

func (d device) path(suffix string) string { return "/v1/boot/" + d.id + "/" + suffix }
func (f *fixture) register(n int) device {
	f.t.Helper()
	inv := inventory(n)
	d := device{machineID(inv.MAC), key(32), inv}
	var p model.Plan
	f.call("/v1/boot/register", d.token, inv, &p, 200)
	if p.MachineID != d.id || p.State != "pending" || p.MAC != inv.MAC || p.Claim != "" || p.Image.URL != "" {
		f.t.Fatal("unexpected registration response")
	}
	return d
}
func (f *fixture) spec(mode string) model.BatchSpec {
	p := model.Pool{Mode: mode, HostPrefix: "HCB-A"}
	if mode != "keep" && mode != "dhcp" {
		p.Start, p.End, p.Prefix = "10.20.4.1", "10.20.7.240", 21
		p.Gateway = "10.20.0.1"
		p.DNS = []string{"10.20.0.3"}
		p.HostIP = "10.20.0.3"
	}
	return model.BatchSpec{Scope: f.scope, Name: "东馆 A 区", Area: "A", ImageID: fingerprint(imageContent), Pool: p}
}
func (f *fixture) batch(mode string) model.Batch {
	f.t.Helper()
	var b model.Batch
	f.call("/v1/admin/batches", f.admin, f.spec(mode), &b, 200)
	if b.State != "draft" || !idFormat.MatchString(b.ID) {
		f.t.Fatal("invalid batch")
	}
	return b
}
func (f *fixture) selected(batch string, devices ...device) selection {
	f.t.Helper()
	out := selection{BatchID: batch}
	m := map[string]model.Machine{}
	for _, row := range f.dashboard().Machines {
		m[row.MachineID] = row
	}
	for _, d := range devices {
		out.Targets = append(out.Targets, model.Selection{MachineID: d.id, Revision: m[d.id].Revision, Disk: d.inv.Disks[0]})
	}
	return out
}
func (f *fixture) stage(b model.Batch, ds ...device) {
	f.t.Helper()
	f.call("/v1/admin/stage", f.admin, f.selected(b.ID, ds...), nil, 200)
}
func (f *fixture) action(b model.Batch, action string, want int, ds ...device) {
	f.t.Helper()
	v := batchAction{Action: action, selection: f.selected(b.ID, ds...)}
	if action == "start" {
		v.Confirm = fmt.Sprintf("ERASE %d", len(ds))
	}
	f.call("/v1/admin/action", f.admin, v, nil, want)
}
func (f *fixture) device(d device, action string, want int) {
	f.t.Helper()
	sel := f.selected("", d).Targets[0]
	f.call("/v1/admin/"+action, f.admin, deviceAction{MachineID: d.id, Revision: sel.Revision, Confirm: strings.ToUpper(action) + " " + d.id}, nil, want)
}
func (f *fixture) plan(d device) model.Plan {
	f.t.Helper()
	var p model.Plan
	f.call(d.path("plan"), d.token, nil, &p, 200)
	if p.Token != "" || p.Credential != "" {
		f.t.Fatal("plan exposed post-install credentials")
	}
	return p
}
func claimFor(p model.Plan) model.Claim {
	return model.Claim{BatchID: p.BatchID, Claim: p.Claim, Disk: p.Disk, SHA256: p.Image.SHA256}
}
func (f *fixture) claim(d device) model.Plan {
	f.t.Helper()
	var p model.Plan
	f.call(d.path("claim"), d.token, claimFor(f.plan(d)), &p, 200)
	if p.State != "installing" || p.Claim != "" || len(p.Credential) != 64 {
		f.t.Fatal("invalid claim response")
	}
	return p
}
func (f *fixture) pair() string {
	f.t.Helper()
	var p struct{ Token string }
	f.call("/v1/admin/pair", f.admin, pairRequest{Scope: f.scope, Minutes: 30}, &p, 200)
	return p.Token
}
func (f *fixture) enrollment(b model.Batch, ds ...device) model.Enroll {
	v := model.Enroll{Scope: b.Scope, PairArea: b.Area, DeployBatchID: b.ID, BatchID: key(12), Revisions: map[string]int64{}, ExpiresAt: f.now.Load() + 30*60*1000}
	for _, sel := range f.selected(b.ID, ds...).Targets {
		v.Tokens = append(v.Tokens, model.Invitation{MachineID: sel.MachineID, Token: key(32)})
		v.Revisions[sel.MachineID] = sel.Revision
	}
	return v
}
func deskPath(scope model.Scope) string {
	return "/v1/desk/machines?" + url.Values{"server": {scope.Server}, "tid": {scope.Tid}, "siteId": {scope.SiteID}}.Encode()
}

func TestBootRegistrationAndScope(t *testing.T) {
	f := makeFixture(t)
	inv := inventory(1)
	ipxe := "/pxe/boot.ipxe?mac=" + inv.MAC
	if !strings.Contains(f.call(ipxe, "", nil, nil, 200).Body.String(), "kernel ") {
		t.Fatal("first discovery blocked")
	}
	d := f.register(1)
	f.call("/v1/boot/register", d.token, d.inv, nil, 200)
	f.call("/v1/boot/register", key(32), d.inv, nil, 409)
	inv.CPU = "changed"
	f.call("/v1/boot/register", d.token, inv, nil, 409)
	inv.MAC = inventory(2).MAC
	f.call("/v1/boot/register", key(32), inv, nil, 409)
	if f.call(ipxe, "", nil, nil, 200).Body.String() != "#!ipxe\nexit\n" {
		t.Fatal("duplicate network boot")
	}
	for _, p := range []string{"image", "plan"} {
		f.call(d.path(p), key(32), nil, nil, 401)
	}
	f.call(d.path("image"), d.token, nil, nil, 409)
	f.call(d.path("claim"), d.token, model.Claim{}, nil, 409)
	desk := f.pair()
	f.call("/v1/admin/state", desk, nil, nil, 401)
	f.call("/v1/admin/export", d.token, nil, nil, 401)
	f.call(deskPath(f.scope), f.admin, nil, nil, 401)
	scope := f.scope
	scope.SiteID = "west"
	f.call(deskPath(scope), desk, nil, nil, 403)
	f.call("/v1/boot/register", desk, inventory(2), nil, 403)
	f.call("/v1/boot/register", f.admin, inventory(2), nil, 403)
	var summary model.Summary
	f.call(deskPath(f.scope), desk, nil, &summary, 200)
	if len(summary.Machines) != 0 {
		t.Fatal("pending machines must not be disclosed to a desk")
	}
	b := f.batch("dhcp")
	f.stage(b, d)
	if p := f.plan(d); p.State != "pending" || p.BatchID != "" {
		t.Fatal("staged draft leaked to boot client")
	}
	f.call(deskPath(f.scope), desk, nil, &summary, 200)
	if len(summary.Machines) != 1 || summary.Machines[0].MachineID != d.id {
		t.Fatal("missing scoped machine")
	}
	f.call("/v1/admin/unpair", f.admin, removeKey{ID: f.dashboard().Pairings[0].ID}, nil, 204)
	f.call(deskPath(f.scope), desk, nil, nil, 401)
	f.device(d, "reset", 409)
	f.action(b, "cancel", 204)
	f.device(d, "reset", 204)
	f.call(d.path("plan"), d.token, nil, nil, 401)
	if !strings.Contains(f.call(ipxe, "", nil, nil, 200).Body.String(), "kernel ") {
		t.Fatal("reset did not allow re-registration")
	}
	_ = f.register(1)
}

func TestOperatorConfirmationAndReinstall(t *testing.T) {
	f := makeFixture(t)
	a, b := f.register(8), f.register(2)
	batch := f.batch("sequential")
	stage := f.selected(batch.ID, b, a)
	original := stage.Targets[1].Disk
	stage.Targets[1].Disk.Serial = "WRONG"
	f.call("/v1/admin/stage", f.admin, stage, nil, 409)
	stage.Targets[1].Disk = original
	var out model.Summary
	f.call("/v1/admin/preview", f.admin, stage, &out, 200)
	if len(out.Machines) != 2 || out.Machines[0].MachineID != a.id || out.Machines[0].Network.Address != "10.20.4.1/21" || out.Machines[1].Network.Address != "10.20.4.2/21" {
		t.Fatal("preview did not use initial registration order")
	}
	if f.dashboard().Machines[0].State != "pending" {
		t.Fatal("preview wrote reservations")
	}
	f.call("/v1/admin/stage", f.admin, stage, nil, 200)
	f.call("/v1/admin/stage", f.admin, stage, nil, 409)
	f.call("/v1/admin/action", f.admin, batchAction{Action: "start", Confirm: "ERASE 2", selection: stage}, nil, 409)
	f.action(batch, "start", 409, a)
	f.action(batch, "start", 409, b, b)
	f.call("/v1/admin/action", f.admin, batchAction{Action: "start", Confirm: "ERASE 1", selection: f.selected(batch.ID, a, b)}, nil, 409)
	f.action(batch, "start", 204, b, a)
	approved := f.plan(a)
	if approved.State != "approved" || approved.Claim == "" || approved.Network.Address != "10.20.4.1/21" || approved.Image.URL != f.cfg.BaseURL+a.path("image") {
		t.Fatal("incorrect approved plan")
	}
	for _, phase := range []string{"repair", "unicast"} {
		f.call(a.path("report"), a.token, model.Report{BatchID: batch.ID, Phase: phase}, nil, 204)
		if f.dashboard().Machines[0].Report.Phase != "unicast" {
			t.Fatal("HTTP-only downloads must not look like multicast packet loss")
		}
	}
	for _, change := range []func(c *model.Claim){func(c *model.Claim) { c.Disk.Size++ }, func(c *model.Claim) { c.Disk.Serial = "WRONG" }, func(c *model.Claim) { c.Claim = key(32) }, func(c *model.Claim) { c.SHA256 = key(32) }} {
		c := claimFor(approved)
		change(&c)
		f.call(a.path("claim"), a.token, c, nil, 409)
	}
	f.action(batch, "pause", 204)
	if f.plan(a).State != "paused" {
		t.Fatal("missing pause")
	}
	f.call(a.path("image"), a.token, nil, nil, 409)
	f.call(a.path("claim"), a.token, claimFor(approved), nil, 409)
	f.action(batch, "resume", 204)
	body := f.call(a.path("image"), a.token, nil, nil, 206, func(r *http.Request) { r.Header.Set("Range", "bytes=8-14") })
	if body.Body.String() != imageContent[8:15] {
		t.Fatal("incorrect HTTP repair range")
	}
	f.call(a.path("image"), a.token, nil, nil, 416, func(r *http.Request) { r.Header.Set("Range", "bytes=8-14,16-17") })
	installed := f.claim(a)
	f.call(a.path("claim"), a.token, claimFor(approved), nil, 409)
	f.call(a.path("image"), a.token, nil, nil, 409)
	f.device(a, "reset", 409)
	f.device(a, "release", 409)
	f.action(batch, "cancel", 204)
	if f.plan(b).State != "cancelled" {
		t.Fatal("unclaimed machine still authorized")
	}
	f.call(a.path("report"), a.token, model.Report{BatchID: batch.ID, Phase: "rebooting"}, nil, 204)
	report := model.Report{BatchID: batch.ID, Phase: "ready", IP: "10.20.4.1"}
	f.call(a.path("report"), a.token, report, nil, 403)
	f.call(a.path("report"), installed.Credential, report, nil, 204)
	f.call(a.path("report"), installed.Credential, report, nil, 204)
	f.restart()
	if f.dashboard().Machines[0].State != "done" || f.s.canBoot(a.inv.MAC) {
		t.Fatal("lost protection on restart")
	}
	f.device(a, "reset", 204)
	f.call(a.path("report"), installed.Credential, report, nil, 401)
	a = f.register(8)
	next := f.batch("sequential")
	f.stage(next, a)
	got := f.dashboard().Machines[0]
	if got.Order != 1 || got.Network.Address != approved.Network.Address || got.Hostname != approved.Hostname {
		t.Fatal("reset lost stable network reservation")
	}
}
