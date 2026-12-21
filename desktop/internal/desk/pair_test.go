package desk

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Albert-Li-Sz/HCB/desktop/internal/station"
	"github.com/Albert-Li-Sz/HCB/print-client/engine"
)

const testID = "6742b0000000000000000001"
const testToken = "0123456789abcdef0123456789abcd_-"

func pluginCode(address, id, token string) string {
	b, _ := json.Marshal(map[string]any{"v": 1, "url": address, "id": id, "token": token})
	return "hcb-pair:" + base64.RawURLEncoding.EncodeToString(b)
}

func TestStationEnrollmentUsesAuthorizedBase(t *testing.T) {
	for _, address := range []string{"", "http://localhost:8888", "https://other.invalid/d/foo", "https://www.dmucpc.club/d/system"} {
		old := pluginCode(address, testID, testToken)
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/d/system"+contest+"station" || r.Header.Get("X-HCB-Desktop") != "proof" {
				t.Error("wrong station request")
			}
			fmt.Fprintf(w, `{"code":%q}`, old)
		}))
		c := client{http: server.Client(), base: server.URL + "/d/system", secret: "proof"}
		reply := c.run(context.Background(), "api", input{Path: contest + "station", Body: json.RawMessage(`{"action":"connect"}`)})
		server.Close()
		var result struct{ Code string }
		if reply.Error != "" || json.Unmarshal(reply.Data, &result) != nil {
			t.Fatal("invalid enrollment reply")
		}
		target, err := station.PairTarget(result.Code)
		if err != nil || target.PlainHTTP || "https://"+target.Host+"/d/system" != c.base {
			t.Fatal("wrong pairing destination")
		}
		conn, err := engine.ParseCode("hydro-print:" + strings.TrimPrefix(result.Code, "hcb-pair:"))
		if err != nil || conn.ID != testID || conn.Token != testToken || conn.URL != c.base {
			t.Fatal("wrong domain or pairing grant")
		}
		if address == "" {
			if _, err = station.PairTarget(old); err == nil {
				t.Fatal("a manually pasted code without an address must still be rejected")
			}
		}
	}
}

func TestStationGrantValidation(t *testing.T) {
	const base = "http://[::1]:8888/d/campus"
	for _, code := range []string{"", "hcb-pair:invalid", pluginCode("", "../", testToken), pluginCode("", testID, "")} {
		b, _ := json.Marshal(map[string]string{"code": code})
		if stationCode(b, base) != "" {
			t.Fatal("invalid grant accepted")
		}
	}
	b, _ := json.Marshal(map[string]string{"code": pluginCode("", testID, testToken)})
	v, err := station.PairTarget(stationCode(b, base))
	if err != nil || !v.PlainHTTP || v.Host != "[::1]:8888" {
		t.Fatal("HTTP warning lost")
	}
}
