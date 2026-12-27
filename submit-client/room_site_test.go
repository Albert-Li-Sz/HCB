package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRoomSiteSelection(t *testing.T) {
	const tid = "68ea00000000000000000000"
	cfg := config{Tid: tid, SiteID: "east"}
	t.Setenv("HCB_SITE_ID", "")
	if got, err := roomSiteID("", tid, cfg); err != nil || got != "east" {
		t.Fatal("packaged site was lost", got, err)
	}
	if got, err := roomSiteID("", "68ea00000000000000000001", cfg); err != nil || got != "" {
		t.Fatal("a new contest inherited a previous site's selection", got, err)
	}
	t.Setenv("HCB_SITE_ID", "west")
	if got, err := roomSiteID("", tid, cfg); err != nil || got != "west" {
		t.Fatal("lab environment did not configure the site", got, err)
	}
	for _, command := range []string{"doctor", "room"} {
		o, err := parseArgs([]string{command, "--site-id", "main_hall-02"})
		if err != nil {
			t.Fatal(err)
		}
		if got, err := roomSiteID(o.siteID, tid, cfg); err != nil || got != "main_hall-02" {
			t.Fatal("staff override did not select a site", got, err)
		}
	}
	for _, invalid := range []string{"../east", "East", "a/b", "1", "x y", strings.Repeat("x", 33)} {
		if _, err := parseArgs([]string{"room", "--site-id", invalid}); err == nil {
			t.Errorf("invalid site %q accepted", invalid)
		}
		t.Setenv("HCB_SITE_ID", invalid)
		if _, err := roomSiteID("", tid, cfg); err == nil {
			t.Errorf("invalid environment site %q accepted", invalid)
		}
	}
	for _, command := range []string{"login", "start", "install", "status", "team.cpp"} {
		if _, err := parseArgs([]string{command, "--site-id", "east"}); err == nil {
			t.Errorf("contestant command %q accepts site selection", command)
		}
	}
}

func TestRoomRequestsKeepTheProvisionedSite(t *testing.T) {
	const secret = "1111111111111111111111111111111111111111111111111111111111111111"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body["siteId"] != "east" {
			t.Error("missing provisioned site", err)
		}
		siteID := "east"
		if body["action"] == "enter" {
			siteID = "west" // identical seat number, different physical lab
		}
		_ = json.NewEncoder(w).Encode(roomReply{roomView: roomView{
			SiteID: siteID, SiteName: "东校区", State: "waiting", Seat: "A-01",
		}, Proof: secret})
	}))
	defer srv.Close()
	room := roomRemote{api: newClient(srv.URL), siteID: "east", tid: "68ea00000000000000000000", key: secret}
	for _, action := range []string{"register", "bind", "correct", "status"} {
		view, err := room.request(context.Background(), action, "A-01", "", roomLaunchReport{})
		if err != nil || view.SiteName != "东校区" || view.Seat != "A-01" {
			t.Fatal(action, view.SiteName, err)
		}
	}
	if view, err := room.request(context.Background(), "enter", "", "", roomLaunchReport{}); err == nil || view.Proof != "" {
		t.Error("accepted an admission grant for a different site")
	}
}

func TestAgentDefaultAction(t *testing.T) {
	var roomPackage config
	if err := json.Unmarshal([]byte(`{"room":true,"tid":"68ea00000000000000000000"}`), &roomPackage); err != nil {
		t.Fatal(err)
	}
	for _, platform := range []string{"linux", "windows"} {
		for _, cfg := range []config{roomPackage, {SiteID: "east"}} {
			if agentDefaultAction(platform, cfg) != "room" {
				t.Errorf("%s workstation package did not start in the waiting room", platform)
			}
		}
		if agentDefaultAction(platform, config{Tid: roomPackage.Tid}) != "start" {
			t.Errorf("%s personal agent changed behavior", platform)
		}
	}
	if agentDefaultAction("darwin", roomPackage) != "start" {
		t.Error("changed macOS startup")
	}
}

func TestReplacementRequiresAuthorization(t *testing.T) {
	for _, view := range []roomView{
		{State: "pending", Online: true, CanBind: true},
		{State: "revoked", Online: true, CanBind: true},
		{State: "unbound", Online: true, CanBind: true, NeedsKiosk: true},
		{State: "unbound", Online: true},
		{State: "unbound", CanBind: true},
	} {
		view.ReplacementOnly = true
		c := roomController{snapshot: view}
		if _, err := c.bind(context.Background(), "A-01", ""); err == nil {
			t.Errorf("unauthorized replacement accepted for %+v", view)
		}
	}
}
