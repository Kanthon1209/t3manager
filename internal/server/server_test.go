package server

import (
	"bytes"
	"context"
	"github.com/Kanthon1209/t3manager/internal/auth"
	"github.com/Kanthon1209/t3manager/internal/store"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestLimiter(t *testing.T) {
	var l limiter
	now := time.Now()
	for i := 0; i < 8; i++ {
		if !l.allow("one", now) {
			t.Fatal("early rejection")
		}
	}
	if l.allow("one", now) || !l.allow("two", now) || !l.allow("one", now.Add(time.Minute)) {
		t.Fatal("bad window or address isolation")
	}
}
func TestSession(t *testing.T) {
	if os.Getenv("PGDATABASE") != "t3_manager_test" {
		t.Skip("requires disposable test database")
	}
	ctx := context.Background()
	db, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i := 0; i < 2; i++ {
		if err = store.Migrate(ctx, db); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = db.ExecContext(ctx, "TRUNCATE administrators, sessions, devices"); err != nil {
		t.Fatal(err)
	}
	pass := []byte("test-only-password-123")
	if auth.Bootstrap(ctx, db, []byte("short")) == nil {
		t.Fatal("accepted short password")
	}
	if err = auth.Bootstrap(ctx, db, pass); err != nil {
		t.Fatal(err)
	}
	if auth.Bootstrap(ctx, db, pass) == nil {
		t.Fatal("duplicate bootstrap")
	}
	const origin = "https://console.example.org"
	downloads := t.TempDir()
	const filename = "T3-Manager-Offline-1.2.3-x64.msi"
	const catalog = "/api/installers/windows"
	const download = catalog + "/" + filename
	for name, data := range map[string]string{"version": "1.2.3", filename: "sample", filename + ".sha256": "checksum", "private": "hidden"} {
		if err := os.WriteFile(filepath.Join(downloads, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	srv := httptest.NewTLSServer(New(db, Options{Origin: origin, Version: "test", Downloads: downloads}))
	defer srv.Close()
	var cookie *http.Cookie
	call := func(method, path, from, body string, want int) *http.Response {
		t.Helper()
		req, _ := http.NewRequest(method, srv.URL+path, bytes.NewBufferString(body))
		req.Header.Set("Origin", from)
		req.Header.Set("Content-Type", "application/json")
		if cookie != nil {
			req.AddCookie(cookie)
		}
		res, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		io.Copy(io.Discard, res.Body)
		if res.StatusCode != want {
			t.Fatalf("%s %s got %d want %d", method, path, res.StatusCode, want)
		}
		return res
	}
	const path = "/api/session"
	const body = `{"username":"admin","password":"test-only-password-123"}`
	call("GET", "/api/health", origin, "", 200)
	call("GET", catalog, origin, "", 401)
	call("GET", download, origin, "", 401)
	call("GET", path, origin, "", 401)
	call("POST", path, "https://other.example.org", body, 403)
	call("POST", path, origin, `{"username":"admin","password":"wrong"}`, 401)
	res := call("POST", path, origin, body, 204)
	cookie = res.Cookies()[0]
	if !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteStrictMode || cookie.Domain != "" {
		t.Fatal("unsafe cookie")
	}
	call("GET", path, origin, "", 200)
	call("GET", catalog, origin, "", 200)
	call("GET", download+".sha256", origin, "", 200)
	call("GET", catalog+"/private", origin, "", 404)
	call("GET", catalog+"/T3-Manager-Offline-1.2.3-arm64.msi", origin, "", 404)
	req, _ := http.NewRequest("GET", srv.URL+download, nil)
	req.AddCookie(cookie)
	req.Header.Set("Range", "bytes=1-3")
	partial, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(partial.Body)
	partial.Body.Close()
	if err != nil || partial.StatusCode != 206 || string(data) != "amp" || partial.Header.Get("Content-Disposition") != `attachment; filename="`+filename+`"` {
		t.Fatal("incorrect installer range or attachment")
	}
	call("DELETE", path, "", "", 403)
	call("DELETE", path, origin, "", 204)
	call("GET", download, origin, "", 401)
	call("GET", path, origin, "", 401)
	cookie = call("POST", path, origin, body, 204).Cookies()[0]
	if _, err = db.ExecContext(ctx, "UPDATE sessions SET expires_at=now()"); err != nil {
		t.Fatal(err)
	}
	call("GET", path, origin, "", 401)
}
