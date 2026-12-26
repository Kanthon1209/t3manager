package server

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type device struct {
	ID        int64      `json:"id,omitempty"`
	Revision  int64      `json:"revision,omitempty"`
	Workspace string     `json:"workspace,omitempty"`
	PausedAt  *time.Time `json:"pausedAt,omitempty"`
}

func validName(name string) bool {
	return name != "" && utf8.RuneCountInString(name) <= 48 && strings.IndexFunc(name, unicode.IsControl) < 0
}

func (s *server) usableAddress(host string) bool {
	prefix := s.Zone.Prefix(host)
	return prefix != "" && !strings.HasPrefix(prefix, "ws-")
}

// Only a first-use address can host the application directly. A reused address
// is a navigation-only alias. Browser storage stays on a single installation.
func browserHost(ctx context.Context, tx *sql.Tx, host string) (string, error) {
	result, err := tx.ExecContext(ctx, "INSERT INTO workspace_origins(host) VALUES ($1) ON CONFLICT DO NOTHING", host)
	if err != nil {
		return "", err
	}
	if n, _ := result.RowsAffected(); n == 1 {
		return host, nil
	}
	var nonce [12]byte
	rand.Read(nonce[:])
	workspace := "ws-" + hex.EncodeToString(nonce[:]) + host[strings.IndexByte(host, '.'):]
	_, err = tx.ExecContext(ctx, "INSERT INTO workspace_origins(host) VALUES ($1)", workspace)
	return workspace, err
}

func audit(ctx context.Context, tx *sql.Tx, id int64, action string) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO device_events(device_id,action) VALUES ($1,$2)", id, action)
	return err
}

// A transfer is committed only when the new computer claims its invitation.
// Any failure rolls back revocation as well as the new registration.
func (s *server) register(ctx context.Context, host string, g grant, digest []byte) (Profile, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Profile{}, err
	}
	defer tx.Rollback()
	if g.replaceID != 0 {
		var old int64
		err = tx.QueryRowContext(ctx, "UPDATE devices SET unbound_at=now(),revision=revision+1 WHERE id=$1 AND revision=$2 AND address=$3 AND unbound_at IS NULL RETURNING id", g.replaceID, g.revision, host).Scan(&old)
		if err != nil {
			return Profile{}, err
		}
		if err = audit(ctx, tx, old, "transfer"); err != nil {
			return Profile{}, err
		}
	}
	workspace, err := browserHost(ctx, tx, host)
	if err != nil {
		return Profile{}, err
	}
	var id int64
	err = tx.QueryRowContext(ctx, `INSERT INTO devices(name,address,browser_host,display_name,approval_digest,registered_at)
   VALUES ($1,$2,$1,$3,$4,now()) ON CONFLICT DO NOTHING RETURNING id`, workspace, host, g.name, digest).Scan(&id)
	if err != nil {
		return Profile{}, err
	}
	if err = audit(ctx, tx, id, "register"); err != nil {
		return Profile{}, err
	}
	if err = tx.Commit(); err != nil {
		return Profile{}, err
	}
	return Profile{Host: workspace, Gateway: workspace, Proxy: s.Zone.Prefix(workspace), Token: s.Zone.Token(workspace, strconv.FormatInt(id, 10))}, nil
}

type mutation struct {
	ID       int64
	Revision int64
	Host     string
	Action   string
	Name     string
	Address  string
}

func (s *server) manage(w http.ResponseWriter, r *http.Request) {
	if !s.admin(w, r) {
		return
	}
	var m mutation
	if !readJSON(w, r, &m) {
		return
	}
	if m.ID <= 0 || m.Revision <= 0 || s.Zone.Prefix(m.Host) == "" {
		w.WriteHeader(400)
		return
	}
	e := &s.enrollment
	e.mu.Lock()
	defer e.mu.Unlock()
	e.prune(time.Now())
	s.applyChange(w, r, m)
}

// The enrollment lock serializes reservations with redemption and changes.
// ID and revision prevent stale tabs from acting on a later owner of an alias.
func (s *server) applyChange(w http.ResponseWriter, r *http.Request, m mutation) {
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	defer tx.Rollback()
	var name, workspace string
	var paused bool
	err = tx.QueryRowContext(ctx, `SELECT display_name,browser_host,paused_at IS NOT NULL FROM devices
 WHERE id=$1 AND revision=$2 AND address=$3 AND unbound_at IS NULL FOR UPDATE`, m.ID, m.Revision, m.Host).Scan(&name, &workspace, &paused)
	if errors.Is(err, sql.ErrNoRows) {
		w.WriteHeader(409)
		return
	}
	if err != nil {
		w.WriteHeader(503)
		return
	}
	_, pending := s.enrollment.pending[m.Host]
	if pending && m.Action != "revoke" {
		w.WriteHeader(409)
		return
	}
	switch m.Action {
	case "transfer":
		if paused {
			w.WriteHeader(409)
			return
		}
		s.issue(w, m.Host, name, m.ID, m.Revision)
		return
	case "edit":
		m.Name = strings.TrimSpace(m.Name)
		if !validName(m.Name) || (m.Address != m.Host && !s.usableAddress(m.Address)) {
			w.WriteHeader(400)
			return
		}
		if m.Address != m.Host {
			var taken bool
			if _, ok := s.enrollment.pending[m.Address]; ok {
				w.WriteHeader(409)
				return
			}
			if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT FROM devices WHERE address=$1 AND unbound_at IS NULL)", m.Address).Scan(&taken); err != nil {
				w.WriteHeader(503)
				return
			}
			if taken {
				w.WriteHeader(409)
				return
			}
			workspace, err = browserHost(ctx, tx, m.Address)
			if err != nil {
				w.WriteHeader(503)
				return
			}
		}
		_, err = tx.ExecContext(ctx, "UPDATE devices SET display_name=$2,address=$3,browser_host=$4,route_epoch=route_epoch+CASE WHEN address=$3 THEN 0 ELSE 1 END,revision=revision+1 WHERE id=$1", m.ID, m.Name, m.Address, workspace)
	case "pause", "resume":
		if paused == (m.Action == "pause") {
			w.WriteHeader(409)
			return
		}
		_, err = tx.ExecContext(ctx, "UPDATE devices SET paused_at=CASE WHEN $2 THEN now() ELSE NULL END,route_epoch=route_epoch+1,revision=revision+1 WHERE id=$1", m.ID, !paused)
	case "revoke":
		_, err = tx.ExecContext(ctx, "UPDATE devices SET unbound_at=now(),revision=revision+1 WHERE id=$1", m.ID)
	default:
		w.WriteHeader(400)
		return
	}
	if err != nil || audit(ctx, tx, m.ID, m.Action) != nil || tx.Commit() != nil {
		w.WriteHeader(503)
		return
	}
	if m.Action == "revoke" {
		delete(s.enrollment.pending, m.Host)
	}
	w.WriteHeader(204)
}

// A device can only read or retire its own registration. Separate proofs by
// purpose so a status request cannot authorize logout. Never send the FRP key.
func (s *server) device(w http.ResponseWriter, r *http.Request) {
	var form struct{ Host, Action, Proof string }
	if !readJSON(w, r, &form) {
		return
	}
	if s.Zone.Prefix(form.Host) == "" || !tokenHex.MatchString(form.Proof) || (form.Action != "status" && form.Action != "logout") {
		w.WriteHeader(400)
		return
	}
	e := &s.enrollment
	e.mu.Lock()
	defer e.mu.Unlock()
	var t target
	var revoked bool
	err := s.db.QueryRowContext(r.Context(), `SELECT id,revision,display_name,address,browser_host,paused_at,unbound_at IS NOT NULL FROM devices WHERE name=$1 AND display_name IS NOT NULL`, form.Host).Scan(&t.ID, &t.Revision, &t.Name, &t.Host, &t.Workspace, &t.PausedAt, &revoked)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		w.WriteHeader(503)
		return
	}
	mac := hmac.New(sha256.New, []byte(s.Zone.Token(form.Host, strconv.FormatInt(t.ID, 10))))
	mac.Write([]byte("tm/v1/" + form.Action + "/" + form.Host))
	proof, _ := hex.DecodeString(form.Proof)
	if !hmac.Equal(mac.Sum(nil), proof) || err != nil {
		w.WriteHeader(403)
		return
	}
	if revoked {
		w.WriteHeader(410)
		return
	}
	if form.Action == "logout" {
		s.applyChange(w, r, mutation{ID: t.ID, Revision: t.Revision, Host: t.Host, Action: "revoke"})
		return
	}
	respond(w, map[string]any{"id": t.ID, "name": t.Name, "host": t.Host, "workspace": t.Workspace, "paused": t.PausedAt != nil, "version": s.Version})
}
