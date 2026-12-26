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
	"os"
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

var dnsName = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)
var proxyName = regexp.MustCompile(`^[a-z0-9-]{1,63}$`)
var tokenHex = regexp.MustCompile(`^[a-f0-9]{64}$`)
var invitePattern = regexp.MustCompile(`^[A-Z2-7]{26}$`)
var codeHex = regexp.MustCompile(`^[a-f0-9]{32}$`)

func Profiles(path string) ([]Profile, error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var profiles []Profile
	if err = json.Unmarshal(data, &profiles); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, p := range profiles {
		if len(p.Host) > 253 || len(p.Gateway) > 253 || !dnsName.MatchString(p.Host) || !dnsName.MatchString(p.Gateway) || p.Host == p.Gateway || !proxyName.MatchString(p.Proxy) || !tokenHex.MatchString(p.Token) || seen[p.Host] || seen[p.Gateway] || seen[p.Token] {
			return nil, errors.New("invalid or reused gateway profile")
		}
		seen[p.Host], seen[p.Gateway], seen[p.Token] = true, true, true
	}
	return profiles, nil
}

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
	if r.Method != "GET" && s.Zone.Prefix(form.Host) != "" {
		s.approve(w, r, form.Host, form.Name, form.Code, false)
		return
	}
	if form.Name != "" {
		w.WriteHeader(400)
		return
	}
	list := []target{}
	for _, p := range s.Profiles {
		if r.Method != "GET" && form.Host != p.Host {
			continue
		}
		var lastSeen *time.Time
		err := s.db.QueryRowContext(r.Context(), "SELECT last_seen FROM devices WHERE name=$1", p.Host).Scan(&lastSeen)
		claimed := err == nil
		if !claimed && !errors.Is(err, sql.ErrNoRows) {
			w.WriteHeader(503)
			return
		}
		now := time.Now()
		pending := e.pending[p.Host].until.After(now)
		if r.Method == "GET" {
			t := target{Host: p.Host, Claimed: claimed, Pending: pending, LastSeen: lastSeen, sample: sample{State: "unregistered"}}
			if pending {
				until := e.pending[p.Host].until
				t.PendingUntil = &until
			}
			if claimed {
				t.sample = s.Monitor.current(p.Host, now)
			}
			list = append(list, t)
			continue
		}
		if claimed {
			w.WriteHeader(409)
			return
		}
		if r.Method == "DELETE" {
			delete(e.pending, p.Host)
			w.WriteHeader(204)
			return
		}
		if pending {
			w.WriteHeader(409)
			return
		}
		e.pending[p.Host] = grant{code: form.Code, until: now.Add(5 * time.Minute)}
		w.WriteHeader(204)
		return
	}
	if r.Method != "GET" {
		w.WriteHeader(404)
		return
	}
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
		var p Profile
		if g.name != "" && s.Zone.Prefix(host) != "" {
			p = Profile{Host: host, Gateway: host, Proxy: s.Zone.Prefix(host)}
		} else {
			for _, fixed := range s.Profiles {
				if fixed.Host == host {
					p = fixed
					break
				}
			}
			if p.Host == "" {
				continue
			}
		}
		digest := sha256.Sum256([]byte(code))
		var err error
		if g.name != "" {
			p, err = s.register(r.Context(), host, g, digest[:])
		} else {
			var id int64
			err = s.db.QueryRowContext(r.Context(), "INSERT INTO devices(name,approval_digest,registered_at) VALUES ($1,$2,now()) ON CONFLICT DO NOTHING RETURNING id", host, digest[:]).Scan(&id)
		}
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
