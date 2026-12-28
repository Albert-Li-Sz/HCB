package desk

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Albert-Li-Sz/HCB/desktop/internal/labremote"
)

const labContest = "0123456789abcdef01234567"

func TestLabScopeSeparatesSitesInOneContest(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		site := r.URL.Query().Get("siteId")
		if r.URL.Query().Get("view") != "authorization" || site == "" || r.Header.Get("X-HCB-Desktop") != "proof" {
			t.Error("missing site or credential")
		}
		if site == "stale" {
			site = "east"
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"siteId": site, "siteName": "考点 " + site, "operator": 17, "publishedVersion": 1, "siteRevision": 3,
			"permissions": map[string]bool{"manage": true},
		})
	}))
	defer server.Close()
	c := &client{http: server.Client(), base: server.URL + "/d/trial", secret: "proof"}
	t.Cleanup(c.lab.clear)
	run := func(site, action, body string) response {
		return c.run(context.Background(), action, input{Path: labContest, SiteID: site, Body: json.RawMessage(body)})
	}
	if got := run("east&siteId=west", "labScope", ""); got.Code != 400 {
		t.Fatal("invalid site accepted", got)
	}
	if got := run("east", "labScope", ""); got.Error != "" {
		t.Fatal(got.Error)
	}
	east := c.lab.scope
	if got := run("west", "labScope", ""); got.Error != "" || east.ctx.Err() == nil {
		t.Fatal("switch did not clear the previous site", got)
	}
	if got := run("east", "labPickTicket", `{"purpose":"labImport"}`); got.Code != 409 {
		t.Fatal("late action crossed sites", got)
	}
	for _, action := range []string{"labExportCsv", "labExportLabels"} {
		out := run("west", "labPickTicket", `{"purpose":"`+action+`"}`)
		var reply struct{ Ticket string }
		if out.Error != "" || json.Unmarshal(out.Data, &reply) != nil || reply.Ticket == "" {
			t.Fatal("could not get a site-scoped export ticket", out)
		}
		body := json.RawMessage(`{"siteRevision":2,"rows":[{"area":"A","seat":"A-01"}]}`)
		if action == "labExportLabels" {
			body = json.RawMessage(`{"version":1,"siteRevision":2,"rows":[{"area":"A","seat":"A-01"}]}`)
		}
		got := c.run(context.Background(), action, input{
			Path: labContest, SiteID: "west", NativePick: reply.Ticket, NativePath: filepath.Join(t.TempDir(), "old"),
			Body: body,
		})
		if got.Code != 409 {
			t.Fatal("stale roster exported", action, got)
		}
	}
	out := run("west", "labPickTicket", `{"purpose":"labExportLabels"}`)
	var reply struct{ Ticket string }
	if out.Error != "" || json.Unmarshal(out.Data, &reply) != nil || reply.Ticket == "" {
		t.Fatal("could not get a site-scoped export ticket", out)
	}
	path := filepath.Join(t.TempDir(), "west.html")
	got := c.run(context.Background(), "labExportLabels", input{
		Path: labContest, SiteID: "west", NativePick: reply.Ticket, NativePath: path,
		Body: json.RawMessage(`{"title":"校赛","version":1,"siteRevision":3,"rows":[{"area":"A","seat":"A-01"}]}`),
	})
	raw, err := os.ReadFile(path)
	if got.Error != "" || err != nil || !bytes.Contains(raw, []byte("考点 west")) {
		t.Fatal("site name missing from table label", got, err)
	}
	if got := run("stale", "labScope", ""); got.Code != 409 || c.lab.scope != nil {
		t.Fatal("server reply for another site was accepted", got)
	}
}

func simulatedLab(t *testing.T) (*client, *atomic.Pointer[labAuthorization]) {
	t.Helper()
	grant := &atomic.Pointer[labAuthorization]{}
	grant.Store(&labAuthorization{Operator: 17,
		Permissions: labPermissions{Manage: true, Terminal: true, Command: true, Distribute: true, Collect: true},
		Assets:      []labremote.Asset{{ID: "asset1", Host: "machine.example", Port: 22, User: "exam", OS: "linux"}},
	})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Query().Get("view") != "authorization" || r.URL.Path != "/d/trial/contest/"+labContest+"/workstations/lab" ||
			r.Header.Get("X-HCB-Desktop") != "pairing-proof" || r.Header.Get("Cookie") != "" {
			t.Error("lab approval used the wrong scope or authorization")
			w.WriteHeader(403)
			return
		}
		_ = json.NewEncoder(w).Encode(grant.Load())
	}))
	t.Cleanup(server.Close)
	c := &client{http: server.Client(), base: server.URL + "/d/trial", secret: "pairing-proof", lab: labBridge{profile: t.TempDir()}}
	t.Cleanup(c.lab.clear)
	if got := c.run(context.Background(), "labScope", input{Path: labContest}); got.Error != "" {
		t.Fatal(got.Error)
	}
	return c, grant
}

func TestLabRejectsChangedTargetsAndUntrustedTransport(t *testing.T) {
	c, grant := simulatedLab(t)
	ctx := context.Background()
	apply := func(action, body string) response {
		return c.run(ctx, action, input{Path: labContest, Body: json.RawMessage(body)})
	}
	for _, tc := range []struct {
		name string
		body string
		want int
	}{
		{"unknown asset", `{"targets":["other"]}`, 403},
		{"duplicate asset", `{"targets":["asset1","asset1"]}`, 403},
		{"client credentials", `{"targets":["asset1"],"password":"ignored"}`, 400},
		{"endpoint changed", `{"targets":["asset1"],"expectedTargets":[{"id":"asset1","host":"old.example","port":22,"user":"exam","os":"linux"}]}`, 409},
		{"no confirmation", `{"targets":["asset1"]}`, 409},
		{"above concurrency", `{"targets":["asset1"],"concurrency":17}`, 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := apply("labRemoteConnect", tc.body); got.Code != tc.want {
				t.Fatalf("got %+v, expected status %d", got, tc.want)
			}
		})
	}
	changed := *grant.Load()
	changed.Permissions.Terminal = false
	grant.Store(&changed)
	if got := apply("labRemoteConnect", `{"targets":["asset1"]}`); got.Code != 403 {
		t.Fatalf("expected refresh of terminal authorization, got %+v", got)
	}
	c.lab.scope.trusted = false
	if got := apply("labRemoteConnect", `{"targets":["asset1"]}`); got.Code != 403 || !strings.Contains(got.Error, "HTTPS") {
		t.Fatalf("insecure authorization accepted: %+v", got)
	}
	if !labTrustedTransport("https://school.example/d/trial") || !labTrustedTransport("http://[::1]:1234/d/trial") ||
		labTrustedTransport("http://10.1.0.2/d/trial") || labTrustedTransport("http://localhost/d/trial") {
		t.Fatal("remote authorization transport boundary changed")
	}
}

func TestLabFileTicketsAndPermissions(t *testing.T) {
	c, grant := simulatedLab(t)
	ctx := context.Background()
	run := func(action string, in input) response {
		in.Path = labContest
		return c.run(ctx, action, in)
	}
	ticket := func(purpose, mode string) string {
		body, _ := json.Marshal(map[string]string{"purpose": purpose, "mode": mode})
		out := run("labPickTicket", input{Body: body})
		var reply struct{ Ticket string }
		if out.Error != "" || json.Unmarshal(out.Data, &reply) != nil || reply.Ticket == "" {
			t.Fatalf("could not obtain picker ticket: %+v", out)
		}
		return reply.Ticket
	}
	inputPath := filepath.Join(t.TempDir(), "teams.csv")
	if err := os.WriteFile(inputPath, []byte("中文队名,完整座位号\n星河,A-01\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := run("labImport", input{NativePath: inputPath}); got.Code != 409 {
		t.Fatalf("accepted a path without a picker ticket: %+v", got)
	}
	in := input{NativePath: inputPath, NativePick: ticket("labImport", "")}
	selected := run("labImport", in)
	if got := selected; got.Error != "" || !bytes.Contains(got.Data, []byte("星河")) {
		t.Fatalf("did not parse the selected file: %+v", got)
	}
	var workbook struct{ SourceToken string }
	if json.Unmarshal(selected.Data, &workbook) != nil || workbook.SourceToken == "" || bytes.Contains(selected.Data, []byte(inputPath)) {
		t.Fatal("bad file handle")
	}
	mapped := input{Body: json.RawMessage(`{"token":"` + workbook.SourceToken + `","mapping":[{"kind":"team","fields":["school","seat"]}]}`)}
	if got := run("labRemap", mapped); got.Error != "" || !bytes.Contains(got.Data, []byte(`"school":"星河"`)) {
		t.Fatal("could not remap approved file", got.Error)
	}
	if err := os.WriteFile(inputPath, []byte("队名\n其他队\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := run("labRemap", mapped); got.Code != 409 {
		t.Fatal("used modified file", got.Error)
	}
	if got := run("labImport", in); got.Code != 409 {
		t.Fatalf("reused file picker selection: %+v", got)
	}
	labels := filepath.Join(filepath.Dir(inputPath), "labels.html")
	labelWrite := func() response {
		return run("labExportLabels", input{NativePath: labels, NativePick: ticket("labExportLabels", ""),
			Body: json.RawMessage(`{"version":2,"title":"测试赛","rows":[{"area":"A","seat":"A-01","name":"星河","english":"<script>"}]}`)})
	}
	if got := labelWrite(); got.Code != 409 {
		t.Fatal("accepted withdrawn publication")
	}
	latest := *grant.Load()
	latest.PublishedVersion = 2
	grant.Store(&latest)
	if got := labelWrite(); got.Error != "" {
		t.Fatal("could not export published labels", got.Error)
	}
	printed, err := os.ReadFile(labels)
	if err != nil || !bytes.Contains(printed, []byte(">A1</b>")) || !bytes.Contains(printed, []byte("&lt;script&gt;")) || bytes.Contains(printed, []byte("ZgotmplZ")) {
		t.Fatal("invalid printable label", err)
	}
	latest.PublishedVersion = 3
	grant.Store(&latest)
	if got := labelWrite(); got.Code != 409 {
		t.Fatal("accepted superseded label version")
	}
	outputPath := filepath.Join(filepath.Dir(inputPath), "seats.csv")
	in = input{NativePath: outputPath, NativePick: ticket("labExportCsv", ""),
		Body: json.RawMessage(`{"rows":[{"area":"A","seat":"A-01","name":"=example"}]}`)}
	if got := run("labExportCsv", in); got.Error != "" {
		t.Fatalf("did not save selected CSV: %s", got.Error)
	}
	if out, err := os.ReadFile(outputPath); err != nil || !bytes.HasPrefix(out, []byte("\xef\xbb\xbf")) || !bytes.Contains(out, []byte("'=example")) {
		t.Fatalf("unsafe or incomplete CSV: %q %v", out, err)
	}
	templatePath := filepath.Join(filepath.Dir(inputPath), "template.xlsx")
	if got := run("labTemplate", input{NativePath: templatePath, NativePick: ticket("labTemplate", "")}); got.Error != "" {
		t.Fatal(got.Error)
	}
	if got := run("labImport", input{NativePath: templatePath, NativePick: ticket("labImport", "")}); got.Error != "" {
		t.Fatalf("exported template cannot be imported: %s", got.Error)
	}
	if got := run("labTemplate", input{NativePath: outputPath, NativePick: ticket("labTemplate", "")}); got.Code != 400 {
		t.Fatalf("template accepted a csv destination: %+v", got)
	}
	if got := run("labTemplate", input{NativePath: templatePath, NativePick: ticket("labExportCsv", "")}); got.Code != 409 {
		t.Fatalf("template accepted a csv ticket: %+v", got)
	}
	logo := filepath.Join(filepath.Dir(inputPath), "logo.png")
	var raw bytes.Buffer
	if err := png.Encode(&raw, image.NewRGBA(image.Rect(0, 0, 20, 12))); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(logo, append(raw.Bytes(), []byte("unrelated metadata")...), 0600); err != nil {
		t.Fatal(err)
	}
	if got := run("labBadge", input{NativePath: inputPath, NativePick: ticket("labBadge", "")}); got.Code != 400 {
		t.Fatalf("accepted a table as a badge: %+v", got)
	}
	got := run("labBadge", input{NativePath: logo, NativePick: ticket("labBadge", "")})
	var preview struct{ URL string }
	if got.Error != "" || json.Unmarshal(got.Data, &preview) != nil ||
		preview.URL != "data:image/png;base64,"+base64.StdEncoding.EncodeToString(raw.Bytes()) {
		t.Fatal("expected normalized badge preview only")
	}
	stale := ticket("labImport", "")
	c.run(ctx, "labScope", input{})
	if got := c.run(ctx, "labScope", input{Path: labContest}); got.Error != "" {
		t.Fatal(got.Error)
	}
	if got := run("labImport", input{NativePath: inputPath, NativePick: stale}); got.Code != 409 {
		t.Fatalf("used a picker from a previous scope: %+v", got)
	}
	changed := *grant.Load()
	changed.Permissions.Manage = false
	grant.Store(&changed)
	if got := run("labImport", input{Body: json.RawMessage(`{"text":"中文队名\nA"}`)}); got.Code != 403 {
		t.Fatalf("used revoked roster permission: %+v", got)
	}
}

func TestLabTerminalBytesAndRevocation(t *testing.T) {
	c, grant := simulatedLab(t)
	ctx := context.Background()
	s := c.lab.scope
	// Register a synthetic task without contacting an SSH identity agent or device.
	task, ok := makeLabTask(s, "labRemoteTerminalOpen", "terminal", 17, []string{"asset1"}, grant.Load().Assets, c.lab.termSlots)
	if !ok {
		t.Fatal("terminal limit exhausted")
	}
	task.input = make(chan labTerminalInput, 1)
	task.state = "running"
	s.rememberTask(task)
	read := func() response {
		return s.labTaskAction("labRemoteTerminalRead", json.RawMessage(`{"id":"`+task.id+`"}`))
	}
	out := labTerminalOutput{s, task}
	binary := []byte{0, 255, 228, 189}
	if _, err := out.Write(binary); err != nil {
		t.Fatal(err)
	}
	var reply struct{ Output []byte }
	response := read()
	if json.Unmarshal(response.Data, &reply) != nil || !bytes.Equal(reply.Output, binary) {
		t.Fatalf("terminal bytes changed across JSON: %s", response.Data)
	}
	if _, err := out.Write([]byte("old output")); err != nil {
		t.Fatal(err)
	}
	changed := *grant.Load()
	changed.Permissions.Terminal = false
	grant.Store(&changed)
	s.refreshTasks()
	if task.ctx.Err() == nil || bytes.Contains(read().Data, []byte("b2xkIG91dHB1dA==")) {
		t.Fatal("revoked task retained authorization or output")
	}
	if got := s.labTaskAction("labRemoteTerminalWrite", json.RawMessage(`{"id":"`+task.id+`","data":"YQ=="}`)); got.Code != 409 {
		t.Fatalf("revoked terminal accepted input: %+v", got)
	}
	c.run(ctx, "expire", input{})
	if s.ctx.Err() == nil || c.lab.scope != nil {
		t.Fatal("expired Desktop grant left an active lab scope")
	}
}

func TestLabBatchReportsSetupFailureWithoutRemoteAccess(t *testing.T) {
	emptyHome := t.TempDir()
	t.Setenv("HOME", emptyHome)
	t.Setenv("USERPROFILE", emptyHome)
	c, _ := simulatedLab(t)
	ctx := context.Background()
	run := func(action, body string) response {
		return c.run(ctx, action, input{Path: labContest, Body: json.RawMessage(body)})
	}
	start := run("labRemoteConnect", `{"targets":["asset1"],"expectedTargets":[{"id":"asset1","host":"machine.example","port":22,"user":"exam","os":"linux"}]}`)
	var reply struct {
		ID, State string
		Results   []labremote.Result
	}
	if start.Error != "" || json.Unmarshal(start.Data, &reply) != nil || reply.ID == "" || reply.State != "running" {
		t.Fatalf("invalid task start: %+v", start)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		poll := run("labRemotePoll", `{"id":"`+reply.ID+`"}`)
		if poll.Error != "" || json.Unmarshal(poll.Data, &reply) != nil {
			t.Fatalf("invalid poll: %+v", poll)
		}
		if reply.State == "done" {
			if len(reply.Results) != 1 || reply.Results[0].Status != "not_started" {
				t.Fatalf("missing per-device failure before SSH: %s", poll.Data)
			}
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("local task did not complete")
}

func TestLabAuditLeavesOutPathsAndOutput(t *testing.T) {
	s := &labScope{contest: labContest, profile: t.TempDir()}
	task := &labTask{id: "operation1", actor: 17, action: "labRemoteCommand", targets: []string{"asset1"}}
	rows := []labremote.Result{{AssetID: "asset1", Status: "ok", Stdout: "PRIVATE-OUTPUT", RemotePath: "PRIVATE-PATH"}}
	if err := s.audit(task, "done", rows); err != nil {
		t.Fatal(err)
	}
	log, err := os.ReadFile(filepath.Join(s.profile, "lab-operations.jsonl"))
	if err != nil || !bytes.Contains(log, []byte(`"operator":17`)) || !bytes.Contains(log, []byte(`"assetId":"asset1"`)) ||
		bytes.Contains(log, []byte("PRIVATE-")) {
		t.Fatalf("unexpected audit record: %q %v", log, err)
	}
}
