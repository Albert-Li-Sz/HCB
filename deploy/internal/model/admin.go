package model

// Scope matches the exact Hydro domain URL, contest, and venue.
type Scope struct {
	Server string `json:"server"`
	Tid    string `json:"tid"`
	SiteID string `json:"siteId"`
}

// Pool reserves network settings for an area. The start and end are inclusive.
// Keep DHCP pools and infrastructure out of this interval.
type Pool struct {
	Mode       string   `json:"mode"` // sequential, seat, seat-dynamic, imported, dhcp, keep
	Start      string   `json:"start,omitempty"`
	End        string   `json:"end,omitempty"`
	Prefix     int      `json:"prefix,omitempty"`
	Gateway    string   `json:"gateway,omitempty"`
	DNS        []string `json:"dns,omitempty"`
	HostIP     string   `json:"hostIP,omitempty"`
	Exclude    []string `json:"exclude,omitempty"`
	HostPrefix string   `json:"hostPrefix,omitempty"` // e.g. HCB-A or LAB. numbered suffix starts at 001.
}

type BatchSpec struct {
	Scope
	Name               string `json:"name"`
	Area               string `json:"area"` // uppercase area
	ImageID            string `json:"imageId"`
	Pool               Pool   `json:"pool"`
	Group              string `json:"group,omitempty"`
	BytesPerSecond     int64  `json:"bytesPerSecond,omitempty"`
	HTTPBytesPerSecond int64  `json:"httpBytesPerSecond,omitempty"` // aggregate batch cap; 0 inherits venue
	JoinSeconds        int    `json:"joinSeconds,omitempty"`
	Minutes            int    `json:"minutes,omitempty"` // approval window
}

type Batch struct {
	BatchSpec
	ID          string    `json:"id"`
	CreatedAt   int64     `json:"createdAt"`
	ExpiresAt   int64     `json:"expiresAt"`
	State       string    `json:"state"`            // draft, active, paused, cancelled, completed
	Stream      string    `json:"stream,omitempty"` // waiting, sending, sent, fallback
	StreamBytes int64     `json:"streamBytes,omitempty"`
	StreamError string    `json:"streamError,omitempty"`
	HTTPPlan    *HTTPPlan `json:"httpPlan,omitempty"` // snapshot only
}

// HTTPPlan estimates the cost of completing all outstanding image bytes
// via HTTP. It excludes verification, disk writes and reboot.
type HTTPPlan struct {
	BytesPerSecond    int64 `json:"bytesPerSecond"`
	RemainingBytes    int64 `json:"remainingBytes"`
	Seconds           int64 `json:"seconds"`
	Machines          int   `json:"machines"`
	SuggestedMachines int   `json:"suggestedMachines"`
	ExpiresAt         int64 `json:"expiresAt"`
	AtRisk            bool  `json:"atRisk"`
	Fallback          bool  `json:"fallback"`
}

type Machine struct {
	RequestedSeat string `json:"requestedSeat,omitempty"`
	RequestedIP   string `json:"requestedIP,omitempty"`
	Inventory
	RequiredRAM       int64   `json:"requiredRam,omitempty"`
	RAMShortfall      int64   `json:"ramShortfall,omitempty"`
	MachineID         string  `json:"machineId"`
	Order             int64   `json:"order"`
	SeenAt            int64   `json:"seenAt"`
	Source            string  `json:"source"`
	State             string  `json:"state"` // pending, staged, approved, installing, done, failed, cancelled, reset
	BatchID           string  `json:"batchId,omitempty"`
	Hostname          string  `json:"hostname,omitempty"`
	Network           Network `json:"network"`
	Seat              string  `json:"seat,omitempty"`
	Disk              Disk    `json:"disk"`
	Report            Report  `json:"report"`
	Enrollment        string  `json:"enrollment,omitempty"` // pending, delivered
	EnrollBatchID     string  `json:"enrollBatchId,omitempty"`
	EnrollmentExpires int64   `json:"enrollmentExpires,omitempty"`
	RetryUntil        int64   `json:"retryUntil,omitempty"`
	ClaimedAt         int64   `json:"claimedAt,omitempty"`
	Revision          int64   `json:"revision"`
}

// Only an explicit selection can be staged. Revision pins the inventory last
// reviewed by the operator. Progress does not invalidate the revision.
type Selection struct {
	MachineID string `json:"machineId"`
	Revision  int64  `json:"revision"`
	Disk      Disk   `json:"disk"`
	Seat      string `json:"seat,omitempty"`
	IP        string `json:"ip,omitempty"`
}

type CatalogImage struct {
	Image
	Name      string `json:"name"`
	DiskBytes int64  `json:"diskBytes,omitempty"`
	Sector    int    `json:"sector,omitempty"`
}
type Summary struct {
	HTTPBytesPerSecond int64     `json:"httpBytesPerSecond"`
	Machines           []Machine `json:"machines"`
	Batches            []Batch   `json:"batches"`
}

type Invitation struct {
	MachineID string `json:"machineId"`
	Token     string `json:"token"`
}

type Enroll struct {
	DeployBatchID string           `json:"deployBatchId"`
	Revisions     map[string]int64 `json:"revisions"`
	Scope
	BatchID   string       `json:"batchId"` // Hydro's batch ID
	ExpiresAt int64        `json:"expiresAt"`
	PairArea  string       `json:"pairArea"`
	Tokens    []Invitation `json:"tokens"`
}

type Activity struct {
	At      int64  `json:"at"`
	Action  string `json:"action"`
	Detail  string `json:"detail"`
	BatchID string `json:"batchId,omitempty"`
}

type Pairing struct {
	Scope
	ID        string `json:"id"`
	ExpiresAt int64  `json:"expiresAt"`
}

type Dashboard struct {
	Summary
	Revision   int64          `json:"revision"`
	Images     []CatalogImage `json:"images"`
	Activity   []Activity     `json:"activity"`
	Pairings   []Pairing      `json:"pairings"`
	DeployURL  string         `json:"deployURL"`
	PXE        bool           `json:"pxe"`
	TrustedLAN bool           `json:"trustedLAN"`
	Demo       bool           `json:"demo"`
}
