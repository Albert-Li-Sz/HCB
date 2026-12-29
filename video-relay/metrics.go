package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"slices"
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

type streamSource struct {
	Contest string `json:"contest"`
	Device  string `json:"device"`
	Title   string `json:"title,omitempty"`
	Label   string `json:"label,omitempty"`
	Stream  string `json:"stream"`
}

type streamInfo struct {
	publisher *peer
	Listeners int64
	RX, TX    uint64
}

func (p *peer) sourcePrefix() ([]byte, error) {
	if stored := p.sourceJSON.Load(); stored != nil {
		return *stored, nil
	}
	data, err := json.Marshal(streamSource{Contest: p.contest, Device: p.device, Title: p.title, Label: p.label, Stream: p.stream})
	if err != nil {
		return nil, err
	}
	data = data[:len(data)-1]
	p.sourceJSON.Store(&data)
	return data, nil
}

// The publisher names are immutable. Snapshot the pointers under the router
// lock, then sort and read their atomic counters outside it. Never publish an
// old roster if a negotiation completed while the list was being sorted.
func (r *router) publishers() []*peer {
	r.mu.Lock()
	if ordered := r.ordered; ordered != nil {
		r.mu.Unlock()
		return ordered
	}
	version := r.rosterVersion
	ordered := make([]*peer, 0, len(r.peers)-r.viewers)
	for _, p := range r.peers {
		if p.parent == nil {
			ordered = append(ordered, p)
		}
	}
	r.mu.Unlock()
	slices.SortFunc(ordered, func(a, b *peer) int {
		if a.contest != b.contest {
			return strings.Compare(a.contest, b.contest)
		}
		if a.device != b.device {
			return strings.Compare(a.device, b.device)
		}
		return strings.Compare(a.stream, b.stream)
	})
	r.mu.Lock()
	if r.rosterVersion == version {
		r.ordered = ordered
	}
	r.mu.Unlock()
	return ordered
}
func (r *router) streams() []streamInfo {
	ordered := r.publishers()
	entries := make([]streamInfo, len(ordered))
	for i, p := range ordered {
		entries[i] = streamInfo{
			publisher: p,
			Listeners: p.listeners.Load(), RX: p.rx.Load(), TX: p.tx.Load(),
		}
	}
	return entries
}

type sampler struct {
	sync.Mutex
	last        time.Time
	process     int64
	total, idle uint64
	snapshot    []byte
}

// The same Chinese labels and device IDs often survive thousands of samples.
// Let encoding/json handle every string and omit-empty rule once per change.
// Only the three integer counters need formatting on every tick. The immutable
// output can still be in use by slower writers when the next sample is built.
func (m *sampler) encode(facts map[string]any, rows []streamInfo) ([]byte, error) {
	header, err := json.Marshal(facts)
	if err != nil {
		return nil, err
	}
	body := make([]byte, 0, max(len(m.snapshot), len(header)+len(rows)*220+16))
	body = append(body, header[:len(header)-1]...)
	body = append(body, `,"streams":[`...)
	for i := range rows {
		row := &rows[i]
		prefix, err := row.publisher.sourcePrefix()
		if err != nil {
			return nil, err
		}
		if i > 0 {
			body = append(body, ',')
		}
		body = append(body, prefix...)
		body = append(body, `,"viewers":`...)
		body = strconv.AppendInt(body, row.Listeners, 10)
		body = append(body, `,"rx":`...)
		body = strconv.AppendUint(body, row.RX, 10)
		body = append(body, `,"tx":`...)
		body = strconv.AppendUint(body, row.TX, 10)
		body = append(body, '}')
	}
	return append(body, ']', '}', '\n'), nil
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

// Every panel request must still verify its own Hydro grant. Only the
// resulting read-only node sample is shared during the one-second window.
func (s *server) snapshot() ([]byte, error) {
	m := &s.panel.metrics
	m.Lock()
	defer m.Unlock()
	if time.Since(m.last) < time.Second {
		return m.snapshot, nil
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
	free, reserved, issue := s.recordingStatus()
	data, err := m.encode(map[string]any{
		"at": now.UnixMilli(), "cpu": cpu, "processCPU": total == 0, "cores": runtime.NumCPU(), "used": used, "ram": ram,
		"rx": rx, "tx": tx, "network": network, "free": free, "diskOK": issue != "disk", "reserve": s.reserve,
		"recordable": issue == "", "recordingIssue": issue, "reserved": reserved,
		"pending": s.pending.Load(), "failed": s.failed.Load(), "copied": s.copied.Load(),
		"storage": s.publicDestination(), "node": s.panel.base, "hydro": s.origin,
		"uptime": fmt.Sprint(time.Since(started).Round(time.Second)),
	}, s.streams())
	if err != nil {
		m.last = time.Time{}
		return nil, err
	}
	m.snapshot = data
	return data, nil
}

var started = time.Now()
