package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Kanthon1209/t3manager/internal/gateway"
)

// Permissions is mounted only on the private listener. Both new certificates
// and access with an already cached certificate require an active registration.
func Permissions(db *sql.DB, zone *gateway.Zone) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /ask", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		host := r.URL.Query().Get("domain")
		if zone.Prefix(host) == "" {
			w.WriteHeader(403)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		var id, epoch int64
		var tunnel, workspace string
		predicate := "(name=$1 OR address=$1 OR browser_host=$1)"
		switch r.URL.Query().Get("mode") {
		case "tunnel":
			predicate = "name=$1"
		case "web":
			predicate = "(address=$1 OR browser_host=$1)"
		case "":
		default:
			w.WriteHeader(403)
			return
		}
		err := db.QueryRowContext(ctx, "SELECT id,route_epoch,name,browser_host FROM devices WHERE "+predicate+" AND display_name IS NOT NULL AND unbound_at IS NULL AND paused_at IS NULL", host).Scan(&id, &epoch, &tunnel, &workspace)
		if errors.Is(err, sql.ErrNoRows) {
			w.WriteHeader(403)
			return
		}
		if err != nil {
			w.WriteHeader(503)
			return
		}
		if zone.Prefix(tunnel) == "" || zone.Prefix(workspace) == "" {
			w.WriteHeader(403)
			return
		}
		w.Header().Set("X-Tunnel-Host", tunnel)
		w.Header().Set("X-Workspace-Host", workspace)
		w.Header().Set("X-Route-Epoch", strconv.FormatInt(epoch, 10))
		// Caddy needs only the status. An older relay must fail closed on aliases.
		if r.URL.Query().Get("mode") != "" || (host == tunnel && host == workspace) {
			w.Header().Set("X-Device-ID", strconv.FormatInt(id, 10))
		}
		w.WriteHeader(204)
	})
	return mux
}

func (s *server) dynamicTargets(ctx context.Context, list []target, now time.Time) ([]target, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id,revision,address,browser_host,display_name,last_seen,unbound_at,paused_at FROM devices WHERE display_name IS NOT NULL ORDER BY id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var t target
		if err = rows.Scan(&t.ID, &t.Revision, &t.Host, &t.Workspace, &t.Name, &t.LastSeen, &t.RevokedAt, &t.PausedAt); err != nil {
			return nil, err
		}
		t.Claimed = true
		t.State = "unknown"
		if t.RevokedAt == nil && t.PausedAt == nil && s.Zone.Prefix(t.Workspace) != "" {
			t.sample = s.Monitor.current(t.Workspace, now)
			if g := s.enrollment.pending[t.Host]; g.replaceID == t.ID {
				t.Transfer = true
				t.PendingUntil = &g.until
				t.InviteUntil = &g.until
			}
		}
		list = append(list, t)
	}
	for host, g := range s.enrollment.pending {
		if g.name != "" && g.replaceID == 0 {
			t := target{Host: host, Name: g.name, Pending: true, PendingUntil: &g.until, sample: sample{State: "unregistered"}}
			if g.invited {
				t.InviteUntil = &g.until
			}
			list = append(list, t)
		}
	}
	return list, rows.Err()
}

func (s *server) approve(w http.ResponseWriter, r *http.Request, host, name, code string, invite bool) {
	e := &s.enrollment
	if r.Method == "DELETE" {
		if _, ok := e.pending[host]; !ok {
			w.WriteHeader(409)
			return
		}
		delete(e.pending, host)
		w.WriteHeader(204)
		return
	}
	name = strings.TrimSpace(name)
	if !validName(name) || !s.usableAddress(host) {
		w.WriteHeader(400)
		return
	}
	if _, ok := e.pending[host]; ok {
		w.WriteHeader(409)
		return
	}
	digest := sha256.Sum256([]byte(code))
	var taken bool
	if err := s.db.QueryRowContext(r.Context(), "SELECT EXISTS(SELECT FROM devices WHERE (address=$1 AND unbound_at IS NULL) OR approval_digest=$2)", host, digest[:]).Scan(&taken); err != nil {
		w.WriteHeader(503)
		return
	}
	if taken {
		w.WriteHeader(409)
		return
	}
	if invite {
		s.issue(w, host, name, 0, 0)
		return
	}
	e.pending[host] = grant{code: code, name: name, until: time.Now().Add(5 * time.Minute)}
	w.WriteHeader(204)
}

func (s *server) revoke(w http.ResponseWriter, r *http.Request) {
	if !s.admin(w, r) {
		return
	}
	var form struct{ Host string }
	if !readJSON(w, r, &form) {
		return
	}
	if s.Zone.Prefix(form.Host) == "" {
		w.WriteHeader(404)
		return
	}
	// Legacy clients can only target an original, unchanged binding by host.
	e := &s.enrollment
	e.mu.Lock()
	defer e.mu.Unlock()
	m := mutation{Host: form.Host, Action: "revoke"}
	err := s.db.QueryRowContext(r.Context(), "SELECT id,revision FROM devices WHERE name=$1 AND address=$1 AND revision=1 AND unbound_at IS NULL", form.Host).Scan(&m.ID, &m.Revision)
	if errors.Is(err, sql.ErrNoRows) {
		w.WriteHeader(404)
		return
	}
	if err != nil {
		w.WriteHeader(503)
		return
	}
	s.applyChange(w, r, m)
}
