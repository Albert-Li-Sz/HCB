// Package seatnetwork implements the optional seat-dynamic workstation service.
// Agent supplies a room identity and a proposed binding, never a network plan.
// Only Hydro can attest a binding and only Deploy can allocate its address.
package seatnetwork

import (
	"net"
	"regexp"
	"strconv"
	"strings"

	"hcb/deploy/internal/model"
)

const accountName = "contestant"

var (
	batchID    = regexp.MustCompile("^[A-Za-z0-9_-]{1,128}$")
	siteID     = regexp.MustCompile("^[a-z][a-z0-9_-]{0,31}$")
	area       = regexp.MustCompile("^[A-Z0-9]{1,64}$")
	seatNumber = regexp.MustCompile("^(0[1-9]|[1-9][0-9]{1,15})$")
)

// Agent polls repeatedly during a switch. Check the fixed-width ASCII
// fields directly without decoding them or retaining another copy.
func lowerHex(value string, size int) bool {
	if len(value) != size {
		return false
	}
	for i := 0; i < size; i++ {
		c := value[i]
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

// Only this public subset is visible to the unprivileged Agent.
type marker struct {
	model.Scope
	TrustedLAN bool `json:"trustedLAN,omitempty"`
}

// Keep the post-install bearer out of the public marker and discard all boot,
// image and enrollment material. The room key is never stored on disk here.
type config struct {
	marker
	MachineID  string `json:"machineId"`
	MAC        string `json:"mac"`
	BatchID    string `json:"batchId"`
	Area       string `json:"area"`
	DeployURL  string `json:"deployURL"`
	Credential string `json:"credential"`
}

func fromPlan(p model.Plan) config {
	return config{
		marker:    marker{model.Scope{Server: p.Server, Tid: p.Tid, SiteID: p.SiteID}, p.TrustedLAN},
		MachineID: p.MachineID, MAC: p.MAC, BatchID: p.BatchID, Area: p.Area,
		DeployURL: p.DeployURL, Credential: p.Credential,
	}
}

func (c config) valid() bool {
	mac, err := net.ParseMAC(c.MAC)
	return err == nil && len(mac) == 6 && mac[0]&1 == 0 && mac.String() != "00:00:00:00:00:00" &&
		mac.String() == c.MAC && c.MachineID == "PC-"+strings.ToUpper(strings.ReplaceAll(c.MAC, ":", "")) &&
		batchID.MatchString(c.BatchID) && area.MatchString(c.Area) && siteID.MatchString(c.SiteID) &&
		lowerHex(c.Tid, 24) && strings.Trim(c.Tid, "0") != "" && lowerHex(c.Credential, 64) &&
		model.ValidateServer(c.Server, c.TrustedLAN) == nil && model.ValidateDeployURL(c.DeployURL, c.TrustedLAN) == nil
}

func (c config) validSeat(seat string) bool {
	a, n, ok := strings.Cut(seat, "-")
	_, err := strconv.ParseUint(n, 10, 53)
	return ok && a == c.Area && seatNumber.MatchString(n) && err == nil
}
