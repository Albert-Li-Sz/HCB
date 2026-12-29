package server

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"net/url"

	"hcb/deploy/internal/model"
)

// Demo runs the same management API in memory, with no PXE, device routes,
// image files, multicast sockets or persistent grants. Only bind to loopback.
func Demo(ctx context.Context, base string, count int) (*Server, string, error) {
	cfg := Config{BaseURL: base, TrustedLAN: true}
	if err := validateURL(cfg); err != nil {
		return nil, "", err
	}
	u, _ := url.Parse(base)
	if !netip.MustParseAddr(u.Hostname()).IsLoopback() || count < 1 || count > maxMachines {
		return nil, "", errors.New("演练只允许本机回环地址与 1 到 8192 台模拟设备")
	}
	s := newServer(ctx, cfg)
	s.demo = true
	admin := key(32)
	s.adminHash = fingerprint(admin)
	const diskSize = 256_060_514_304
	for _, entry := range []struct {
		name, kind string
		size       int64
	}{
		{"HCB-Contest-24.04.5-amd64.iso", "iso", 7_605_452_800}, {"HCB-Lab-UEFI.hcbimg", "clone", 8_732_213_248},
	} {
		sum := fingerprint("demo:" + entry.name)
		img := model.CatalogImage{Name: entry.name, Image: model.Image{ID: sum, Kind: entry.kind, SHA256: sum, Size: entry.size}}
		if entry.kind == "clone" {
			img.DiskBytes = diskSize
			img.Sector = 512
		}
		s.resources[sum] = resource{CatalogImage: img}
		s.catalog = append(s.catalog, img)
	}
	now := s.now()
	for i := 1; i <= count; i++ {
		mac := fmt.Sprintf("02:48:43:42:%02x:%02x", i/256, i%256)
		serial := fmt.Sprintf("LAB%05d", i)
		available := int64(14 << 30)
		inv := model.Inventory{MAC: mac, Serial: serial, CPU: "Intel Core i5-12500", Firmware: "UEFI", NIC: "enp3s0", RAM: 16 << 30,
			AvailableRAM: &available,
			Disks:        []model.Disk{{Name: "/dev/nvme0n1", Serial: "NVME-" + serial, Size: diskSize, Sector: 512, Model: "NVMe SSD 256GB"}}}
		p := i + 99
		source := fmt.Sprintf("10.20.%d.%d", p/256, p%256)
		m := model.Machine{MachineID: machineID(mac), Order: int64(i), Revision: 1, Inventory: inv, Source: source, State: "pending", SeenAt: now}
		s.db.stations[m.MachineID] = station{Machine: m, BootHash: fingerprint(key(32))}
	}
	s.db.order = int64(count)
	s.db.activity = []model.Activity{s.event("register", fmt.Sprintf("%d 台模拟设备已登记", count), "")}
	s.run()
	return s, admin, nil
}

func (s *Server) simulate(now int64) {
	changed := false
	for id, b := range s.db.batches {
		if b.State == "active" && b.Stream == "sending" {
			size := s.resources[b.ImageID].Size
			b.StreamBytes = min(b.StreamBytes+size/12+1, size)
			if b.StreamBytes == size {
				b.Stream = "sent"
			}
			s.db.batches[id] = b
			changed = true
		}
	}
	for id, m := range s.db.stations {
		b := s.db.batches[m.BatchID]
		switch m.State {
		case "reset":
			if now-m.SeenAt < 3000 {
				continue
			}
			m.State = "pending"
			m.Revision++
			m.BootHash = fingerprint(key(32))
		case "pending", "staged":
			if now-m.SeenAt < 15000 {
				continue
			}
		case "approved":
			if b.State != "active" || b.ExpiresAt <= now {
				continue
			}
			size := s.resources[b.ImageID].Size
			rep := &m.Report
			rep.BatchID = b.ID
			rep.Total = size
			switch {
			case b.Stream == "waiting":
				rep.Phase = "joined"
			case rep.Phase == "verify":
				if s.checkInvite(m, b) != nil {
					m.State = "failed"
					rep.Phase = "failed"
					rep.Message = "演练邀请已失效"
				} else {
					m.State = "installing"
					m.ClaimedAt = now
					rep.Phase = "installing"
					if m.Invitation != "" {
						m.Enrollment = "delivered"
						m.Invitation = ""
					}
				}
				m.Revision++
				m.Challenge = ""
			default:
				if b.Group != "" {
					rep.Phase = "multicast"
					rep.Bytes = b.StreamBytes
				} else {
					rep.Phase = "unicast"
					rep.Bytes = min(size, rep.Bytes+size/(8+m.Order%5)+1)
				}
				if rep.Bytes == size {
					rep.Phase = "verify"
				}
			}
		case "installing":
			elapsed := now - m.ClaimedAt
			if elapsed >= 6000+(m.Order%7)*1000 {
				m.State = "done"
				m.Revision++
				ip := plainIP(m.Network.Address)
				if ip == "" {
					ip = m.Source
				}
				m.Report = model.Report{BatchID: b.ID, IP: ip, Phase: "ready", Message: "演练自检已完成", Checks: []model.Check{
					{Name: "Agent", OK: true, Detail: "等待座位绑定"}, {Name: "网络", OK: true, Detail: ip}, {Name: "Firefox", OK: true, Detail: "比赛书签已就绪"}, {Name: "submit / printfile", OK: true, Detail: "命令可用"},
				}}
			} else if elapsed >= 4000 {
				m.Report.Phase = "rebooting"
			}
		default:
			continue
		}
		m.SeenAt = now
		s.db.stations[id] = m
		changed = true
	}
	if changed {
		s.db.revision++
	}
}
