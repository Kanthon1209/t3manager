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
	"unicode"
	"unicode/utf8"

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
		var id int64
		err := db.QueryRowContext(ctx, "SELECT id FROM devices WHERE name=$1 AND display_name IS NOT NULL AND revoked_at IS NULL", host).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			w.WriteHeader(403)
			return
		}
		if err != nil {
			w.WriteHeader(503)
			return
		}
		w.Header().Set("X-Device-ID", strconv.FormatInt(id, 10))
		w.WriteHeader(204)
	})
	return mux
}

func (s *server) dynamicTargets(ctx context.Context, list []target, now time.Time) ([]target, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT name, display_name, last_seen, revoked_at FROM devices WHERE display_name IS NOT NULL ORDER BY id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var t target
		if err = rows.Scan(&t.Host, &t.Name, &t.LastSeen, &t.RevokedAt); err != nil {
			return nil, err
		}
		t.Claimed = true
		t.State = "unknown"
		if t.RevokedAt == nil && s.Zone.Prefix(t.Host) != "" {
			t.sample = s.Monitor.current(t.Host, now)
		}
		list = append(list, t)
	}
	for host, g := range s.enrollment.pending {
		if g.name != "" {
			t := target{Host: host, Name: g.name, Pending: true, sample: sample{State: "unregistered"}}
			if g.invited {
				t.InviteUntil = &g.until
			}
			list = append(list, t)
		}
	}
	return list, rows.Err()
}

func (s *server) approve(w http.ResponseWriter, r *http.Request, host, name, code, secret string) {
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
	if name == "" || utf8.RuneCountInString(name) > 48 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		w.WriteHeader(400)
		return
	}
	if _, ok := e.pending[host]; ok {
		w.WriteHeader(409)
		return
	}
	digest := sha256.Sum256([]byte(code))
	var taken bool
	if err := s.db.QueryRowContext(r.Context(), "SELECT EXISTS(SELECT FROM devices WHERE name=$1 OR approval_digest=$2)", host, digest[:]).Scan(&taken); err != nil {
		w.WriteHeader(503)
		return
	}
	if taken {
		w.WriteHeader(409)
		return
	}
	if secret != "" {
		until := time.Now().UTC().Add(15 * time.Minute)
		e.pending[host] = grant{code: code, name: name, until: until, invited: true}
		respond(w, map[string]any{"host": host, "invite": secret, "expiresAt": until})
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
	result, err := s.db.ExecContext(r.Context(), "UPDATE devices SET revoked_at=now() WHERE name=$1 AND display_name IS NOT NULL AND revoked_at IS NULL", form.Host)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	if n, _ := result.RowsAffected(); n == 0 {
		w.WriteHeader(404)
		return
	}
	// Active tunnels are rechecked by the relay independently of this request.
	w.WriteHeader(204)
}
