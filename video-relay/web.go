package main

import (
	_ "embed"
	"html/template"
	"net/http"
	"net/url"
)

// This page has precisely the same visibility as /healthz. Do not pass the
// server or its authenticated statistics to the template.
//
//go:embed status.html
var statusPage string

//go:embed relay-status.js
var statusJS []byte

var statusTemplate = template.Must(template.New("status").Parse(statusPage))

func adminLink(origin string) string {
	u, err := url.Parse(origin)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return ""
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost")) {
		return ""
	}
	u.Path = "/manage/hcb-relay"
	return u.String()
}

func (s *server) statusWeb(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
	w.Header().Set("X-Robots-Tag", "noindex")
	if r.URL.Path == "/relay-status.js" {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		if r.Method == http.MethodGet {
			_, _ = w.Write(statusJS)
		}
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if r.Method == http.MethodGet {
		_ = statusTemplate.Execute(w, struct {
			Hydro string
			Panel bool
		}{adminLink(s.origin), s.panel.enabled.Load()})
	}
}
