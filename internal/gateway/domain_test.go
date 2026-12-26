package gateway

import (
	"strings"
	"testing"
)

func TestDeviceScope(t *testing.T) {
	z := &Zone{"pc.example.org", make([]byte, 32)}
	for _, bad := range []string{"1.more", "-x", "x-", "foo/", "FOO", "xn--abc", "", strings.Repeat("a", 33)} {
		if z.Prefix(bad+"."+z.Domain) != "" {
			t.Fatal("invalid prefix accepted")
		}
	}
	host := "desk-2." + z.Domain
	if z.Prefix(host) != "desk-2" || z.Prefix("desk-2.example.org") != "" || z.Token(host, "1") == z.Token(host, "2") || z.Token(host, "1") == z.Token("other."+z.Domain, "1") {
		t.Fatal("device scope not enforced")
	}
}
