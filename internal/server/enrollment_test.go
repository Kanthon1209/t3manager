package server

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Kanthon1209/t3manager/internal/auth"
	"github.com/Kanthon1209/t3manager/internal/store"
)

const testOrigin = "https://console.example.org"

func fixture() Profile {
	return Profile{"work.example.org", "gateway.example.org", "work", strings.Repeat("a", 64)}
}

func TestProfiles(t *testing.T) {
	file := filepath.Join(t.TempDir(), "profiles.json")
	for _, tc := range []struct {
		list []Profile
		ok   bool
	}{
		{[]Profile{fixture()}, true},
		{[]Profile{fixture(), fixture()}, false},
		{[]Profile{{"bad host", "test.example.org", "ok", fixture().Token}}, false},
		{[]Profile{{"test.example.org", "gateway.example.org", "../file", fixture().Token}}, false},
	} {
		data, _ := json.Marshal(tc.list)
		if err := os.WriteFile(file, data, 0600); err != nil {
			t.Fatal(err)
		}
		_, err := Profiles(file)
		if (err == nil) != tc.ok {
			t.Fatal("incorrect profile validation")
		}
	}
}

func TestPublicInstallers(t *testing.T) {
	handler := New(nil, Options{Origin: testOrigin, Profiles: []Profile{fixture()}})
	for _, path := range []string{"/install.sh", "/install.ps1", "/win"} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		body := w.Body.String()
		if w.Code != 200 || !strings.Contains(body, testOrigin) || strings.Contains(body, "/*SETUP*/") || strings.Contains(body, fixture().Token) || strings.Contains(body, fixture().Gateway) {
			t.Fatal("invalid public installer")
		}
	}
}

func TestEnrollment(t *testing.T) {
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
	if _, err = db.ExecContext(ctx, "TRUNCATE administrators, sessions, devices"); err != nil {
		t.Fatal(err)
	}
	password := []byte("only-for-disposable-test")
	if err = auth.Bootstrap(ctx, db, password); err != nil {
		t.Fatal(err)
	}
	session, _, err := auth.Login(ctx, db, "admin", string(password))
	if err != nil {
		t.Fatal(err)
	}
	p := fixture()
	monitor := NewMonitor("ingress")
	probes := 0
	monitor.client.Transport = testTransport(func(r *http.Request) (*http.Response, error) {
		probes++
		if probes == 1 {
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(readySession))}, nil
		}
		return &http.Response{StatusCode: 404, Body: io.NopCloser(strings.NewReader("Faithfully yours, frp."))}, nil
	})
	opts := Options{Origin: testOrigin, Profiles: []Profile{p}, Monitor: monitor}
	h := New(db, opts)
	const path = "/api/enrollment"
	const redeem = path + "/redeem"
	nonce := strings.Repeat("1", 64)
	hash := sha256.Sum256([]byte(nonce))
	code := hex.EncodeToString(hash[:16])
	proof := "{\"nonce\":\"" + nonce + "\"}"
	form := "{\"host\":\"" + p.Host + "\",\"code\":\"" + code + "\"}"
	call := func(method, url, body string, admin bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, url, strings.NewReader(body))
		req.Header.Set("Origin", testOrigin)
		req.Header.Set("Content-Type", "application/json")
		if admin {
			req.AddCookie(&http.Cookie{Name: cookieName, Value: session})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w
	}
	check := func(w *httptest.ResponseRecorder, want int) {
		t.Helper()
		if w.Code != want || strings.Contains(w.Body.String(), p.Token) {
			t.Fatalf("unexpected response or disclosure: got %d want %d", w.Code, want)
		}
	}
	check(call("GET", path, "", false), 401)
	check(call("POST", path, form, false), 401)
	getTarget := func(state string) target {
		w := call("GET", path, "", true)
		check(w, 200)
		var ts []target
		if json.Unmarshal(w.Body.Bytes(), &ts) != nil || len(ts) != 1 || ts[0].State != state || strings.Contains(w.Body.String(), p.Gateway) {
			t.Fatalf("expected device state %s", state)
		}
		return ts[0]
	}
	monitor.check(ctx, db, p.Host)
	if getTarget("unregistered").LastSeen != nil || probes != 0 {
		t.Fatal("probed unregistered device")
	}
	check(call("POST", redeem, "{}", false), 400)
	check(call("POST", redeem, proof, false), 202)
	check(call("POST", path, strings.Replace(form, p.Host, "other.example.org", 1), true), 404)
	check(call("POST", path, form, true), 204)
	check(call("POST", path, form, true), 409)
	check(call("POST", redeem, strings.ReplaceAll(proof, "1", "2"), false), 202)
	check(call("DELETE", path, form, false), 401)
	check(call("DELETE", path, form, true), 204)
	check(call("POST", redeem, proof, false), 202)
	check(call("POST", path, form, true), 204)
	results := make(chan *httptest.ResponseRecorder, 8)
	for range 8 {
		go func() { results <- call("POST", redeem, proof, false) }()
	}
	wins := 0
	for range 8 {
		r := <-results
		if r.Code == 200 {
			var got Profile
			if json.Unmarshal(r.Body.Bytes(), &got) != nil || got != p {
				t.Fatal("wrong configuration")
			}
			wins++
		} else {
			check(r, 202)
		}
	}
	if wins != 1 {
		t.Fatal("concurrent redemption")
	}
	h = New(db, opts)
	getTarget("unknown")
	monitor.check(ctx, db, p.Host)
	online := getTarget("online")
	if online.LastSeen == nil || online.CheckedAt == nil {
		t.Fatal("missing successful check")
	}
	monitor.check(ctx, db, p.Host)
	offline := getTarget("offline")
	if offline.LastSeen == nil || !offline.LastSeen.Equal(*online.LastSeen) {
		t.Fatal("lost last successful check")
	}
	check(call("GET", path, "", false), 401)
	check(call("POST", path, form, true), 409)
	check(call("DELETE", path, form, true), 409)
	check(call("POST", redeem, proof, false), 202)
	s := server{Options: opts, db: db}
	s.enrollment.pending = map[string]grant{p.Host: {code: code, until: time.Now().Add(-time.Second)}}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("POST", redeem, strings.NewReader(proof))
	r.Header.Set("Content-Type", "application/json")
	s.redeem(w, r)
	check(w, 202)
}

func TestExpiredInvitation(t *testing.T) {
	secret := strings.Repeat("A", 26)
	host := "test.pc.example.org"
	s := server{}
	s.enrollment.pending = map[string]grant{host: {code: invitationCode(secret), invited: true, until: time.Now().Add(-time.Second)}}
	req := httptest.NewRequest("POST", "/api/enrollment/redeem", strings.NewReader(`{"invite":"`+secret+`"}`))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.redeem(w, req)
	if w.Code != http.StatusGone || w.Body.Len() != 0 {
		t.Fatal("expired invitation was not rejected")
	}
	s.enrollment.prune(time.Now())
	if len(s.enrollment.pending) != 0 {
		t.Fatal("expired address still reserved")
	}
}
