package server

import (
	"errors"
	"fmt"
	"net/http"

	"hcb/deploy/internal/model"
)

type pairRequest struct {
	model.Scope
	Minutes int `json:"minutes"`
}

func (s *Server) pair(_ *http.Request, v pairRequest) (any, error) {
	if err := s.validateScope(v.Scope); err != nil {
		return nil, err
	}
	if v.Minutes < 5 || v.Minutes > 1440 {
		return nil, errors.New("配对有效时间为 5 至 1440 分钟")
	}
	if len(s.db.keys) >= 512 {
		return nil, errors.New("配对数量已达上限，请撤销不用的配对")
	}
	secret := key(32)
	p := pairing{Pairing: model.Pairing{Scope: v.Scope, ID: key(12), ExpiresAt: s.now() + int64(v.Minutes)*60000}, Hash: fingerprint(secret)}
	if err := s.commit(change{Keys: []pairing{p}, Log: []model.Activity{s.event("pair", v.SiteID+" · "+p.ID, "")}}); err != nil {
		return nil, err
	}
	return map[string]any{"id": p.ID, "token": secret, "expiresAt": p.ExpiresAt}, nil
}

type removeKey struct {
	ID string `json:"id"`
}

func (s *Server) unpair(_ *http.Request, v removeKey) (any, error) {
	if _, ok := s.db.keys[v.ID]; !ok {
		return nil, errors.New("该配对不存在或已失效")
	}
	return nil, s.commit(change{RemoveKey: v.ID, Log: []model.Activity{s.event("unpair", v.ID, "")}})
}

func (s *Server) matchScope(r *http.Request, scope model.Scope) error {
	secret := bearer(r)
	for _, p := range s.db.keys {
		if authorized(p.Hash, secret) && p.ExpiresAt > s.now() {
			if p.Scope != scope {
				return errScope
			}
			return nil
		}
	}
	return errAuth
}
func (s *Server) desk(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	scope := model.Scope{Server: q.Get("server"), Tid: q.Get("tid"), SiteID: q.Get("siteId")}
	if len(q) != 3 || len(q["server"]) != 1 || len(q["tid"]) != 1 || len(q["siteId"]) != 1 {
		fail(w, errScope)
		return
	}
	s.mu.Lock()
	if err := s.matchScope(r, scope); err != nil {
		s.mu.Unlock()
		fail(w, err)
		return
	}
	result := s.db.summary(&scope)
	s.mu.Unlock()
	respond(w, 200, result)
}
func (s *Server) enroll(r *http.Request, v model.Enroll) (any, error) {
	if err := s.matchScope(r, v.Scope); err != nil {
		return nil, err
	}
	b, ok := s.db.batches[v.DeployBatchID]
	if !ok || b.Scope != v.Scope || b.Area != v.PairArea {
		return nil, errScope
	}
	if b.State != "draft" {
		return nil, errors.New("请在授权写盘前下发邀请")
	}
	now := s.now()
	if v.ExpiresAt <= now || v.ExpiresAt > now+181*60*1000 || !idFormat.MatchString(v.BatchID) || len(v.Tokens) == 0 || len(v.Tokens) > maxTargets || len(v.Revisions) != len(v.Tokens) {
		return nil, errors.New("邀请期限、批次或设备数量不正确")
	}
	accepted := make([]string, 0, len(v.Tokens))
	claimed := map[string]bool{}
	tokens := map[string]bool{}
	for _, m := range s.db.stations {
		if m.EnrollBatchID == v.BatchID {
			return nil, errors.New("该邀请批次已处理")
		}
		if m.Invitation != "" {
			tokens[m.Invitation] = true
		}
	}
	var c change
	for _, t := range v.Tokens {
		m, ok := s.db.stations[t.MachineID]
		if !ok || m.BatchID != b.ID {
			return nil, errScope
		}
		if m.State != "staged" || m.Revision != v.Revisions[t.MachineID] || m.Enrollment != "" && m.EnrollmentExpires > now ||
			claimed[t.MachineID] || !tokenFormat.MatchString(t.Token) || tokens[t.Token] {
			return nil, errors.New("邀请冲突或设备已变化，未写入任何凭据")
		}
		claimed[t.MachineID], tokens[t.Token] = true, true
		m.Enrollment = "pending"
		m.EnrollBatchID = v.BatchID
		m.EnrollmentExpires = v.ExpiresAt
		m.Invitation = t.Token
		m.Revision++
		accepted = append(accepted, m.MachineID)
		c.Stations = append(c.Stations, m)
	}
	c.Log = []model.Activity{s.event("enroll", fmt.Sprintf("接收 %d 台设备的邀请 · %s", len(accepted), v.BatchID), b.ID)}
	if err := s.commit(c); err != nil {
		return nil, err
	}
	return map[string]any{"accepted": accepted}, nil
}

type revocation struct {
	model.Scope
	BatchID string `json:"batchId"`
}

func (s *Server) revoke(r *http.Request, v revocation) (any, error) {
	if err := s.matchScope(r, v.Scope); err != nil {
		return nil, err
	}
	if !idFormat.MatchString(v.BatchID) {
		return nil, errors.New("缺少邀请批次")
	}
	var c change
	for _, m := range s.db.stations {
		if m.EnrollBatchID == v.BatchID && m.Enrollment == "pending" && s.db.batches[m.BatchID].Scope == v.Scope {
			m.clearEnrollment()
			m.Revision++
			c.Stations = append(c.Stations, m)
		}
	}
	if len(c.Stations) == 0 {
		return nil, nil
	}
	c.Log = []model.Activity{s.event("revoke", fmt.Sprintf("撤回 %d 台设备的未领取邀请 · %s", len(c.Stations), v.BatchID), c.Stations[0].BatchID)}
	return nil, s.commit(c)
}
