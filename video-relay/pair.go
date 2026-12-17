package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// The operator transfers this short-lived capability once. The server key
// is only returned over the authenticated TLS connection, never in the code.
type pairing struct {
	URL     string `json:"url"`
	Backend string `json:"backend"`
	Origin  string `json:"origin"`
	Secret  string `json:"secret"`
	Expires int64  `json:"expires"`
}

func pairFile(code string) string {
	return filepath.Join(os.TempDir(), fmt.Sprintf("hcb-pair-%x", sha256.Sum256([]byte(code))))
}

func newPairing(now time.Time) (string, error) {
	base := strings.TrimRight(value("URL", ""), "/")
	info := pairing{base, strings.TrimRight(value("INTERNAL_URL", base), "/"), strings.TrimRight(value("ORIGIN", ""), "/"), "", now.Add(10 * time.Minute).Unix()}
	for i, raw := range []string{info.URL, info.Backend, info.Origin} {
		if i == 1 && raw == "http://127.0.0.1:8189" && info.URL == info.Origin+"/relay" {
			continue
		}
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
			return "", errors.New("check the HTTPS URLs and Hydro origin in Relay settings")
		}
	}
	nonce := make([]byte, 32)
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	info.Secret = base64.RawURLEncoding.EncodeToString(nonce)
	raw, err := json.Marshal(info)
	if err != nil {
		return "", err
	}
	token := "hcb1." + base64.RawURLEncoding.EncodeToString(raw)
	matches, _ := filepath.Glob(filepath.Join(os.TempDir(), "hcb-pair-*"))
	for _, path := range matches {
		if f, e := os.Stat(path); e == nil && now.Sub(f.ModTime()) > 10*time.Minute {
			_ = os.Remove(path)
		}
	}
	file, err := os.OpenFile(pairFile(token), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return "", err
	}
	return token, file.Close()
}

func (s *server) pair(w http.ResponseWriter, r *http.Request) {
	var request struct{ Token, Origin string }
	var info pairing
	if r.Method != "POST" || r.Header.Get("Origin") != "" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&request) != nil || !strings.HasPrefix(request.Token, "hcb1.") {
		bad(w, 400, "invalid pairing request")
		return
	}
	data, err := base64.RawURLEncoding.DecodeString(request.Token[5:])
	// Removing the exact digest atomically prevents two simultaneous redemptions.
	if err != nil || json.Unmarshal(data, &info) != nil || info.Expires <= time.Now().Unix() ||
		info.Origin != s.origin || request.Origin != s.origin || os.Remove(pairFile(request.Token)) != nil {
		bad(w, 403, "invalid or expired pairing")
		return
	}
	respond(w, 200, map[string]string{"key": string(s.key)})
}
