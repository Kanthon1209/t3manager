// Render the same pinned, generic installer as /install.ps1 for one console.
package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"regexp"
	"strings"

	"github.com/Kanthon1209/t3manager/internal/bootstrap"
)

func main() {
	origin := os.Getenv("PUBLIC_ORIGIN")
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
		origin != "https://"+u.Host || !regexp.MustCompile(`^[a-zA-Z0-9.-]+(:[0-9]{1,5})?$`).MatchString(u.Host) {
		panic("PUBLIC_ORIGIN must be a bare HTTPS origin")
	}
	var pkg struct{ Version string }
	b, err := os.ReadFile("apps/frontend/package.json")
	if err != nil || json.Unmarshal(b, &pkg) != nil || !regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`).MatchString(pkg.Version) {
		panic("missing product version")
	}
	rec := httptest.NewRecorder()
	bootstrap.Installer(origin, "install.ps1", pkg.Version)(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	template, err := os.ReadFile("scripts/windows-msi/connect.ps1")
	if err != nil {
		panic(err)
	}
	source := strings.NewReplacer("/*INSTALLER*/", rec.Body.String(), "CONSOLE_URL", origin, "TM_VERSION", pkg.Version).Replace(string(template))
	// Windows PowerShell 5.1 needs the BOM for Chinese text.
	if err := os.WriteFile(os.Args[1], []byte("\ufeff"+source), 0600); err != nil {
		panic(err)
	}
	fmt.Println(pkg.Version)
}
