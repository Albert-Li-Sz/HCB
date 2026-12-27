package main

import (
	"context"
	"crypto/subtle"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
)

//go:embed room.html
var roomPage string

var roomSeatPattern = regexp.MustCompile(`^[A-Za-z0-9]{1,64}-(0[1-9]|[1-9][0-9]{1,15})$`)

type roomPortalActions interface {
	view() roomView
	bind(context.Context, string, string) (roomView, error)
	enter(context.Context) error
	logo(context.Context, string) ([]byte, string)
}

type roomPortal struct {
	host, origin, cookie string
	actions              roomPortalActions
	mu                   sync.Mutex
	bootstrap, session   string
	ready                chan struct{}
}

func newRoomPortal(host string, actions roomPortalActions) (*roomPortal, error) {
	id, err := newRoomSecret()
	if err != nil {
		return nil, err
	}
	return &roomPortal{host: host, origin: "http://" + host, cookie: "hcb_room_" + id[:24], actions: actions}, nil
}

func (p *roomPortal) browserURL() (string, error) {
	credential, err := newRoomSecret()
	if err != nil {
		return "", err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.bootstrap = credential
	p.session = ""
	p.ready = make(chan struct{})
	return p.origin + "/#" + credential, nil
}

func (p *roomPortal) initialized() <-chan struct{} {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.ready
}

func localJSON(w http.ResponseWriter, r *http.Request, value any) bool {
	format, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if format != "application/json" {
		return false
	}
	reader := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	reader.DisallowUnknownFields()
	return reader.Decode(value) == nil && reader.Decode(new(any)) == io.EOF
}

func roomJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func roomLocalError(w http.ResponseWriter, err error) {
	var remote roomServerError
	status := http.StatusBadGateway
	if errors.As(err, &remote) {
		switch remote.status {
		case http.StatusBadRequest, http.StatusForbidden, http.StatusConflict, http.StatusTooManyRequests, http.StatusServiceUnavailable:
			status = remote.status
		}
	}
	roomJSON(w, status, map[string]string{"error": err.Error()})
}

func (p *roomPortal) authorize(r *http.Request) bool {
	cookie, err := r.Cookie(p.cookie)
	if err != nil {
		return false
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.session != "" && subtle.ConstantTimeCompare([]byte(cookie.Value), []byte(p.session)) == 1
}

func (p *roomPortal) init(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Token string `json:"token"`
	}
	if !localJSON(w, r, &input) || !roomSecretPattern.MatchString(input.Token) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.bootstrap == "" || subtle.ConstantTimeCompare([]byte(p.bootstrap), []byte(input.Token)) != 1 {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	session, err := newRoomSecret()
	if err != nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	p.bootstrap = ""
	p.session = session
	close(p.ready)
	http.SetCookie(w, &http.Cookie{
		Name: p.cookie, Value: session, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode,
	})
	w.WriteHeader(http.StatusNoContent)
}

func (p *roomPortal) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || !net.ParseIP(peer).IsLoopback() || r.Host != p.host {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	if origin := r.Header.Get("Origin"); (origin != "" || r.Method == http.MethodPost) && origin != p.origin {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	if r.URL.Path == "/" && r.Method == http.MethodGet {
		nonce, err := newRoomSecret()
		if err != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+
			"'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
		_, _ = io.WriteString(w, strings.ReplaceAll(roomPage, "__HCB_ROOM_CSP__", nonce))
		return
	}
	if r.URL.Path == "/init" && r.Method == http.MethodPost {
		p.init(w, r)
		return
	}
	if !p.authorize(r) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	switch {
	case r.URL.Path == "/status" && r.Method == http.MethodGet:
		roomJSON(w, http.StatusOK, p.actions.view())
	case r.URL.Path == "/logo" && r.Method == http.MethodGet:
		if logo, contentType := p.actions.logo(r.Context(), r.URL.Query().Get("v")); len(logo) != 0 {
			w.Header().Set("Content-Type", contentType)
			_, _ = w.Write(logo)
			return
		}
		w.WriteHeader(http.StatusNotFound)
	case r.URL.Path == "/bind" && r.Method == http.MethodPost:
		var input struct {
			Seat     string `json:"seat"`
			FromSeat string `json:"fromSeat"`
		}
		if !localJSON(w, r, &input) || !roomSeatPattern.MatchString(input.Seat) ||
			(input.FromSeat != "" && !roomSeatPattern.MatchString(input.FromSeat)) {
			roomLocalError(w, roomServerError{status: http.StatusBadRequest})
			return
		}
		view, err := p.actions.bind(r.Context(), input.Seat, input.FromSeat)
		if err != nil {
			roomLocalError(w, err)
			return
		}
		roomJSON(w, http.StatusOK, view)
	case r.URL.Path == "/enter" && r.Method == http.MethodPost:
		if !localJSON(w, r, &struct{}{}) {
			roomLocalError(w, roomServerError{status: http.StatusBadRequest})
			return
		}
		if err := p.actions.enter(r.Context()); err != nil {
			roomLocalError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}
