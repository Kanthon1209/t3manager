package server

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/Kanthon1209/t3manager/internal/auth"
)

// Only a successful one-time redemption returns the dedicated device profile.
type Profile struct {
	Host    string `json:"host"`
	Gateway string `json:"gateway"`
	Proxy   string `json:"proxy"`
	Token   string `json:"token"`
}

var tokenHex = regexp.MustCompile(`^[a-f0-9]{64}$`)
var invitePattern = regexp.MustCompile(`^[A-Z2-7]{26}$`)
var codeHex = regexp.MustCompile(`^[a-f0-9]{32}$`)

type grant struct {
	replaceID, revision int64
	invited             bool
	name                string
	code                string
	until               time.Time
}
type enrollment struct {
	mu      sync.Mutex
	pending map[string]grant
}

func (s *server) admin(w http.ResponseWriter, r *http.Request) bool {
	c, err := r.Cookie(cookieName)
	if err != nil {
		w.WriteHeader(401)
		return false
	}
	_, _, err = auth.Session(r.Context(), s.db, c.Value)
	if errors.Is(err, auth.ErrDenied) {
		w.WriteHeader(401)
		return false
	}
	if err != nil {
		w.WriteHeader(503)
		return false
	}
	return true
}
func readJSON(w http.ResponseWriter, r *http.Request, body any) bool {
	if strings.TrimSpace(strings.SplitN(r.Header.Get("Content-Type"), ";", 2)[0]) != "application/json" {
		w.WriteHeader(415)
		return false
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	d.DisallowUnknownFields()
	if d.Decode(body) != nil || d.Decode(new(any)) != io.EOF {
		w.WriteHeader(400)
		return false
	}
	return true
}

type target struct {
	device
	PendingUntil *time.Time `json:"pendingUntil,omitempty"`
	Transfer     bool       `json:"transfer,omitempty"`
	InviteUntil  *time.Time `json:"inviteUntil,omitempty"`
	Name         string     `json:"name,omitempty"`
	RevokedAt    *time.Time `json:"revokedAt,omitempty"`
	sample
	LastSeen *time.Time `json:"lastSeen,omitempty"`
	Host     string     `json:"host"`
	Claimed  bool       `json:"claimed"`
	Pending  bool       `json:"pending"`
}

// Call with the enrollment lock held. Both modes reserve the same names.
func (e *enrollment) prune(now time.Time) {
	if e.pending == nil {
		e.pending = map[string]grant{}
	}
	for host, g := range e.pending {
		if !g.until.After(now) {
			delete(e.pending, host)
		}
	}
}

func invitationCode(secret string) string {
	digest := sha256.Sum256([]byte(secret))
	return "invite:" + hex.EncodeToString(digest[:])
}

func (s *server) invite(w http.ResponseWriter, r *http.Request) {
	if !s.admin(w, r) {
		return
	}
	var form struct{ Host, Name string }
	if !readJSON(w, r, &form) {
		return
	}
	if s.Zone.Prefix(form.Host) == "" {
		w.WriteHeader(400)
		return
	}
	e := &s.enrollment
	e.mu.Lock()
	defer e.mu.Unlock()
	now := time.Now().UTC()
	e.prune(now)
	s.approve(w, r, form.Host, form.Name, "", true)
}

func (s *server) issue(w http.ResponseWriter, host, name string, id, revision int64) {
	var raw [16]byte
	rand.Read(raw[:])
	secret := base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(raw[:])
	until := time.Now().UTC().Add(15 * time.Minute)
	s.enrollment.pending[host] = grant{code: invitationCode(secret), name: name, until: until, invited: true, replaceID: id, revision: revision}
	respond(w, map[string]any{"host": host, "invite": secret, "expiresAt": until})
}

func (s *server) targets(w http.ResponseWriter, r *http.Request) {
	if !s.admin(w, r) {
		return
	}
	var form struct {
		Host, Code, Name string
		PendingUntil     *time.Time
	}
	if r.Method != "GET" && !readJSON(w, r, &form) {
		return
	}
	if r.Method == "POST" && !codeHex.MatchString(form.Code) {
		w.WriteHeader(400)
		return
	}
	e := &s.enrollment
	e.mu.Lock()
	defer e.mu.Unlock()
	now := time.Now()
	e.prune(now)
	if r.Method == "DELETE" {
		g := e.pending[form.Host]
		if (form.PendingUntil != nil && !g.until.Equal(*form.PendingUntil)) || (g.replaceID != 0 && form.PendingUntil == nil) {
			w.WriteHeader(409)
			return
		}
	}
	for _, g := range e.pending {
		if r.Method == "POST" && g.code == form.Code {
			w.WriteHeader(409)
			return
		}
	}
	if r.Method != "GET" {
		if s.Zone.Prefix(form.Host) == "" {
			w.WriteHeader(400)
			return
		}
		s.approve(w, r, form.Host, form.Name, form.Code, false)
		return
	}
	list := []target{}
	if s.Zone != nil {
		w.Header().Set("X-Workspace-Zone", s.Zone.Domain)
		var err error
		list, err = s.dynamicTargets(r.Context(), list, now)
		if err != nil {
			w.WriteHeader(503)
			return
		}
	}
	respond(w, list)
}

func (s *server) redeem(w http.ResponseWriter, r *http.Request) {
	var form struct{ Nonce, Invite string }
	if !readJSON(w, r, &form) {
		return
	}
	var code string
	switch {
	case form.Invite == "" && tokenHex.MatchString(form.Nonce):
		hash := sha256.Sum256([]byte(form.Nonce))
		code = hex.EncodeToString(hash[:16])
	case form.Nonce == "" && invitePattern.MatchString(form.Invite):
		code = invitationCode(form.Invite)
	default:
		w.WriteHeader(400)
		return
	}
	e := &s.enrollment
	e.mu.Lock()
	defer e.mu.Unlock()
	for host, g := range e.pending {
		if g.code != code || !g.until.After(time.Now()) {
			continue
		}
		if !validName(g.name) || s.Zone.Prefix(host) == "" {
			delete(e.pending, host)
			continue
		}
		digest := sha256.Sum256([]byte(code))
		p, err := s.register(r.Context(), host, g, digest[:])
		if errors.Is(err, sql.ErrNoRows) {
			delete(e.pending, host)
			w.WriteHeader(409)
			return
		}
		if err != nil {
			w.WriteHeader(503)
			return
		}
		delete(e.pending, host)
		respond(w, p)
		return
	}
	if form.Invite != "" {
		w.WriteHeader(http.StatusGone)
		return
	}
	// Indistinguishable responses for unapproved, cancelled, expired and spent codes.
	w.WriteHeader(202)
}
