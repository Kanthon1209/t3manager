package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/Kanthon1209/t3manager/internal/auth"
	"github.com/Kanthon1209/t3manager/internal/bootstrap"
	"github.com/Kanthon1209/t3manager/internal/gateway"
)

const cookieName = "__Host-t3manager"

type Options struct {
	Zone                                      *gateway.Zone
	Monitor                                   *Monitor
	Origin, Web, Version, Revision, Downloads string
}
type server struct {
	Options
	db         *sql.DB
	limiter    limiter
	enrollment enrollment
}
type attempts struct {
	start time.Time
	count int
}
type limiter struct {
	mu   sync.Mutex
	byIP map[string]attempts
}

func (l *limiter) allow(ip string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.byIP == nil {
		l.byIP = make(map[string]attempts)
	}
	for k, v := range l.byIP {
		if now.Sub(v.start) >= time.Minute {
			delete(l.byIP, k)
		}
	}
	v, ok := l.byIP[ip]
	if !ok {
		if len(l.byIP) >= 2048 {
			return false
		}
		v.start = now
	}
	if v.count >= 8 {
		return false
	}
	v.count++
	l.byIP[ip] = v
	return true
}
func New(db *sql.DB, opt Options) http.Handler {
	s := &server{Options: opt, db: db}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /install.sh", bootstrap.Installer(opt.Origin, "install.sh", opt.Version))
	mux.HandleFunc("GET /win", bootstrap.Installer(opt.Origin, "win.ps1", opt.Version))
	mux.HandleFunc("GET /install.ps1", bootstrap.Installer(opt.Origin, "install.ps1", opt.Version))
	mux.HandleFunc("GET /api/installers/windows", s.installers)
	mux.HandleFunc("GET /api/installers/windows/{file}", s.installers)
	mux.HandleFunc("GET /api/enrollment", s.targets)
	mux.HandleFunc("POST /api/enrollment", s.targets)
	mux.HandleFunc("DELETE /api/enrollment", s.targets)
	mux.HandleFunc("POST /api/enrollment/manage", s.manage)
	mux.HandleFunc("POST /api/enrollment/device", s.device)
	mux.HandleFunc("POST /api/enrollment/invite", s.invite)
	mux.HandleFunc("POST /api/enrollment/redeem", s.redeem)
	mux.HandleFunc("GET /api/health", s.health)
	mux.HandleFunc("GET /api/session", s.session)
	mux.HandleFunc("POST /api/session", s.login)
	mux.HandleFunc("DELETE /api/session", s.logout)
	mux.Handle("GET /_next/static/", http.FileServer(http.Dir(opt.Web)))
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		http.ServeFile(w, r, filepath.Join(opt.Web, "index.html"))
	})
	mux.HandleFunc("GET /favicon.svg", func(w http.ResponseWriter, r *http.Request) {
		http.ServeFile(w, r, filepath.Join(opt.Web, "favicon.svg"))
	})
	mux.HandleFunc("GET /icon.svg", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, filepath.Join(opt.Web, "icon.svg")) })
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Cache-Control", "no-store")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		if r.Method == "POST" || r.Method == "DELETE" {
			if r.Header.Get("Origin") != opt.Origin {
				w.WriteHeader(403)
				return
			}
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		mux.ServeHTTP(w, r.WithContext(ctx))
	})
}
func respond(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
func (s *server) health(w http.ResponseWriter, r *http.Request) {
	var ready bool
	if err := s.db.QueryRowContext(r.Context(), "SELECT EXISTS(SELECT 1 FROM administrators WHERE username='admin')").Scan(&ready); err != nil || !ready {
		w.WriteHeader(503)
		return
	}
	respond(w, map[string]string{"status": "ok", "version": s.Version, "revision": s.Revision})
}
func (s *server) login(w http.ResponseWriter, r *http.Request) {
	ip := net.ParseIP(r.Header.Get("X-Real-IP"))
	if ip == nil {
		host, _, _ := net.SplitHostPort(r.RemoteAddr)
		ip = net.ParseIP(host)
	}
	if !s.limiter.allow(ip.String(), time.Now()) {
		w.Header().Set("Retry-After", "60")
		w.WriteHeader(429)
		return
	}
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if media != "application/json" {
		w.WriteHeader(415)
		return
	}
	var body struct {
		Username string
		Password string
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	dec.DisallowUnknownFields()
	if dec.Decode(&body) != nil || dec.Decode(new(any)) != io.EOF || strings.TrimSpace(body.Username) == "" || body.Password == "" {
		w.WriteHeader(400)
		return
	}
	token, until, err := auth.Login(r.Context(), s.db, body.Username, body.Password)
	if errors.Is(err, auth.ErrDenied) {
		w.WriteHeader(401)
		return
	}
	if err != nil {
		w.WriteHeader(503)
		return
	}
	http.SetCookie(w, sessionCookie(token, until))
	w.WriteHeader(204)
}
func sessionCookie(value string, expires time.Time) *http.Cookie {
	return &http.Cookie{Name: cookieName, Value: value, Path: "/", HttpOnly: true, Secure: true, SameSite: http.SameSiteStrictMode, Expires: expires}
}
func (s *server) session(w http.ResponseWriter, r *http.Request) {
	c, err := r.Cookie(cookieName)
	if err != nil {
		w.WriteHeader(401)
		return
	}
	name, until, err := auth.Session(r.Context(), s.db, c.Value)
	if errors.Is(err, auth.ErrDenied) {
		w.WriteHeader(401)
		return
	}
	if err != nil {
		w.WriteHeader(503)
		return
	}
	var count int
	if err = s.db.QueryRowContext(r.Context(), "SELECT count(*) FROM devices WHERE display_name IS NOT NULL AND unbound_at IS NULL").Scan(&count); err != nil {
		w.WriteHeader(503)
		return
	}
	respond(w, map[string]any{"username": name, "expiresAt": until, "devices": count, "version": s.Version})
}
func (s *server) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(cookieName); err == nil {
		if err = auth.Logout(r.Context(), s.db, c.Value); err != nil {
			w.WriteHeader(503)
			return
		}
	}
	c := sessionCookie("", time.Unix(1, 0))
	c.MaxAge = -1
	http.SetCookie(w, c)
	w.WriteHeader(204)
}
