package server

import (
	"crypto/sha256"
	"database/sql"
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

// Each target has a dedicated FRP instance and a separate, operator-provisioned token.
// Only the device that proves possession of the local nonce can receive a profile.
type Profile struct {
	Host    string `json:"host"`
	Gateway string `json:"gateway"`
	Proxy   string `json:"proxy"`
	Token   string `json:"token"`
}

var dnsName = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)
var proxyName = regexp.MustCompile(`^[a-z0-9-]{1,63}$`)
var tokenHex = regexp.MustCompile(`^[a-f0-9]{64}$`)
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
	code  string
	until time.Time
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
	sample
	LastSeen *time.Time `json:"lastSeen,omitempty"`
	Host     string     `json:"host"`
	Claimed  bool       `json:"claimed"`
	Pending  bool       `json:"pending"`
}

func (s *server) targets(w http.ResponseWriter, r *http.Request) {
	if !s.admin(w, r) {
		return
	}
	var form struct{ Host, Code string }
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
	if e.pending == nil {
		e.pending = map[string]grant{}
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
		for _, g := range e.pending {
			if g.until.After(now) && g.code == form.Code {
				w.WriteHeader(409)
				return
			}
		}
		e.pending[p.Host] = grant{form.Code, now.Add(5 * time.Minute)}
		w.WriteHeader(204)
		return
	}
	if r.Method != "GET" {
		w.WriteHeader(404)
		return
	}
	respond(w, list)
}

func (s *server) redeem(w http.ResponseWriter, r *http.Request) {
	var form struct{ Nonce string }
	if !readJSON(w, r, &form) {
		return
	}
	if !tokenHex.MatchString(form.Nonce) {
		w.WriteHeader(400)
		return
	}
	hash := sha256.Sum256([]byte(form.Nonce))
	code := hex.EncodeToString(hash[:16])
	e := &s.enrollment
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, p := range s.Profiles {
		g := e.pending[p.Host]
		if g.code != code || !g.until.After(time.Now()) {
			continue
		}
		var id int64
		err := s.db.QueryRowContext(r.Context(), "INSERT INTO devices(name) VALUES ($1) ON CONFLICT(name) DO NOTHING RETURNING id", p.Host).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			delete(e.pending, p.Host)
			w.WriteHeader(409)
			return
		}
		if err != nil {
			w.WriteHeader(503)
			return
		}
		delete(e.pending, p.Host)
		respond(w, p)
		return
	}
	// Indistinguishable responses for unapproved, cancelled, expired and spent codes.
	w.WriteHeader(202)
}
