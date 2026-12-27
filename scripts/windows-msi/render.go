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
	var installer string
	if len(os.Args) == 3 {
		installer = bootstrap.WindowsOfflineInstaller(origin, pkg.Version, os.Args[2])
	} else {
		rec := httptest.NewRecorder()
		bootstrap.Installer(origin, "install.ps1", pkg.Version)(rec, httptest.NewRequest(http.MethodGet, "/", nil))
		installer = rec.Body.String()
	}
	template, err := os.ReadFile("scripts/windows-msi/connect.ps1")
	if err != nil {
		panic(err)
	}
	prompt := "if ((Read-Host '按 Enter 继续，输入其他内容取消') -ne '') { exit 0 }"
	name := "T3 Manager Setup"
	if len(os.Args) == 3 {
		name = "T3 Manager Offline"
		prompt = `$mode = 'components'
if (!$ComponentsOnly) {
    $choice = Read-Host '输入 1 仅离线安装组件，按 Enter 安装并联网接入，其他输入取消'
    if ($choice -eq '') { $mode = 'connect' } elseif ($choice -ne '1') { exit 0 }
}`
		template = append([]byte("param([switch]$ComponentsOnly)\n"), template...)
	}
	source := strings.NewReplacer("/*PROMPT*/", prompt, "T3 Manager Setup", name, "/*INSTALLER*/", installer, "CONSOLE_URL", origin, "TM_VERSION", pkg.Version).Replace(string(template))
	// Windows PowerShell 5.1 needs the BOM for Chinese text.
	if err := os.WriteFile(os.Args[1], []byte("\ufeff"+source), 0600); err != nil {
		panic(err)
	}
	fmt.Println(pkg.Version)
}
