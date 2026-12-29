package seatnetwork

import (
	"context"
	"crypto/x509"
	"errors"
	"io/fs"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"

	"hcb/deploy/internal/allocator"
	"hcb/deploy/internal/model"
)

// A room key and binding revision are opaque proofs, never returned to the
// caller. There is no IPC field for a host, credentials, NIC or IP settings.
type request struct {
	RoomKey  string `json:"roomKey"`
	DeviceID string `json:"deviceId"`
	Revision string `json:"bindingRevision"`
	Seat     string `json:"seat"`
	Guard    string `json:"guard,omitempty"`
}

func (r request) valid(c config) bool {
	return lowerHex(r.RoomKey, 64) && lowerHex(r.DeviceID, 24) &&
		lowerHex(r.Revision, 64) && c.validSeat(r.Seat) &&
		(r.Guard == "" || r.Guard == "ubuntu" || r.Guard == "adapter")
}

type result string

const (
	pending result = "pending"
	denied  result = "denied"
	failed  result = "failed"
	ready   result = "ready"
)

type assignment struct {
	BatchID   string        `json:"batchId"`
	MachineID string        `json:"machineId"`
	Seat      string        `json:"seat"`
	Network   model.Network `json:"network"`
}

func (c config) validNetwork(n model.Network) bool {
	if n.Mode != "static" || allocator.ValidateNetwork(n) != nil {
		return false
	}
	ip, err := netip.ParsePrefix(n.Address)
	hydro, _ := url.Parse(c.Server)
	deploy, _ := url.Parse(c.DeployURL)
	return err == nil && hydro != nil && deploy != nil && ip.Addr().String() != hydro.Hostname() &&
		ip.Addr().String() != deploy.Hostname()
}

func (a assignment) valid(c config, seat string) bool {
	return a.BatchID == c.BatchID && a.MachineID == c.MachineID && a.Seat == seat && c.validNetwork(a.Network)
}

// Persist successful local application before confirmation, so even a lost
// reply or a service restart can retry the idempotent confirm without a flap.
type receipt struct {
	BatchID   string `json:"batchId"`
	MachineID string `json:"machineId"`
	Seat      string `json:"seat"`
	Address   string `json:"address"`
	Confirmed bool   `json:"confirmed"`
}

type service struct {
	config
	root  string
	apply func(context.Context, model.Plan) error
	// An empty address asks whether the enrolled NIC is connected.
	active func(mac, address string) bool
	// Tests inject an isolated transport. Production uses direct, fresh
	// connections, bound to the new source IPv4 after a change.
	deployRoots *x509.CertPool
	client      func(base, address string, roots *x509.CertPool) httpClient
}

func load(root string) (config, error) {
	var c config
	var m marker
	if readJSON(root, privateFile, &c, 0600) != nil || !c.valid() ||
		readJSON(root, publicFile, &m, 0644) != nil || m != c.marker {
		return config{}, invalidFile
	}
	return c, nil
}

func loadInitialized(root string) (config, error) {
	c, err := load(root)
	if err != nil {
		return config{}, err
	}
	stamp, err := read(root, initMarker, 0600, 32)
	if err != nil || string(stamp) != c.MAC {
		return config{}, invalidFile
	}
	return c, nil
}

func (s service) cleanNetwork() bool {
	_, err := os.Lstat(filepath.Join(s.root, networkJournal))
	return errors.Is(err, fs.ErrNotExist)
}

// A power loss can leave an uncommitted network checkpoint. Until the
// provisioner has recovered it, even a matching old IP cannot be trusted.
func (s service) current(seat string) (receipt, error) {
	var rec receipt
	err := readJSON(s.root, stateFile, &rec, 0600)
	if errors.Is(err, fs.ErrNotExist) {
		return receipt{}, nil
	}
	if err != nil || !s.validNetwork(model.Network{Mode: "static", Address: rec.Address}) ||
		!s.validSeat(rec.Seat) || rec.MachineID != s.MachineID || rec.BatchID != s.BatchID {
		return receipt{}, invalidFile
	}
	if !s.cleanNetwork() || rec.Seat != seat || !s.active(s.MAC, rec.Address) {
		return receipt{}, nil
	}
	return rec, nil
}

func (s service) activate(ctx context.Context, r request) result {
	if !r.valid(s.config) || !s.config.valid() {
		return denied
	}
	if !s.active(s.MAC, "") {
		return failed
	}
	prior, err := s.current(r.Seat)
	if err != nil {
		return denied
	}
	if prior.Address != "" {
		return s.finish(ctx, r, prior)
	}

	// Independently verify the exact room binding before reserving. Re-check
	// after reservation to catch corrections or revocation during the RPC.
	if status := s.verify(ctx, r, "", false); status != ready {
		return status
	}
	payload := map[string]string{"batchId": s.BatchID, "seat": r.Seat}
	var a assignment
	if status := s.deploy(ctx, "/seat", "", payload, &a); status != ready {
		return status
	}
	if !a.valid(s.config, r.Seat) {
		return denied
	}
	if status := s.verify(ctx, r, "", false); status != ready {
		return status
	}
	if ctx.Err() != nil || !s.active(s.MAC, "") {
		return failed
	}

	// Do not pass credentials, boot data, a disk name or user-selected
	// arguments to the privileged network applicator.
	p := model.Plan{
		MachineID: s.MachineID, MAC: s.MAC, BatchID: s.BatchID, Seat: r.Seat, Area: s.Area,
		Server: s.Server, DeployURL: s.DeployURL, Tid: s.Tid, SiteID: s.SiteID,
		SeatNetwork: true, TrustedLAN: s.TrustedLAN, Network: a.Network,
	}
	if err := s.apply(ctx, p); err != nil || !s.cleanNetwork() || !s.active(s.MAC, a.Network.Address) {
		return failed
	}
	now := receipt{BatchID: s.BatchID, MachineID: s.MachineID, Seat: r.Seat, Address: a.Network.Address}
	if writeJSON(s.root, stateFile, now, 0600) != nil {
		return failed
	}
	return s.finish(ctx, r, now)
}

func (s service) finish(ctx context.Context, r request, rec receipt) result {
	// Opened browser sessions are IP-scoped. Only resume one already
	// confirmed on the same NIC/address. Never move an opened session.
	if status := s.verify(ctx, r, rec.Address, rec.Confirmed); status != ready {
		return status
	}
	if !s.active(s.MAC, rec.Address) {
		return failed
	}
	if !rec.Confirmed {
		body := map[string]string{"batchId": s.BatchID, "seat": r.Seat, "address": rec.Address}
		if status := s.deploy(ctx, "/seat/confirm", rec.Address, body, nil); status != ready {
			return status
		}
		rec.Confirmed = true
		if writeJSON(s.root, stateFile, rec, 0600) != nil || !s.active(s.MAC, rec.Address) {
			return failed
		}
	}
	return ready
}
