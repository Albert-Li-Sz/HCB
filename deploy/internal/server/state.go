// Package server manages a deployment station on an isolated provisioning
// network. All state changes run under the controller lock. Bulk actions
// validate the whole selection before they enter a single durable change.
package server

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"

	"hcb/deploy/internal/model"
)

const (
	maxMachines = 8192
	maxTargets  = 1000
	maxHistory  = 300
)

type station struct {
	model.Machine
	BootHash   string
	ReportHash string
	Challenge  string
	Invitation string
	// Preserve the last applied configuration until the new batch starts.
	Previous   *assignment
	LeaseScope model.Scope
}
type assignment struct {
	Scope    model.Scope
	Hostname string
	Network  model.Network
	Seat     string
}

type pairing struct {
	model.Pairing
	Hash string
}

// A change stores only modified rows. In particular, completion of a single
// computer never rewrites all 800 hardware profiles in a venue.
type change struct {
	HTTPBytesPerSecond int64            `json:"httpBytesPerSecond,omitempty"`
	Stations           []station        `json:"machines,omitempty"`
	Batches            []model.Batch    `json:"batches,omitempty"`
	Keys               []pairing        `json:"keys,omitempty"`
	Log                []model.Activity `json:"log,omitempty"`
	RemoveStation      string           `json:"removeMachine,omitempty"`
	RemoveKey          string           `json:"removeKey,omitempty"`
	Order              int64            `json:"order,omitempty"`
}
type state struct {
	httpBytesPerSecond int64
	stations           map[string]station
	batches            map[string]model.Batch
	keys               map[string]pairing
	activity           []model.Activity
	order              int64
	revision           int64
}

func newState() state {
	return state{stations: map[string]station{}, batches: map[string]model.Batch{}, keys: map[string]pairing{}, revision: 1, httpBytesPerSecond: 100 << 20}
}

func (s *state) apply(c change) {
	if c.HTTPBytesPerSecond > 0 {
		s.httpBytesPerSecond = c.HTTPBytesPerSecond
	}
	for _, m := range c.Stations {
		s.stations[m.MachineID] = m
		if m.Order > s.order {
			s.order = m.Order
		}
	}
	if c.Order > s.order {
		s.order = c.Order
	}
	for _, b := range c.Batches {
		s.batches[b.ID] = b
	}
	for _, p := range c.Keys {
		s.keys[p.ID] = p
	}
	if c.RemoveStation != "" {
		delete(s.stations, c.RemoveStation)
	}
	if c.RemoveKey != "" {
		delete(s.keys, c.RemoveKey)
	}
	s.activity = append(s.activity, c.Log...)
	if len(s.activity) > maxHistory {
		s.activity = s.activity[len(s.activity)-maxHistory:]
	}
	s.revision++
}
func (s *state) snapshot() change {
	c := change{Order: s.order, Log: s.activity, HTTPBytesPerSecond: s.httpBytesPerSecond}
	for _, m := range s.stations {
		c.Stations = append(c.Stations, m)
	}
	for _, b := range s.batches {
		c.Batches = append(c.Batches, b)
	}
	for _, p := range s.keys {
		c.Keys = append(c.Keys, p)
	}
	return c
}

// Only exported fields of model.Machine reach either dashboard. No device,
// operator, enrollment or write credentials belong in the inventory response.
func (s *state) summary(scope *model.Scope) model.Summary {
	v := model.Summary{Machines: []model.Machine{}, Batches: []model.Batch{}, HTTPBytesPerSecond: s.httpBytesPerSecond}
	for _, m := range s.stations {
		if scope == nil || s.batches[m.BatchID].Scope == *scope {
			v.Machines = append(v.Machines, m.Machine)
		}
	}
	for _, b := range s.batches {
		if scope == nil || b.Scope == *scope {
			v.Batches = append(v.Batches, b)
		}
	}
	sort.Slice(v.Machines, func(i, j int) bool { return v.Machines[i].Order < v.Machines[j].Order })
	sort.Slice(v.Batches, func(i, j int) bool {
		a, b := v.Batches[i], v.Batches[j]
		if a.CreatedAt == b.CreatedAt {
			return a.ID < b.ID
		}
		return a.CreatedAt > b.CreatedAt
	})
	return v
}

func (s *Server) event(action, detail, batch string) model.Activity {
	return model.Activity{At: s.now(), Action: action, Detail: detail, BatchID: batch}
}

func (s *Server) commit(c change) error {
	if s.storage != nil {
		if err := s.storage.append(c); err != nil {
			s.log.Printf("could not commit deployment: %v", err)
			return errBroken
		}
	}
	s.db.apply(c)
	return nil
}
func key(n int) string {
	raw := make([]byte, n)
	if _, err := rand.Read(raw); err != nil {
		panic(err)
	}
	return hex.EncodeToString(raw)
}
func fingerprint(v string) string {
	b := sha256.Sum256([]byte(v))
	return hex.EncodeToString(b[:])
}
func authorized(hash, secret string) bool {
	if len(secret) != 64 || len(hash) != 64 {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(hash), []byte(fingerprint(secret))) == 1
}
func machineID(mac string) string { return "PC-" + strings.ToUpper(strings.ReplaceAll(mac, ":", "")) }

func (m *station) clearEnrollment() {
	m.Enrollment = ""
	m.EnrollmentExpires = 0
	m.EnrollBatchID = ""
	m.Invitation = ""
}
func (s *Server) selected(target model.Selection) (station, error) {
	m, ok := s.db.stations[target.MachineID]
	if !ok || m.Revision != target.Revision {
		return station{}, fmt.Errorf("设备 %s 已变化，请刷新后核对", target.MachineID)
	}
	return m, nil
}
