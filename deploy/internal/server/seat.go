package server

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"hcb/deploy/internal/allocator"
	"hcb/deploy/internal/model"
)

type seatRequest struct {
	BatchID string `json:"batchId"`
	Seat    string `json:"seat"`
	Address string `json:"address,omitempty"`
}

// Only the installed root service has this credential. It independently
// validates the live Hydro seat before and after applying a new address.
// During a change we hold BOTH leases until the new address acknowledges.
func (s *Server) seat(r *http.Request, v seatRequest) (any, error) {
	id := r.PathValue("id")
	m, ok := s.db.stations[id]
	if !ok || !authorized(m.ReportHash, bearer(r)) {
		return nil, errAuth
	}
	b := s.db.batches[m.BatchID]
	if m.State != "done" || m.BatchID != v.BatchID || b.Pool.Mode != "seat-dynamic" || m.Enrollment != "delivered" {
		return nil, errScope
	}
	network, canonical, err := allocator.ForSeat(b.BatchSpec, v.Seat)
	if err != nil {
		return nil, err
	}
	reply := map[string]any{"machineId": id, "batchId": b.ID, "seat": canonical, "network": network}
	current := m.Seat == canonical && m.Network.Address == network.Address
	if strings.HasSuffix(r.URL.Path, "/confirm") {
		if v.Address != network.Address || source(r) != plainIP(network.Address) {
			return nil, errors.New("请从计划地址确认本机座位")
		}
		if current && m.RequestedIP == "" {
			return nil, nil
		}
		if m.RequestedIP != network.Address || m.RequestedSeat != canonical {
			return nil, errors.New("未找到该座位的地址预留")
		}
		m.Seat, m.Network = canonical, network
		m.Report.IP = plainIP(network.Address)
		m.RequestedIP, m.RequestedSeat = "", ""
		m.SeenAt = s.now()
		m.Revision++
		return nil, s.commit(change{Stations: []station{m}, Log: []model.Activity{s.event("seat-confirm", id+" · "+canonical+" · "+v.Address, b.ID)}})
	}
	if v.Address != "" {
		return nil, errors.New("不接受用户指定的 IP 地址")
	}
	if m.RequestedIP != "" {
		if m.RequestedIP == network.Address && m.RequestedSeat == canonical {
			return reply, nil
		}
		return nil, errors.New("上次地址切换尚未确认，请先检查原设备")
	}
	if current {
		return reply, nil
	}
	fleet, seats := s.fleet(map[string]bool{id: true})
	if owner := seats[seatKey{b.Scope, canonical}]; owner != "" {
		return nil, fmt.Errorf("座位 %s 已分配给 %s", canonical, owner)
	}
	if err := allocator.CheckAvailable(fleet, id, network.Address); err != nil {
		return nil, err
	}
	m.RequestedSeat, m.RequestedIP = canonical, network.Address
	m.SeenAt = s.now()
	m.Revision++
	if err = s.capacity([]station{m}, b); err != nil {
		return nil, err
	}
	if err = s.commit(change{Stations: []station{m}, Log: []model.Activity{s.event("seat", id+" · "+canonical+" · "+network.Address, b.ID)}}); err != nil {
		return nil, err
	}
	return reply, nil
}
