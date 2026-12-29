package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"hcb/deploy/internal/model"
	"hcb/deploy/internal/transfer"
)

func approved(t *testing.T, origin string, data []byte) (*controller, model.Plan) {
	t.Helper()
	c, err := newController(origin, "52:54:00:aa:bb:cc", strings.Repeat("a", 64))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.http.CloseIdleConnections)
	sum := sha256.Sum256(data)
	p := model.Plan{
		MachineID: "PC-525400AABBCC", MAC: c.mac, BatchID: "batch-1", State: "approved", DeployURL: origin, TrustedLAN: true,
		Server: "http://10.1.1.2", Tid: strings.Repeat("d", 24), SiteID: "main", Area: "A", Hostname: "hcb-a-001",
		Network: model.Network{Mode: "dhcp"}, Claim: strings.Repeat("c", 64),
		Disk:  model.Disk{Name: "/dev/vda", Serial: "VENUE-A-1", Size: 64 << 30, Sector: 512},
		Image: model.Image{ID: "image", Kind: "iso", Size: int64(len(data)), SHA256: hex.EncodeToString(sum[:]), URL: origin + "/v1/boot/PC-525400AABBCC/image"},
	}
	return c, p
}

func TestReceiveOverAuthenticatedRanges(t *testing.T) {
	data := bytes.Repeat([]byte("HCB-ISO"), 128<<10)
	for _, test := range []struct {
		name            string
		corrupt, cancel bool
		want            error
	}{
		{"good", false, false, nil}, {"bad digest", true, false, transfer.ErrDigest}, {"cancelled before claim", false, true, errChanged},
	} {
		t.Run(test.name, func(t *testing.T) {
			mux := http.NewServeMux()
			srv := httptest.NewServer(mux)
			defer srv.Close()
			c, p := approved(t, srv.URL, data)
			var ranges atomic.Int32
			mux.HandleFunc("/v1/boot/register", func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer "+c.token || r.Method != "POST" {
					t.Error("incorrect registration")
				}
				pend := p
				pend.State = "pending"
				pend.Claim = ""
				_ = json.NewEncoder(w).Encode(pend)
			})
			mux.HandleFunc("/v1/boot/"+c.machine()+"/image", func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer "+c.token || r.URL.RawQuery != "" ||
					r.Method != "GET" || !strings.HasPrefix(r.Header.Get("Range"), "bytes=") {
					t.Error("bad Range request")
				}
				ranges.Add(1)
				payload := data
				if test.corrupt {
					payload = bytes.Repeat([]byte{0}, len(data))
				}
				http.ServeContent(w, r, "iso", time.Time{}, bytes.NewReader(payload))
			})
			mux.HandleFunc("/v1/boot/"+c.machine()+"/plan", func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer "+c.token {
					t.Error("missing bearer")
				}
				now := p
				if test.cancel {
					now.State = "cancelled"
					now.Claim = ""
				}
				_ = json.NewEncoder(w).Encode(now)
			})
			mux.HandleFunc("/v1/boot/"+c.machine()+"/report", func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer "+c.token {
					t.Error("missing report credential")
				}
				w.WriteHeader(204)
			})
			ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancel()
			var pending model.Plan
			if err := c.call(ctx, "register", model.Inventory{MAC: c.mac}, &pending); err != nil || pending.State != "pending" {
				t.Fatal(err)
			}
			f, err := os.CreateTemp(t.TempDir(), "stage")
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			if err := c.receive(ctx, p, "", f); !errors.Is(err, test.want) {
				t.Fatalf("got %v want %v", err, test.want)
			}
			if ranges.Load() != 1 {
				t.Fatal("expected a single range")
			}
			if test.want == nil {
				if _, err := f.Seek(0, 0); err != nil {
					t.Fatal(err)
				}
				got, err := io.ReadAll(f)
				if err != nil || !bytes.Equal(got, data) {
					t.Fatal("wrong content")
				}
			}
		})
	}
}

func TestClaimRequiresExactAssignmentAndNoRetry(t *testing.T) {
	for _, tc := range []string{"authorized", "lost response", "changed network", "wrong client", "invalid disk", "pending", "redirect"} {
		t.Run(tc, func(t *testing.T) {
			mux := http.NewServeMux()
			srv := httptest.NewServer(mux)
			defer srv.Close()
			c, p := approved(t, srv.URL, []byte("ok"))
			var calls atomic.Int32
			mux.HandleFunc("/v1/boot/"+c.machine()+"/claim", func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				var q model.Claim
				if r.Method != "POST" || r.Header.Get("Authorization") != "Bearer "+c.token || json.NewDecoder(r.Body).Decode(&q) != nil ||
					q.BatchID != p.BatchID || q.Claim != p.Claim || q.Disk != p.Disk || q.SHA256 != p.Image.SHA256 {
					t.Error("incomplete claim")
				}
				out := p
				out.State = "installing"
				out.Claim = ""
				out.Credential = strings.Repeat("d", 64)
				switch tc {
				case "lost response":
					http.Error(w, "private "+c.token, 503)
					return
				case "changed network":
					out.Network.Mode = "keep"
				case "wrong client":
					out.MachineID = "PC-000000000001"
				case "redirect":
					http.Redirect(w, r, "/unexpected", 307)
					return
				}
				_ = json.NewEncoder(w).Encode(out)
			})
			mux.HandleFunc("/unexpected", func(w http.ResponseWriter, r *http.Request) { t.Error("followed credentialed redirect") })
			actual := p.Disk
			want := int32(1)
			if tc == "invalid disk" {
				actual.Serial = "OTHER"
				want = 0
			}
			if tc == "pending" {
				p.State = "pending"
				want = 0
			}
			result, err := c.claim(context.Background(), p, []model.Disk{actual})
			if calls.Load() != want {
				t.Fatalf("calls %d want %d", calls.Load(), want)
			}
			if tc == "authorized" {
				if err != nil || result.State != "installing" {
					t.Fatal(err)
				}
			} else if err == nil || strings.Contains(err.Error(), c.token) || result.Credential != "" {
				t.Fatal("invalid or leaked claim")
			}
		})
	}
}

func TestImageOriginAndApproval(t *testing.T) {
	c, p := approved(t, "http://10.20.1.1:8090", []byte("abc"))
	for _, v := range []string{"http://10.20.1.2:8090/image", c.origin + "/image?bad", c.origin + "/image#token", c.origin + "@bad/image",
		"http://operator@10.20.1.1:8090/image", "file:///disk", "/relative", c.origin + "/../admin"} {
		if c.imageURL(v) {
			t.Errorf("untrusted image accepted: %q", v)
		}
	}
	for _, change := range []func(*model.Plan){
		func(x *model.Plan) { x.Claim = "changed" }, func(x *model.Plan) { x.Disk.Size-- },
		func(x *model.Plan) { x.State = "paused" }, func(x *model.Plan) { x.Credential = "unexpected" },
		func(x *model.Plan) { x.Image.Kind = "clone" }, func(x *model.Plan) { x.Network.Mode = "keep" },
		func(x *model.Plan) { x.SeatNetwork = true }, func(x *model.Plan) { x.MAC = "52:54:00:00:11:22" },
	} {
		after := p
		change(&after)
		if stillApproved(after, p) {
			t.Fatal("approval survived a material change")
		}
	}
	voting := p
	voting.Image.Group = "239.0.0.1:5001"
	if !stillApproved(p, voting) {
		t.Fatal("HTTP repair should survive the end of multicast")
	}
}

func TestPauseBetweenHTTPRanges(t *testing.T) {
	data := bytes.Repeat([]byte("a"), 4096)
	mux := http.NewServeMux()
	srv := httptest.NewServer(mux)
	defer srv.Close()
	c, p := approved(t, srv.URL, data)
	var images, plans atomic.Int32
	mux.HandleFunc("/v1/boot/"+c.machine()+"/plan", func(w http.ResponseWriter, r *http.Request) {
		current := p
		if plans.Add(1) == 1 {
			current.State = "paused"
			current.Claim = ""
		}
		_ = json.NewEncoder(w).Encode(current)
	})
	mux.HandleFunc("/v1/boot/"+c.machine()+"/image", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Range") != "bytes=0-4095" {
			t.Error("range changed on resume")
		}
		if images.Add(1) == 1 {
			w.WriteHeader(409)
			return
		}
		if plans.Load() < 2 {
			t.Error("retried without checking for resume")
		}
		http.ServeContent(w, r, "image", time.Time{}, bytes.NewReader(data))
	})
	mux.HandleFunc("/v1/boot/"+c.machine()+"/report", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	f, err := os.CreateTemp(t.TempDir(), "stage")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := c.receive(ctx, p, "", f); err != nil {
		t.Fatal(err)
	}
	if images.Load() != 2 || plans.Load() < 3 {
		t.Fatal("expected pause, resume, and final verification")
	}
}

func TestSlowControllerCannotStallRestore(t *testing.T) {
	arrived := make(chan model.Report, 1)
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var report model.Report
		if err := json.NewDecoder(r.Body).Decode(&report); err != nil {
			t.Error(err)
		}
		arrived <- report
		select {
		case <-r.Context().Done():
		case <-release:
		}
	}))
	defer srv.Close()
	defer close(release)
	c, p := approved(t, srv.URL, []byte("clone"))
	progress, stop := c.installProgress(context.Background(), p.BatchID)
	returned := make(chan struct{})
	go func() {
		for i := int64(1); i <= 1<<16; i++ {
			progress(i, 1<<16)
		}
		close(returned)
	}()
	select {
	case event := <-arrived:
		if event.Phase != "installing" || event.BatchID != p.BatchID || event.Bytes != 1 || event.Total != 1<<16 {
			t.Fatalf("unexpected progress event: %+v", event)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("progress report missing")
	}
	select {
	case <-returned:
	case <-time.After(3 * time.Second):
		t.Fatal("a slow HTTP report blocked image restoration")
	}
	stopped := make(chan struct{})
	go func() {
		stop()
		close(stopped)
	}()
	select {
	case <-stopped:
	case <-time.After(3 * time.Second):
		t.Fatal("progress worker ignored cancellation")
	}
}

func TestRegistrationMemoryHeader(t *testing.T) {
	// A legacy controller rejects unrecognized inventory fields. New boots
	// carry the measurement without changing that JSON request shape.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, err := io.ReadAll(r.Body)
		if err != nil || bytes.Contains(data, []byte("availableRam")) ||
			r.Header.Get(model.AvailableRAMHeader) != "0" {
			t.Error("registration lost a zero sample or changed the legacy body")
		}
		_ = json.NewEncoder(w).Encode(model.Plan{MachineID: "PC-525400AABBCC", MAC: "52:54:00:aa:bb:cc", State: "pending"})
	}))
	defer srv.Close()
	c, _ := approved(t, srv.URL, nil)
	available := int64(0)
	inv := model.Inventory{MAC: c.mac, RAM: 16 << 30, AvailableRAM: &available}
	var plan model.Plan
	if err := c.call(context.Background(), "register", inv, &plan); err != nil {
		t.Fatal(err)
	}
}
