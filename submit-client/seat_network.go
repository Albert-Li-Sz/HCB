package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"time"
)

// The helper only accepts the binding confirmed by Hydro. Agent never sends
// installation credentials, an IP, an interface, or an executable command.
type seatNetworkRequest struct {
	RoomKey         string `json:"roomKey"`
	DeviceID        string `json:"deviceId"`
	BindingRevision string `json:"bindingRevision"`
	Seat            string `json:"seat"`
	Guard           string `json:"guard,omitempty"`
}

type roomSeatNetwork struct {
	apply   func(context.Context, seatNetworkRequest) string
	target  seatNetworkRequest
	state   string
	retryAt time.Time
}

func exchangeSeatNetwork(rw io.ReadWriter, request seatNetworkRequest) string {
	if json.NewEncoder(rw).Encode(request) != nil {
		return "failed"
	}
	line, err := bufio.NewReaderSize(rw, 128).ReadSlice('\n')
	var response struct {
		State string `json:"state"`
	}
	if err != nil || json.Unmarshal(line, &response) != nil {
		return "failed"
	}
	switch response.State {
	case "pending", "ready", "failed", "denied":
		return response.State
	default:
		return "failed"
	}
}

func (c *roomController) seatNetworkTarget(reply roomReply) seatNetworkRequest {
	if reply.NeedsKiosk || !reply.Online || reply.State != "waiting" && !enteredRoom(reply.roomView) {
		return seatNetworkRequest{}
	}
	return seatNetworkRequest{
		RoomKey: c.remote.key, DeviceID: reply.ID, BindingRevision: reply.BindingRevision,
		Seat: reply.Seat, Guard: c.remote.guard,
	}
}

// Called under the transition lock, only for a fresh register/status reply.
// Bind and enter responses cannot mark a network change as verified.
func (c *roomController) syncSeatNetwork(ctx context.Context, reply roomReply) {
	n := c.network
	if n == nil || c.unlocked || c.managed.BindingRevision != "" || windowRunning(c.contest) {
		return
	}
	target := c.seatNetworkTarget(reply)
	if n.target != target {
		n.target, n.state, n.retryAt = target, "", time.Time{}
	}
	if target == (seatNetworkRequest{}) || n.state == "ready" || time.Now().Before(n.retryAt) {
		return
	}
	if n.state == "checking" {
		// A fresh connection just observed the same authorized binding.
		n.state = "ready"
		return
	}
	if !roomSecretPattern.MatchString(target.RoomKey) || !contestIDPattern.MatchString(target.DeviceID) ||
		!roomSeatPattern.MatchString(target.Seat) || !roomSecretPattern.MatchString(target.BindingRevision) {
		n.state = "denied"
		return
	}
	n.state = n.apply(ctx, target)
	switch n.state {
	case "ready":
		// A reused connection might still be sourced from the setup address.
		// Hold entry until the next poll succeeds over the new interface.
		c.remote.api.http.CloseIdleConnections()
		n.state = "checking"
	case "pending":
		return
	default:
		if n.state != "denied" {
			n.state = "failed"
		}
		n.retryAt = time.Now().Add(15 * time.Second)
	}
}

func (c *roomController) seatNetworkStatus(reply roomReply) string {
	if c.network == nil {
		return ""
	}
	target := c.seatNetworkTarget(reply)
	if target == (seatNetworkRequest{}) {
		return ""
	}
	if target != c.network.target || c.network.state == "" {
		return "pending"
	}
	return c.network.state
}

func networkHeld(view roomView) bool {
	return view.Network != "" && view.Network != "ready"
}
