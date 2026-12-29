package server

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"hcb/deploy/internal/model"
)

func (s *Server) dashboard(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	// A paused transfer can cross its warning threshold even if nobody
	// reports progress. Refresh only snapshots that contain a live plan.
	now := s.now()
	if s.cache.rev == s.db.revision && s.cache.refreshAt > 0 && now >= s.cache.refreshAt {
		s.db.revision++
	}
	etag := fmt.Sprintf(`"%s-%d"`, s.epoch, s.db.revision)
	w.Header().Set("ETag", etag)
	if r.Header.Get("If-None-Match") == etag {
		s.mu.Unlock()
		respond(w, 304, nil)
		return
	}
	rev := s.db.revision
	data := s.cache.body
	if rev != s.cache.rev {
		d := model.Dashboard{Summary: s.summary(nil), Revision: rev, Images: s.catalog, Pairings: []model.Pairing{}, Activity: []model.Activity{}, DeployURL: s.cfg.BaseURL, PXE: s.cfg.BootDir != "" || s.demo, Demo: s.demo, TrustedLAN: s.cfg.TrustedLAN}
		if d.Images == nil {
			d.Images = []model.CatalogImage{}
		}
		for _, p := range s.db.keys {
			d.Pairings = append(d.Pairings, p.Pairing)
		}
		sort.Slice(d.Pairings, func(i, j int) bool { return d.Pairings[i].ExpiresAt > d.Pairings[j].ExpiresAt })
		for i := len(s.db.activity) - 1; i >= 0; i-- {
			d.Activity = append(d.Activity, s.db.activity[i])
		}
		var refreshAt int64
		for _, b := range d.Batches {
			if b.HTTPPlan != nil {
				if refreshAt == 0 {
					refreshAt = now + 15000
				}
				if b.ExpiresAt > now {
					refreshAt = min(refreshAt, b.ExpiresAt)
				}
			}
		}
		s.mu.Unlock()
		var err error
		data, err = json.Marshal(d)
		if err != nil {
			fail(w, err)
			return
		}
		s.mu.Lock()
		if s.db.revision == rev {
			s.cache.body = data
			s.cache.rev = rev
			s.cache.refreshAt = refreshAt
		}
	}
	s.mu.Unlock()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(data)
}
func csvText(v string) string {
	first := strings.TrimSpace(v)
	if first != "" && strings.ContainsAny(first[:1], "=+-@") || strings.ContainsAny(v, "\t\n\r") {
		return "'" + v
	}
	return v
}
func (s *Server) export(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	v := s.db.summary(nil)
	s.mu.Unlock()
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="hcb-deploy.csv"`)
	_, _ = w.Write([]byte{0xef, 0xbb, 0xbf})
	out := csv.NewWriter(w)
	out.UseCRLF = true
	defer out.Flush()
	_ = out.Write([]string{"登记序号", "机器编号", "MAC", "主机序列号", "主机名", "临时地址", "地址配置", "分配地址", "实测地址", "座位", "批次", "赛点", "区域", "磁盘", "硬盘序列号", "硬盘字节数", "状态", "阶段", "Agent 邀请", "最后上报时间"})
	batches := map[string]model.Batch{}
	for _, b := range v.Batches {
		batches[b.ID] = b
	}
	for _, m := range v.Machines {
		b := batches[m.BatchID]
		row := []string{strconv.FormatInt(m.Order, 10), m.MachineID, m.MAC, m.Serial, m.Hostname, m.Source, m.Network.Mode, m.Network.Address, m.Report.IP, m.Seat, b.Name, b.SiteID, b.Area, m.Disk.Name, m.Disk.Serial, strconv.FormatInt(m.Disk.Size, 10), m.State, m.Report.Phase, m.Enrollment, time.UnixMilli(m.SeenAt).UTC().Format(time.RFC3339)}
		for i, value := range row {
			row[i] = csvText(value)
		}
		if out.Write(row) != nil {
			return
		}
	}
}
