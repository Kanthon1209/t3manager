// Package gateway isolates FRP sessions behind one HTTPS ingress.
package gateway

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"regexp"
	"strings"
)

var label = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$`)

type Zone struct {
	Domain string
	key    []byte
}

func Load(domain, file string) (*Zone, error) {
	if domain == "" {
		return nil, nil
	}
	if !strings.Contains(domain, ".") || len(domain) > 220 {
		return nil, errors.New("invalid workspace zone")
	}
	for _, part := range strings.Split(domain, ".") {
		if !label.MatchString(part) {
			return nil, errors.New("invalid workspace zone")
		}
	}
	key, err := os.ReadFile(file)
	if err != nil || len(key) != 32 {
		return nil, errors.New("invalid gateway key")
	}
	return &Zone{domain, key}, nil
}

func (z *Zone) Prefix(host string) string {
	if z == nil {
		return ""
	}
	prefix, ok := strings.CutSuffix(host, "."+z.Domain)
	if !ok || !label.MatchString(prefix) || strings.HasPrefix(prefix, "xn--") {
		return ""
	}
	return prefix
}

// IDs and names are never reassigned. The root key stays outside the database.
func (z *Zone) Token(host, id string) string {
	mac := hmac.New(sha256.New, z.key)
	mac.Write([]byte("frp/v1/" + host + "/" + id))
	return hex.EncodeToString(mac.Sum(nil))
}
