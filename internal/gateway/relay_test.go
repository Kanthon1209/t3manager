package gateway

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

type permissionTransport func(*http.Request) (*http.Response, error)

func (f permissionTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestRecycledAddressIsNavigationOnly(t *testing.T) {
	const alias = "desk.pc.example.org"
	const workspace = "ws-new.pc.example.org"
	g := relay{zone: &Zone{Domain: "pc.example.org"}, client: &http.Client{Transport: permissionTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Query().Get("mode") != "web" || r.URL.Query().Get("domain") != alias || r.Header.Get("Cookie") != "" {
			t.Fatal("unexpected permission request")
		}
		h := http.Header{}
		h.Set("X-Device-ID", "12")
		h.Set("X-Route-Epoch", "3")
		h.Set("X-Tunnel-Host", workspace)
		h.Set("X-Workspace-Host", workspace)
		return &http.Response{StatusCode: 204, Header: h, Body: http.NoBody}, nil
	})}}
	for _, tc := range []struct {
		method, path, origin, upgrade string
		want                          int
	}{
		{"GET", "/?old=value", "", "", 302},
		{"GET", "/", "https://other.pc.example.org", "", 403},
		{"GET", "/", "", "websocket", 403},
		{"GET", "/api/auth/session", "", "", 403},
		{"POST", "/", "", "", 403},
	} {
		req := httptest.NewRequest(tc.method, "https://"+alias+tc.path, nil)
		req.Header.Set("Cookie", "session=synthetic")
		if tc.origin != "" {
			req.Header.Set("Origin", tc.origin)
		}
		if tc.upgrade != "" {
			req.Header.Set("Upgrade", tc.upgrade)
		}
		w := httptest.NewRecorder()
		g.ServeHTTP(w, req)
		if w.Code != tc.want || w.Body.Len() != 0 {
			t.Errorf("unexpected alias response %d", w.Code)
		}
		if tc.want == 302 && (w.Header().Get("Location") != "https://"+workspace+"/#" || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Referrer-Policy") != "no-referrer") {
			t.Error("unsafe redirect")
		}
	}
}
