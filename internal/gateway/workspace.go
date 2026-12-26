package gateway

import (
	"bytes"
	"crypto/rand"
	_ "embed"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
)

// Reassigned names serve only a trusted navigation page. The T3 document,
// storage, session cookies, API calls and sockets stay on the unique origin.
//
//go:embed workspace.html
var workspacePage string

//go:embed navigation.js
var navigationScript string

// Allow application routes (including environment/thread pairs), never API,
// file or tunnel requests. No escaped separators or relative URL components.
var pagePath = regexp.MustCompile(`^/(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*(?:/[a-zA-Z0-9_-][a-zA-Z0-9._-]*)*/?)?$`)

func navigation(r *http.Request) bool {
	path := r.URL.EscapedPath()
	if r.Method != "GET" || r.Header.Get("Upgrade") != "" || len(path) > 2048 || !pagePath.MatchString(path) {
		return false
	}
	switch strings.SplitN(path[1:], "/", 2)[0] {
	case "api", "assets", "ws", "socket", "files":
		return false
	}
	return true
}

func (v route) serveAddress(out http.ResponseWriter, r *http.Request) {
	if !navigation(r) {
		out.WriteHeader(403)
		return
	}
	origin := "https://" + v.workspace
	nonce := rand.Text()
	out.Header().Set("Content-Type", "text/html; charset=utf-8")
	out.Header().Set("Cache-Control", "no-store")
	out.Header().Set("Referrer-Policy", "no-referrer")
	out.Header().Set("X-Frame-Options", "DENY")
	out.Header().Set("X-Content-Type-Options", "nosniff")
	out.Header().Set("Cross-Origin-Opener-Policy", "same-origin")
	out.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; frame-src "+origin+"; style-src 'unsafe-inline'; script-src 'nonce-"+nonce+"'")
	_, _ = io.WriteString(out, strings.NewReplacer("WORKSPACE_ORIGIN", origin, "DEVICE_ID", v.id, "SCRIPT_NONCE", nonce).Replace(workspacePage))
}

// Older tm installations and saved links may open the internal origin.
// Only browser document navigation returns to the address. The pairing
// fragment never reaches the server and is valid only for this registration.
func (v route) returnToAddress(out http.ResponseWriter, r *http.Request) {
	path := r.URL.EscapedPath() + "#"
	if r.URL.Path == "/pair" {
		path = "/pair?device=" + v.id
	}
	out.Header().Set("Cache-Control", "no-store")
	out.Header().Set("Referrer-Policy", "no-referrer")
	out.Header().Set("Location", "https://"+v.address+path)
	out.WriteHeader(http.StatusFound)
}

// Only the T3 app document can be embedded, and only by the current managed
// address. Leave all other responses and unknown security policies untouched.
func (v route) frameDocument(res *http.Response) error {
	mediaType, _, _ := strings.Cut(res.Header.Get("Content-Type"), ";")
	if res.StatusCode != http.StatusOK || mediaType != "text/html" {
		return nil
	}
	const maxDocument = 1 << 20
	policies := res.Header.Values("Content-Security-Policy")
	if len(policies) > 1 || (len(policies) == 1 && strings.TrimSuffix(strings.TrimSpace(policies[0]), ";") != "frame-ancestors 'none'") || res.Header.Get("Content-Encoding") != "" {
		return fmt.Errorf("unsupported workspace document policy or encoding")
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, maxDocument+1))
	if err != nil || len(body) > maxDocument || !bytes.Contains(body, []byte("<head>")) || !bytes.Contains(body, []byte(`src="/assets/index-`)) {
		return fmt.Errorf("unexpected workspace document")
	}
	_ = res.Body.Close()
	origin := "https://" + v.address
	script := strings.ReplaceAll(navigationScript, "PUBLIC_ORIGIN", origin)
	body = bytes.Replace(body, []byte("<head>"), []byte("<head><script>"+script+"</script>"), 1)
	res.Body = io.NopCloser(bytes.NewReader(body))
	res.ContentLength = int64(len(body))
	res.Header.Set("Content-Length", strconv.Itoa(len(body)))
	res.Header.Set("Content-Security-Policy", "frame-ancestors "+origin)
	res.Header.Set("Cache-Control", "no-store")
	res.Header.Del("ETag")
	res.Header.Del("Last-Modified")
	return nil
}
