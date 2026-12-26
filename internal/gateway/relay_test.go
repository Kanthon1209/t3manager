package gateway

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type permissionTransport func(*http.Request) (*http.Response, error)

func (f permissionTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestRecycledAddressIsNavigationOnly(t *testing.T) {
	const alias = "desk.pc.example.org"
	const workspace = "ws-new.pc.example.org"
	g := relay{zone: &Zone{Domain: "pc.example.org"}, client: &http.Client{Transport: permissionTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Query().Get("mode") != "web" || r.Header.Get("Cookie") != "" {
			t.Fatal("unexpected permission request")
		}
		h := http.Header{}
		h.Set("X-Device-ID", "12")
		h.Set("X-Route-Epoch", "3")
		h.Set("X-Tunnel-Host", workspace)
		h.Set("X-Workspace-Host", workspace)
		h.Set("X-Public-Host", alias)
		return &http.Response{StatusCode: 204, Header: h, Body: http.NoBody}, nil
	})}}
	for _, tc := range []struct {
		method, path, origin, upgrade string
		want                          int
	}{
		{"GET", "/?old=value", "", "", 200},
		{"GET", "/draft/test-1", "", "", 200},
		{"GET", "/pair?device=12", "", "", 200},
		{"GET", "/", "https://other.pc.example.org", "", 403},
		{"GET", "/", "", "websocket", 403},
		{"GET", "/api/auth/session", "", "", 403},
		{"GET", "/ws", "", "", 403},
		{"GET", "//other.example.org", "", "", 403},
		{"GET", "/%2Fother.example.org", "", "", 403},
		{"GET", "/draft/../api", "", "", 403},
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
		if w.Code != tc.want || w.Header().Get("Location") != "" || (tc.want != 200 && w.Body.Len() != 0) {
			t.Errorf("unexpected alias response %s %d", tc.path, w.Code)
		}
		if tc.want == 200 {
			body := w.Body.String()
			if !strings.Contains(body, "https://"+workspace) || !strings.Contains(body, "?device=12") ||
				strings.Contains(body, "old=value") || strings.Contains(body, "synthetic") ||
				w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Referrer-Policy") != "no-referrer" ||
				!strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-src https://"+workspace+";") {
				t.Error("unsafe workspace page")
			}
		}
	}
	for path, target := range map[string]string{"/draft/deep?old=1": "/draft/deep#", "/pair": "/pair?device=12"} {
		req := httptest.NewRequest("GET", "https://"+workspace+path, nil)
		req.Header.Set("Sec-Fetch-Dest", "document")
		w := httptest.NewRecorder()
		g.ServeHTTP(w, req)
		if w.Code != 302 || w.Header().Get("Location") != "https://"+alias+target {
			t.Errorf("unexpected legacy navigation %d", w.Code)
		}
	}
}

func TestFrameDocument(t *testing.T) {
	const html = `<!doctype html><html><head><script src="/assets/index-test.js"></script></head></html>`
	v := route{address: "desk.pc.example.org"}
	for _, tc := range []struct {
		body, policy string
		ok           bool
	}{
		{html, "frame-ancestors 'none'", true},
		{html, "default-src 'self'; frame-ancestors 'none'", false},
		{"<html><head></head></html>", "frame-ancestors 'none'", false},
	} {
		res := &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(tc.body)), Header: http.Header{}}
		res.Header.Set("Content-Type", "text/html; charset=utf-8")
		res.Header.Set("Content-Security-Policy", tc.policy)
		res.Header.Set("X-Frame-Options", "DENY")
		err := v.frameDocument(res)
		if (err == nil) != tc.ok {
			t.Fatalf("unexpected frame policy result %v", err)
		}
		if err != nil {
			continue
		}
		body, err := io.ReadAll(res.Body)
		if err != nil || int64(len(body)) != res.ContentLength ||
			res.Header.Get("Content-Security-Policy") != "frame-ancestors https://"+v.address ||
			!strings.Contains(string(body), "https://"+v.address) || !strings.Contains(string(body), "tm-navigation") {
			t.Error("bad framed document")
		}
	}
}
