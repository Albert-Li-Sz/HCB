package seatnetwork

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"hcb/deploy/internal/model"
)

type httpClient interface {
	Do(*http.Request) (*http.Response, error)
}

const deployCAFile = "var/lib/hcb-deploy/deploy-ca.pem"

func deployRoots(root, base string) (*x509.CertPool, error) {
	data, err := read(root, deployCAFile, 0600, 1<<20)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil || !strings.HasPrefix(base, "https://") {
		return nil, invalidFile
	}
	return model.ParseDeployCA(data)
}

func direct(base, address string, roots *x509.CertPool) httpClient {
	dialer := net.Dialer{Timeout: 4 * time.Second}
	if address != "" {
		ip := netip.MustParsePrefix(address).Addr()
		dialer.LocalAddr = &net.TCPAddr{IP: ip.AsSlice()}
	}
	// No ambient proxies, redirect handoff, pooled connections from before
	// the address change, cookie jar, or compression of credentialed requests.
	return &http.Client{
		Timeout: 6 * time.Second,
		Transport: &http.Transport{
			DialContext: model.DialContextFor(base, dialer), DisableKeepAlives: true, DisableCompression: true,
			MaxResponseHeaderBytes: 16384,
			TLSClientConfig:        &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12},
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func post(ctx context.Context, client httpClient, url string, headers map[string]string, body any, dst any) result {
	raw, err := json.Marshal(body)
	if err != nil {
		return denied
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(raw))
	if err != nil {
		return denied
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "HCB-Agent/seat-network")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		return failed
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusNoContent && dst == nil:
		return ready
	case resp.StatusCode == http.StatusOK && dst != nil:
		data, err := io.ReadAll(io.LimitReader(resp.Body, 8193))
		if err != nil {
			return failed
		}
		if len(data) > 8192 || json.Unmarshal(data, dst) != nil {
			return denied
		}
		return ready
	case resp.StatusCode >= 500 || resp.StatusCode == http.StatusRequestTimeout || resp.StatusCode == http.StatusTooManyRequests:
		return failed
	default:
		return denied
	}
}

func (s service) deploy(ctx context.Context, path, address string, body, dst any) result {
	return post(ctx, s.client(s.DeployURL, address, s.deployRoots), s.DeployURL+"/v1/boot/"+s.MachineID+path,
		map[string]string{"Authorization": "Bearer " + s.Credential}, body, dst)
}

func (s service) verify(ctx context.Context, r request, address string, allowOpened bool) result {
	body := map[string]any{"action": "status", "observe": false, "tid": s.Tid, "siteId": s.SiteID, "os": "linux"}
	if r.Guard != "" {
		body["guard"] = r.Guard
	}
	var reply struct {
		ID         string `json:"id"`
		SiteID     string `json:"siteId"`
		MachineID  string `json:"machineId"`
		Seat       string `json:"seat"`
		Revision   string `json:"bindingRevision"`
		State      string `json:"state"`
		NeedsKiosk bool   `json:"needsKiosk"`
	}
	status := post(ctx, s.client(s.Server, address, nil), s.Server+"/hcb-agent/room",
		map[string]string{"X-HCB-Room": r.RoomKey, "Referer": s.Server + "/"}, body, &reply)
	if status != ready {
		return status
	}
	if reply.NeedsKiosk || reply.ID != r.DeviceID || reply.SiteID != s.SiteID ||
		reply.MachineID != s.MachineID || reply.Seat != r.Seat || reply.Revision != r.Revision ||
		(reply.State != "waiting" && reply.State != "released" && !(allowOpened && reply.State == "opened")) {
		return denied
	}
	return ready
}
