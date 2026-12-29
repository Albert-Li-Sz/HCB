// Package model defines the HTTP data exchanged between the lab deployment
// controller, a temporary boot session, and the installed workstation.
// All timestamps are Unix milliseconds; addresses are IPv4 strings.
package model

// A Disk is a whole, non-removable, unmounted target seen by the boot environment.
// Size is in bytes. A claim always checks both the serial number and the size.
type Disk struct {
	Name   string `json:"name"`
	Serial string `json:"serial"`
	Model  string `json:"model,omitempty"`
	Size   int64  `json:"size"`
	Sector int    `json:"sector,omitempty"`
}

// Inventory is posted to /v1/boot/register with a fresh client-generated
// 32 random byte hex bearer token for this boot. Never persisted in the ISO.
type Inventory struct {
	MAC          string `json:"mac"`
	UUID         string `json:"uuid,omitempty"`
	Serial       string `json:"serial,omitempty"`
	CPU          string `json:"cpu,omitempty"`
	RAM          int64  `json:"ram"`                    // bytes
	AvailableRAM *int64 `json:"availableRam,omitempty"` // nil for legacy boots only
	Firmware     string `json:"firmware,omitempty"`
	NIC          string `json:"nic,omitempty"`
	Disks        []Disk `json:"disks"`
}

// New boots use this header on registration and polls so controllers that
// strictly decode the old inventory JSON can still accept the same boot.
const AvailableRAMHeader = "X-HCB-Available-RAM"

// MemoryRequirements returns required available bytes and the larger of
// the available and physical memory deficits. The image may consume at most
// RAM/10*9 bytes even when the OS reports plenty of reclaimable cache.
func (inv Inventory) MemoryRequirements(img Image) (required, shortfall int64) {
	required = img.Size + 3<<30
	if img.Kind == "clone" {
		required = img.Size + 1<<30
	}
	available := inv.RAM
	if inv.AvailableRAM != nil {
		available = *inv.AvailableRAM
	}
	return required, max(0, required-available, (img.Size+8)/9*10-inv.RAM)
}

type Network struct {
	Mode    string   `json:"mode"`              // keep, dhcp, static (resolved per machine)
	Address string   `json:"address,omitempty"` // IP/prefix, e.g. 10.20.1.101/24
	Gateway string   `json:"gateway,omitempty"`
	DNS     []string `json:"dns,omitempty"`
	HostIP  string   `json:"hostIP,omitempty"` // optional address for the local name hcb
}

type Plan struct {
	TrustedLAN  bool    `json:"trustedLAN,omitempty"`
	MachineID   string  `json:"machineId"` // PC- followed by 12 uppercase MAC digits
	BatchID     string  `json:"batchId,omitempty"`
	State       string  `json:"state"` // pending, approved, paused, installing, done, failed, cancelled
	MAC         string  `json:"mac"`
	Hostname    string  `json:"hostname,omitempty"`
	Network     Network `json:"network"`
	Server      string  `json:"server,omitempty"` // Hydro domain URL
	Tid         string  `json:"tid,omitempty"`
	SiteID      string  `json:"siteId,omitempty"`
	Area        string  `json:"area,omitempty"`
	Seat        string  `json:"seat,omitempty"` // optional A1 / A-01
	SeatNetwork bool    `json:"seatNetwork,omitempty"`
	Token       string  `json:"token,omitempty"`      // optional single-use Hydro enrollment. Only after claim
	ExpiresAt   int64   `json:"expiresAt,omitempty"`  // enrollment expiry
	DeployURL   string  `json:"deployURL,omitempty"`  // origin, no trailing slash
	Credential  string  `json:"credential,omitempty"` // postinstall report bearer only after claim
	Disk        Disk    `json:"disk"`
	Image       Image   `json:"image"`
	Claim       string  `json:"claim,omitempty"` // random one-use challenge, only for an approved device
}

type Image struct {
	ID             string `json:"id"`
	Kind           string `json:"kind"` // iso or clone
	URL            string `json:"url,omitempty"`
	Size           int64  `json:"size"`
	SHA256         string `json:"sha256"`
	Group          string `json:"group,omitempty"`    // 239.x.x.x:port, empty for unicast
	StreamID       string `json:"streamId,omitempty"` // transfer.Stream.ID
	BytesPerSecond int64  `json:"bytesPerSecond,omitempty"`
	JoinSeconds    int    `json:"joinSeconds,omitempty"`
}

// Claim is POSTed immediately before disk operations. On success the
// controller returns Plan with state installing and without a new claim.
type Claim struct {
	BatchID string `json:"batchId"`
	Claim   string `json:"claim"`
	Disk    Disk   `json:"disk"`
	SHA256  string `json:"sha256"`
}

type Check struct {
	Name   string `json:"name"`
	OK     bool   `json:"ok"`
	Detail string `json:"detail,omitempty"`
}

type Report struct {
	BatchID   string  `json:"batchId"`
	Phase     string  `json:"phase"` // joined, multicast, unicast, repair, verify, installing, rebooting, ready, failed
	Bytes     int64   `json:"bytes,omitempty"`
	Total     int64   `json:"total,omitempty"`
	Message   string  `json:"message,omitempty"`
	IP        string  `json:"ip,omitempty"`
	Checks    []Check `json:"checks,omitempty"`
	Retryable bool    `json:"retryable,omitempty"` // failed download; this boot is waiting up to 15 minutes
}
