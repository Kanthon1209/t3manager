package server

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

type testTransport func(*http.Request) (*http.Response, error)

func (f testTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

const readySession = `{"authenticated":false,"auth":{"bootstrapMethods":["one-time-token"]}}`

func TestWorkspaceProbe(t *testing.T) {
	m := NewMonitor("ingress")
	for _, tc := range []struct {
		status     int
		body, want string
	}{
		{200, readySession, "online"},
		{200, strings.Replace(readySession, "false", "true", 1), "unavailable"},
		{200, `{"auth":{"bootstrapMethods":["one-time-token"]}}`, "unavailable"},
		{200, "<html>login</html>", "unavailable"},
		{404, "Faithfully yours, frp.", "offline"},
		{404, "not found", "unknown"},
		{502, "", "unavailable"}, {503, "", "unavailable"}, {504, "", "unavailable"},
		{302, "", "unknown"}, {0, "", "unknown"}, {200, strings.Repeat("x", 17000), "unknown"},
	} {
		m.client.Transport = testTransport(func(r *http.Request) (*http.Response, error) {
			if r.URL.String() != "https://work.example.org/api/auth/session" || r.Method != "GET" || r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
				t.Fatal("unexpected probe or credentials")
			}
			if tc.status == 0 {
				return nil, context.DeadlineExceeded
			}
			return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body)), Header: http.Header{"Location": {"https://redirect.example.org/"}}}, nil
		})
		if got := m.probe(t.Context(), "work.example.org"); got != tc.want {
			t.Errorf("%d: got %s want %s", tc.status, got, tc.want)
		}
	}
}
func TestSampleExpiry(t *testing.T) {
	now := time.Now()
	m := NewMonitor("ingress")
	m.latest["work.example.org"] = sample{State: "online", CheckedAt: &now}
	if m.current("work.example.org", now).State != "online" || m.current("other.example.org", now).State != "unknown" || m.current("work.example.org", now.Add(3*sampleInterval)).State != "unknown" || NewMonitor("").current("work.example.org", now).State != "unknown" {
		t.Fatal("invalid sample visibility or expiry")
	}
}
