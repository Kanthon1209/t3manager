package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	maxWorkers    = 12
	permissionURL = "http://t3-manager-console:8081/ask?domain="
)

type relay struct {
	zone    *Zone
	client  *http.Client
	mu      sync.Mutex
	workers map[string]*worker
}

type worker struct {
	route
	ip      string
	cmd     *exec.Cmd
	done    chan struct{}
	streams int
}

func Serve(zone *Zone) error {
	g := &relay{zone: zone, client: &http.Client{Timeout: 2 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, workers: make(map[string]*worker)}
	plugin, err := net.Listen("tcp", "127.0.0.1:9090")
	if err != nil {
		return err
	}
	go func() {
		srv := &http.Server{Handler: http.HandlerFunc(g.proxyPolicy), ReadTimeout: 3 * time.Second, WriteTimeout: 3 * time.Second}
		if srv.Serve(plugin) != nil {
			os.Exit(1)
		}
	}()
	go g.watch()
	srv := &http.Server{Addr: ":8080", Handler: g, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32768}
	return srv.ListenAndServe()
}

type route struct {
	id, epoch, tunnel, workspace, address string
}

func (g *relay) permission(ctx context.Context, host string, tunnel bool) route {
	if g.zone.Prefix(host) == "" {
		return route{}
	}
	mode := "web"
	if tunnel {
		mode = "tunnel"
	}
	req, err := http.NewRequestWithContext(ctx, "GET", permissionURL+host+"&mode="+mode, nil)
	if err != nil {
		return route{}
	}
	res, err := g.client.Do(req)
	if err != nil {
		return route{}
	}
	defer res.Body.Close()
	h := res.Header
	v := route{h.Get("X-Device-ID"), h.Get("X-Route-Epoch"), h.Get("X-Tunnel-Host"), h.Get("X-Workspace-Host"), h.Get("X-Public-Host")}
	n, err := strconv.ParseUint(v.id, 10, 24)
	if res.StatusCode != 204 || err != nil || n == 0 || v.epoch == "" || g.zone.Prefix(v.tunnel) == "" || g.zone.Prefix(v.workspace) == "" || g.zone.Prefix(v.address) == "" ||
		(tunnel && v.tunnel != host) || (!tunnel && host != v.workspace && host != v.address) {
		return route{}
	}
	return v
}

// A closed or unreachable control plane also expires existing WebSockets.
// Only active tunnel processes need polling.
func (g *relay) watch() {
	for range time.Tick(3 * time.Second) {
		g.mu.Lock()
		for host, w := range g.workers {
			go func() {
				if g.permission(context.Background(), host, true) != w.route {
					g.stop(host, w)
				}
			}()
		}
		g.mu.Unlock()
	}
}

func (g *relay) stop(host string, w *worker) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.workers[host] != w {
		return
	}
	// Reap before allowing the same device to reconnect.
	_ = w.cmd.Process.Kill()
	<-w.done
	delete(g.workers, host)
}

// The only possible upstream for an ID is its own private loopback address.
// An old HTTP keep-alive connection can never be reused for another device.
func (g *relay) acquire(v route, tunnel bool) (*worker, error) {
	host, id := v.tunnel, v.id
	g.mu.Lock()
	defer g.mu.Unlock()
	w := g.workers[host]
	if w != nil {
		select {
		case <-w.done:
			delete(g.workers, host)
			w = nil
		default:
		}
	}
	if w == nil && tunnel && len(g.workers) < maxWorkers {
		n, _ := strconv.Atoi(id)
		w = &worker{route: v, ip: fmt.Sprintf("127.%d.%d.%d", n>>16, n>>8&255, n&255), done: make(chan struct{})}
		if err := w.start(g.zone.Token(host, id), host); err != nil {
			return nil, err
		}
		g.workers[host] = w
	}
	if w != nil && w.route != v {
		return nil, fmt.Errorf("binding changed")
	}
	if tunnel {
		if w == nil || w.streams >= 8 {
			return nil, fmt.Errorf("relay busy")
		}
		w.streams++
	}
	return w, nil
}

func (g *relay) release(host string, w *worker) {
	g.mu.Lock()
	w.streams--
	if w.streams == 0 && g.workers[host] == w {
		_ = w.cmd.Process.Kill()
		<-w.done
		delete(g.workers, host)
	}
	g.mu.Unlock()
}

func (g *relay) ServeHTTP(out http.ResponseWriter, r *http.Request) {
	host := strings.TrimSuffix(r.Host, ":443")
	if g.zone.Prefix(host) == "" {
		out.WriteHeader(404)
		return
	}
	tunnel := r.URL.Path == "/~!frp"
	origins := r.Header.Values("Origin")
	if tunnel {
		if r.Method != "GET" || !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") || len(origins) != 1 || origins[0] != "http://"+host {
			out.WriteHeader(404)
			return
		}
	} else if len(origins) > 0 && (len(origins) != 1 || origins[0] != "https://"+host) {
		out.WriteHeader(403)
		return
	}
	v := g.permission(r.Context(), host, tunnel)
	if v.id == "" {
		out.WriteHeader(403)
		return
	}
	framed := false
	if !tunnel && v.address != v.workspace {
		if host == v.address {
			v.serveAddress(out, r)
			return
		}
		if navigation(r) {
			switch r.Header.Get("Sec-Fetch-Dest") {
			case "document":
				v.returnToAddress(out, r)
				return
			case "iframe":
				framed = true
			}
		}
	}
	w, err := g.acquire(v, tunnel)
	if err != nil {
		out.WriteHeader(503)
		return
	}
	if w == nil {
		out.Header().Set("X-Workspace-State", "offline")
		http.Error(out, "设备离线", 404)
		return
	}
	port := "7800"
	if tunnel {
		defer g.release(host, w)
		port = "7000"
		if !w.ready() || g.permission(r.Context(), host, true) != v {
			out.WriteHeader(503)
			return
		}
	}
	proxy := httputil.ReverseProxy{Rewrite: func(pr *httputil.ProxyRequest) {
		pr.Out.URL.Scheme = "http"
		pr.Out.URL.Host = net.JoinHostPort(w.ip, port)
		pr.Out.Host = v.tunnel
		if !tunnel {
			pr.Out.Header.Set("X-Forwarded-Host", host)
			if framed {
				pr.Out.Header.Set("Accept-Encoding", "identity")
				pr.Out.Header.Del("If-Modified-Since")
				pr.Out.Header.Del("If-None-Match")
				pr.Out.Header.Del("Range")
			}
			if len(origins) > 0 {
				pr.Out.Header.Set("Origin", "https://"+v.tunnel)
			}
		}
		pr.Out.Header.Set("X-Forwarded-Proto", "https")
		if tunnel {
			pr.Out.Header.Del("Cookie")
			pr.Out.Header.Del("Authorization")
		}
	}, ErrorHandler: func(out http.ResponseWriter, _ *http.Request, _ error) { out.WriteHeader(502) }}
	if framed {
		proxy.ModifyResponse = v.frameDocument
	}
	proxy.ServeHTTP(out, r)
}

func (w *worker) ready() bool {
	for range 80 {
		select {
		case <-w.done:
			return false
		case <-time.After(25 * time.Millisecond):
		}
		conn, err := net.DialTimeout("tcp", net.JoinHostPort(w.ip, "7000"), 100*time.Millisecond)
		if err == nil {
			conn.Close()
			return true
		}
	}
	return false
}

// Only the relay container has the FRP binary. Configuration is private to
// its tmpfs, never in the process arguments, image, logs or deployment tree.
func (w *worker) start(token, host string) error {
	cfg := fmt.Sprintf(`bindAddr = %q
bindPort = 7000
vhostHTTPPort = 7800
auth.token = %q
auth.additionalScopes = ["HeartBeats", "NewWorkConns"]
transport.tls.force = false
detailedErrorsToClient = false
log.level = "error"
[[httpPlugins]]
name = "scope"
addr = "127.0.0.1:9090"
path = "/%s"
ops = ["NewProxy"]
`, w.ip, token, host)
	f, err := os.CreateTemp("", "worker-*.toml")
	if err != nil {
		return err
	}
	_, err = f.WriteString(cfg)
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		os.Remove(f.Name())
		return fmt.Errorf("configuration unavailable")
	}
	w.cmd = exec.Command("/relay/frps", "-c", f.Name())
	w.cmd.Env = []string{"GOMAXPROCS=1"}
	if err = w.cmd.Start(); err != nil {
		os.Remove(f.Name())
		return err
	}
	go func() { _ = w.cmd.Wait(); os.Remove(f.Name()); close(w.done) }()
	return nil
}

// FRP invokes this listener after native per-device token authentication.
// Accept only a single, plain HTTP route for the assigned host and proxy.
func (g *relay) proxyPolicy(out http.ResponseWriter, r *http.Request) {
	host := strings.TrimPrefix(r.URL.Path, "/")
	prefix := g.zone.Prefix(host)
	var body struct {
		Version string
		Op      string
		Content struct {
			User    json.RawMessage `json:"user"`
			Name    string          `json:"proxy_name"`
			Kind    string          `json:"proxy_type"`
			Domains []string        `json:"custom_domains"`
		}
	}
	decoder := json.NewDecoder(http.MaxBytesReader(out, r.Body, 8192))
	decoder.DisallowUnknownFields()
	c := &body.Content
	allowed := prefix != "" && r.Method == "POST" && decoder.Decode(&body) == nil && body.Op == "NewProxy" && c.Name == prefix && c.Kind == "http" && len(c.Domains) == 1 && c.Domains[0] == host && g.permission(r.Context(), host, true).id != ""
	_ = json.NewEncoder(out).Encode(map[string]any{"reject": !allowed, "reject_reason": "route denied", "unchange": true})
}
