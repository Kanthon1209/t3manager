package server

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/Kanthon1209/t3manager/internal/gateway"
)

const sampleInterval = 15 * time.Second

type sample struct {
	State     string     `json:"connection"`
	CheckedAt *time.Time `json:"checkedAt,omitempty"`
}

// Monitor uses the same HTTPS route as a browser, but only dials the
// configured ingress on the console network. No device credentials are sent.
type Monitor struct {
	client *http.Client
	mu     sync.RWMutex
	latest map[string]sample
}

func NewMonitor(ingress string) *Monitor {
	if ingress == "" {
		return nil
	}
	dialer := &net.Dialer{Timeout: 2 * time.Second}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return dialer.DialContext(ctx, network, net.JoinHostPort(ingress, "443"))
		},
		MaxResponseHeaderBytes: 16384,
		IdleConnTimeout:        30 * time.Second,
	}
	return &Monitor{latest: make(map[string]sample), client: &http.Client{
		Transport: transport, Timeout: 4 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func (m *Monitor) probe(ctx context.Context, host string) string {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+host+"/api/auth/session", nil)
	if err != nil {
		return "unknown"
	}
	res, err := m.client.Do(req)
	if err != nil {
		return "unknown"
	}
	defer res.Body.Close()
	const limit = 16384
	body, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(body) > limit {
		return "unknown"
	}
	switch res.StatusCode {
	case http.StatusNotFound:
		// Only the dedicated FRP missing-proxy page confirms an absent tunnel.
		if res.Header.Get("X-Workspace-State") == "offline" || bytes.Contains(body, []byte("Faithfully yours, frp.")) {
			return "offline"
		}
	case http.StatusOK:
		var data struct {
			Authenticated *bool `json:"authenticated"`
			Auth          struct {
				Methods []string `json:"bootstrapMethods"`
			} `json:"auth"`
		}
		if json.Unmarshal(body, &data) == nil && data.Authenticated != nil && !*data.Authenticated && slices.Contains(data.Auth.Methods, "one-time-token") {
			return "online"
		}
		return "unavailable"
	case http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
		return "unavailable"
	}
	return "unknown"
}

func (m *Monitor) current(host string, now time.Time) sample {
	if m != nil {
		m.mu.RLock()
		v := m.latest[host]
		m.mu.RUnlock()
		if v.CheckedAt != nil && now.Sub(*v.CheckedAt) < 3*sampleInterval {
			return v
		}
	}
	return sample{State: "unknown"}
}

func (m *Monitor) check(ctx context.Context, db *sql.DB, host string) {
	var claimed bool
	if db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM devices WHERE COALESCE(browser_host,name)=$1 AND unbound_at IS NULL AND paused_at IS NULL)", host).Scan(&claimed) != nil || !claimed {
		return
	}
	state := m.probe(ctx, host)
	now := time.Now().UTC()
	if state == "online" {
		if _, err := db.ExecContext(ctx, "UPDATE devices SET last_seen=$1 WHERE COALESCE(browser_host,name)=$2 AND unbound_at IS NULL AND paused_at IS NULL", now, host); err != nil {
			return
		}
	}
	m.mu.Lock()
	m.latest[host] = sample{State: state, CheckedAt: &now}
	m.mu.Unlock()
}

// Run samples registered profiles independently of browser activity.
func (m *Monitor) Run(ctx context.Context, db *sql.DB, profiles []Profile, zone *gateway.Zone) {
	if m == nil || (len(profiles) == 0 && zone == nil) {
		return
	}
	defer m.client.CloseIdleConnections()
	ticker := time.NewTicker(sampleInterval)
	defer ticker.Stop()
	for {
		var wg sync.WaitGroup
		slots := make(chan struct{}, 8)
		targets := profiles
		if zone != nil {
			if rows, err := db.QueryContext(ctx, "SELECT browser_host FROM devices WHERE display_name IS NOT NULL AND unbound_at IS NULL AND paused_at IS NULL"); err == nil {
				for rows.Next() {
					var host string
					if rows.Scan(&host) == nil && zone.Prefix(host) != "" {
						targets = append(targets, Profile{Host: host})
					}
				}
				rows.Close()
			}
		}
		for _, p := range targets {
			if ctx.Err() != nil {
				break
			}
			slots <- struct{}{}
			wg.Go(func() {
				defer func() { <-slots }()
				attempt, cancel := context.WithTimeout(ctx, 6*time.Second)
				defer cancel()
				m.check(attempt, db, p.Host)
			})
		}
		wg.Wait()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
