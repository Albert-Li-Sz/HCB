package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Treat forwarded addresses as untrusted unless the immediate peer is
// explicitly configured. Use the rightmost untrusted hop, never the first.
func trustedProxies(spec string) ([]netip.Prefix, error) {
	var list []netip.Prefix
	if spec == "" {
		return list, nil
	}
	for _, v := range strings.Split(spec, ",") {
		p, err := netip.ParsePrefix(strings.TrimSpace(v))
		if err != nil || p.Bits() == 0 {
			return nil, fmt.Errorf("invalid HCB_RELAY_TRUSTED_PROXIES entry")
		}
		list = append(list, p)
	}
	return list, nil
}
func sourceAddress(r *http.Request, proxies []netip.Prefix) string {
	p, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil {
		return "unknown"
	}
	addr := p.Addr().Unmap()
	if len(proxies) > 0 {
		hops := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
		for i := len(hops) - 1; i >= 0; i-- {
			trusted := false
			for _, prefix := range proxies {
				if prefix.Contains(addr) {
					trusted = true
					break
				}
			}
			if !trusted {
				break
			}
			peer, e := netip.ParseAddr(strings.TrimSpace(hops[i]))
			if e != nil {
				break
			}
			addr = peer.Unmap()
		}
	}
	if addr.Is6() {
		return netip.PrefixFrom(addr, 64).Masked().String()
	}
	return addr.String()
}

type uploadUsage struct {
	count int
	bytes int64
}
type uploads struct {
	mu    sync.Mutex
	ids   map[string]bool // A canceled writer keeps its slot until its body is closed.
	usage map[string]uploadUsage
}

func (u *uploads) cancel(id string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.ids[id] {
		u.ids[id] = false
	}
}

func (u *uploads) active(id string) bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.ids[id]
}

func (u *uploads) claim(g grant, source string) (func(), int) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if _, reserved := u.ids[g.ID]; reserved {
		return nil, http.StatusConflict
	}
	if u.ids == nil {
		u.ids = map[string]bool{}
		u.usage = map[string]uploadUsage{}
	}
	// Old signed tickets share a bounded compatibility bucket per source.
	limits := map[string]uploadUsage{"all": {256, 1 << 30}, "ip/" + source: {64, 256 << 20}}
	if g.Device != "" {
		limits["device/"+g.Device] = uploadUsage{8, 64 << 20}
	} else {
		limits["legacy/"+source] = uploadUsage{16, 128 << 20}
	}
	for k, max := range limits {
		v := u.usage[k]
		if v.count >= max.count || v.bytes+g.Size > max.bytes {
			return nil, http.StatusTooManyRequests
		}
	}
	u.ids[g.ID] = true
	for k := range limits {
		v := u.usage[k]
		v.count++
		v.bytes += g.Size
		u.usage[k] = v
	}
	return func() {
		u.mu.Lock()
		defer u.mu.Unlock()
		delete(u.ids, g.ID)
		for k := range limits {
			v := u.usage[k]
			v.count--
			v.bytes -= g.Size
			if v.count == 0 {
				delete(u.usage, k)
			} else {
				u.usage[k] = v
			}
		}
	}, 0
}

type loginWindow struct {
	until    time.Time
	bySource map[string]int
	total    int
}

// Caller holds panel.mu. New source keys cannot outgrow the global limit.
func (w *loginWindow) admit(source string, now time.Time) bool {
	if !now.Before(w.until) {
		*w = loginWindow{now.Add(time.Minute), map[string]int{}, 0}
	}
	if w.bySource[source] >= 12 || w.total >= 120 {
		return false
	}
	w.total++
	w.bySource[source]++
	return true
}

// Hydro accepts a 64-hex-character state. Bind its timestamp and nonce to
// this node and derive a separate browser proof. Only a Hydro-approved state
// needs a replay entry; starting a login never occupies a grant slot.
func (a *panel) loginMAC(purpose, stringData string) string {
	mac := hmac.New(sha256.New, a.challengeKey)
	mac.Write([]byte(purpose + "\x00" + stringData))
	return hex.EncodeToString(mac.Sum(nil))
}
func (a *panel) challenge(now time.Time) (string, string) {
	data := fmt.Sprintf("%08x", now.Add(5*time.Minute).Unix()) + secret()[:24]
	state := data + a.loginMAC("state", data)[:32]
	return state, a.loginMAC("browser", state)
}

func (a *panel) validState(state string, now time.Time) (time.Time, bool) {
	if !hexSecret.MatchString(state) || len(a.challengeKey) == 0 {
		return time.Time{}, false
	}
	expiry, err := strconv.ParseInt(state[:8], 16, 64)
	end := time.Unix(expiry, 0)
	return end, err == nil && end.After(now) && hmac.Equal([]byte(state[32:]), []byte(a.loginMAC("state", state[:32])[:32]))
}
