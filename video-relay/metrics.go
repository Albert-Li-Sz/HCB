package main

import (
	"bufio"
	"fmt"
	"os"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// RTP handlers only write their own counters. Fold retired publishers into
// the lifetime total in detachLocked, away from the packet forwarding path.
func (r *router) totals() (int, int, uint64, uint64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	rx, tx := r.rx.Load(), r.tx.Load()
	for _, p := range r.peers {
		if p.parent == nil {
			rx += p.rx.Load()
			tx += p.tx.Load()
		}
	}
	return len(r.peers) - r.viewers, r.viewers, rx, tx
}

type streamInfo struct {
	Contest   string `json:"contest"`
	Device    string `json:"device"`
	Title     string `json:"title,omitempty"`
	Label     string `json:"label,omitempty"`
	Stream    string `json:"stream"`
	Listeners int64  `json:"viewers"`
	RX        uint64 `json:"rx"`
	TX        uint64 `json:"tx"`
}

func (r *router) streams() []streamInfo {
	r.mu.Lock()
	entries := make([]streamInfo, 0, len(r.peers)-r.viewers)
	for _, p := range r.peers {
		if p.parent == nil {
			entries = append(entries, streamInfo{Contest: p.contest, Device: p.device, Title: p.title, Label: p.label,
				Stream: p.stream, Listeners: p.listeners.Load(), RX: p.rx.Load(), TX: p.tx.Load()})
		}
	}
	r.mu.Unlock()
	sort.Slice(entries, func(i, j int) bool {
		a, b := entries[i], entries[j]
		if a.Contest != b.Contest {
			return a.Contest < b.Contest
		}
		if a.Device != b.Device {
			return a.Device < b.Device
		}
		return a.Stream < b.Stream
	})
	return entries
}

type sampler struct {
	sync.Mutex
	last        time.Time
	process     int64
	total, idle uint64
	snapshot    map[string]any
}

func num(s string) uint64 { x, _ := strconv.ParseUint(s, 10, 64); return x }
func procCPU() (uint64, uint64) {
	f, err := os.Open("/proc/stat")
	if err != nil {
		return 0, 0
	}
	defer f.Close()
	scan := bufio.NewScanner(f)
	if !scan.Scan() {
		return 0, 0
	}
	v := strings.Fields(scan.Text())
	if len(v) < 6 {
		return 0, 0
	}
	var total uint64
	for _, x := range v[1:min(len(v), 9)] {
		total += num(x)
	}
	return total, num(v[4]) + num(v[5])
}
func procNet() (uint64, uint64, bool) {
	data, err := os.ReadFile("/proc/net/dev")
	if err != nil {
		return 0, 0, false
	}
	var rx, tx uint64
	for _, line := range strings.Split(string(data), "\n") {
		name, counts, ok := strings.Cut(line, ":")
		if !ok || strings.TrimSpace(name) == "lo" {
			continue
		}
		fields := strings.Fields(counts)
		if len(fields) >= 9 {
			rx += num(fields[0])
			tx += num(fields[8])
		}
	}
	return rx, tx, true
}
func memory() (uint64, uint64) {
	data, _ := os.ReadFile("/proc/meminfo")
	var total, free uint64
	for _, line := range strings.Split(string(data), "\n") {
		key, rest, _ := strings.Cut(line, ":")
		if key != "MemTotal" && key != "MemAvailable" {
			continue
		}
		fields := strings.Fields(rest)
		if len(fields) == 0 {
			continue
		}
		if key == "MemTotal" {
			total = num(fields[0]) << 10
		} else {
			free = num(fields[0]) << 10
		}
	}
	if total > 0 && free <= total {
		return total - free, total
	}
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return m.Alloc, 0
}
func (s *server) snapshot() map[string]any {
	m := &s.panel.metrics
	m.Lock()
	defer m.Unlock()
	if time.Since(m.last) < time.Second {
		return m.snapshot
	}
	now := time.Now()
	total, idle := procCPU()
	var cpu any
	if m.total > 0 && total > m.total && idle >= m.idle && idle-m.idle <= total-m.total {
		cpu = 100 * (1 - float64(idle-m.idle)/float64(total-m.total))
	}
	if total == 0 {
		var usage syscall.Rusage
		if syscall.Getrusage(syscall.RUSAGE_SELF, &usage) == nil {
			current := usage.Utime.Nano() + usage.Stime.Nano()
			if m.process > 0 && current >= m.process {
				cpu = 100 * float64(current-m.process) / float64(now.Sub(m.last))
			}
			m.process = current
		}
	}
	m.total, m.idle, m.last = total, idle, now
	used, ram := memory()
	rx, tx, network := procNet()
	if !network {
		_, _, rx, tx = s.totals()
	}
	free, err := s.free()
	m.snapshot = map[string]any{
		"at": now.UnixMilli(), "cpu": cpu, "processCPU": total == 0, "cores": runtime.NumCPU(), "used": used, "ram": ram,
		"rx": rx, "tx": tx, "network": network, "free": free, "diskOK": err == nil, "reserve": s.reserve,
		"streams": s.streams(), "pending": s.pending.Load(), "failed": s.failed.Load(), "copied": s.copied.Load(),
		"storage": s.publicDestination(), "node": s.panel.base, "hydro": s.origin,
		"uptime": fmt.Sprint(time.Since(started).Round(time.Second)),
	}
	return m.snapshot
}

var started = time.Now()
