package server

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Kanthon1209/t3manager/internal/auth"
	"github.com/Kanthon1209/t3manager/internal/gateway"
	"github.com/Kanthon1209/t3manager/internal/store"
)

func TestDeviceLifecycle(t *testing.T) {
	if os.Getenv("PGDATABASE") != "t3_manager_test" {
		t.Skip("requires disposable database")
	}
	ctx := t.Context()
	db, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = store.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if _, err = db.ExecContext(ctx, "TRUNCATE administrators,sessions,devices,workspace_origins,device_events"); err != nil {
		t.Fatal(err)
	}
	key := filepath.Join(t.TempDir(), "test")
	if err = os.WriteFile(key, make([]byte, 32), 0600); err != nil {
		t.Fatal(err)
	}
	zone, err := gateway.Load("test.example.org", key)
	if err != nil {
		t.Fatal(err)
	}
	pass := []byte("disposable-only-password")
	if err = auth.Bootstrap(ctx, db, pass); err != nil {
		t.Fatal(err)
	}
	session, _, err := auth.Login(ctx, db, "admin", string(pass))
	if err != nil {
		t.Fatal(err)
	}
	handler := New(db, Options{Origin: testOrigin, Zone: zone})
	check := func(path string, body any, admin bool, want int, output any) {
		t.Helper()
		data, _ := json.Marshal(body)
		method := "POST"
		if body == nil {
			method = "GET"
		}
		if path == "cancel" {
			method = "DELETE"
			path = ""
		}
		req := httptest.NewRequest(method, "/api/enrollment"+path, bytes.NewReader(data))
		req.Header.Set("Origin", testOrigin)
		req.Header.Set("Content-Type", "application/json")
		if admin {
			req.AddCookie(&http.Cookie{Name: cookieName, Value: session})
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s got %d want %d", path, w.Code, want)
		}
		if output != nil && json.Unmarshal(w.Body.Bytes(), output) != nil {
			t.Fatal("unexpected response")
		}
		if path != "/redeem" && strings.Contains(w.Body.String(), "token") {
			t.Fatal("credential exposed")
		}
	}
	perm := Permissions(db, zone)
	allowed := func(host, mode string, want int) string {
		t.Helper()
		w := httptest.NewRecorder()
		perm.ServeHTTP(w, httptest.NewRequest("GET", "/ask?domain="+host+"&mode="+mode, nil))
		if w.Code != want {
			t.Fatalf("%s %s got %d want %d", host, mode, w.Code, want)
		}
		if want == 204 && w.Header().Get("X-Public-Host") == "" {
			t.Fatal("missing public address")
		}
		return w.Header().Get("X-Tunnel-Host")
	}
	dev := func(p Profile, action string, want int) {
		t.Helper()
		mac := hmac.New(sha256.New, []byte(p.Token))
		mac.Write([]byte("tm/v1/" + action + "/" + p.Host))
		check("/device", map[string]string{"host": p.Host, "action": action, "proof": hex.EncodeToString(mac.Sum(nil))}, false, want, nil)
	}
	row := func(host string) target {
		t.Helper()
		var items []target
		check("", nil, true, 200, &items)
		for _, d := range items {
			if d.Host == host && d.RevokedAt == nil {
				return d
			}
		}
		t.Fatal("missing device")
		return target{}
	}
	const a = "office.test.example.org"
	const b = "new.test.example.org"
	var invitation struct{ Invite string }
	invite := func(host string, want int) {
		t.Helper()
		check("/invite", map[string]string{"host": host, "name": "Demo"}, true, want, &invitation)
	}
	var first, second Profile
	invite(a, 200)
	check("/redeem", invitation, false, 200, &first)
	dev(first, "status", 200)
	statusProof := hmac.New(sha256.New, []byte(first.Token))
	statusProof.Write([]byte("tm/v1/status/" + first.Host))
	check("/device", map[string]string{"host": first.Host, "action": "logout", "proof": hex.EncodeToString(statusProof.Sum(nil))}, false, 403, nil)
	check("/invite", map[string]string{"host": "ws-reserved.test.example.org", "name": "Demo"}, true, 400, nil)
	bad := first
	bad.Token = strings.Repeat("0", 64)
	dev(bad, "logout", 403)
	d := row(a)
	m := mutation{ID: d.ID, Revision: d.Revision, Host: a, Action: "edit", Name: "Renamed", Address: b}
	check("/manage", m, false, 401, nil)
	invite(b, 200)
	check("/manage", m, true, 409, nil)
	check("cancel", map[string]string{"host": b}, true, 204, nil)
	check("/manage", m, true, 204, nil)
	check("/manage", m, true, 409, nil)
	if v := row(b); v.ID != d.ID || v.Name != "Renamed" {
		t.Fatal("identity changed")
	}
	var legacyAllowed bool
	if err = db.QueryRowContext(ctx, "SELECT revoked_at IS NULL FROM devices WHERE id=$1", d.ID).Scan(&legacyAllowed); err != nil || legacyAllowed {
		t.Fatal("legacy relay would expose old host")
	}
	if allowed(b, "web", 204) != a {
		t.Fatal("wrong tunnel")
	}
	allowed(a, "web", 403)
	allowed(a, "tunnel", 204)
	allowed(b, "tunnel", 403)
	m.Host = b
	m.Revision++
	m.Action = "pause"
	check("/manage", m, true, 204, nil)
	allowed(a, "tunnel", 403)
	allowed(b, "web", 403)
	if row(b).PausedAt == nil {
		t.Fatal("pause missing")
	}
	m.Action = "resume"
	m.Revision++
	check("/manage", m, true, 204, nil)
	allowed(b, "web", 204)
	m.Action = "transfer"
	m.Revision++
	check("/manage", m, true, 200, &invitation)
	if !row(b).Transfer {
		t.Fatal("missing transfer")
	}
	check("cancel", map[string]string{"host": b}, true, 409, nil)
	check("cancel", map[string]string{"host": b, "pendingUntil": "2020-01-01T00:00:00Z"}, true, 409, nil)
	check("cancel", map[string]any{"host": b, "pendingUntil": row(b).PendingUntil}, true, 204, nil)
	check("/redeem", invitation, false, 410, nil)
	dev(first, "status", 200)
	check("/manage", m, true, 200, &invitation)
	check("/redeem", invitation, false, 200, &second)
	check("/redeem", invitation, false, 410, nil)
	dev(first, "status", 410)
	dev(second, "status", 200)
	allowed(a, "tunnel", 403)
	if got := row(b); got.ID == d.ID || got.Workspace == b || got.Workspace != second.Host || first.Token == second.Token {
		t.Fatal("transfer reused identity or origin")
	}
	for _, host := range []string{b, second.Host} {
		w := httptest.NewRecorder()
		perm.ServeHTTP(w, httptest.NewRequest("GET", "/ask?domain="+host+"&mode=web", nil))
		if w.Code != 204 || w.Header().Get("X-Public-Host") != b || w.Header().Get("X-Workspace-Host") != second.Host {
			t.Fatal("public and isolated addresses do not match transferred registration")
		}
	}
	if allowed(b, "web", 204) != second.Host {
		t.Fatal("wrong replacement")
	}
	m.Action = "revoke"
	check("/manage", m, true, 409, nil)
	check("/revoke", map[string]string{"host": b}, true, 404, nil)
	dev(second, "logout", 204)
	dev(second, "logout", 410)
	allowed(b, "web", 403)
	invite(a, 200)
	check("/redeem", invitation, false, 200, &second)
	if second.Host == a {
		t.Fatal("recycled browser origin")
	}
	allowed(a, "tunnel", 403)
	dev(first, "logout", 410)
	dev(second, "status", 200)
	var count int
	if err = db.QueryRowContext(ctx, "SELECT count(*) FROM device_events").Scan(&count); err != nil || count < 8 {
		t.Fatal("missing lifecycle history")
	}
}
