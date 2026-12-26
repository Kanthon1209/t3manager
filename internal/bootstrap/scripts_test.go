package bootstrap

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestPackages(t *testing.T) {
	data, err := files.ReadFile("assets.json")
	if err != nil {
		t.Fatal(err)
	}
	var targets map[string]map[string][]string
	if err = json.Unmarshal(data, &targets); err != nil {
		t.Fatal(err)
	}
	for _, platform := range []string{"linux-x64", "linux-arm64", "darwin-arm64", "win32-arm64", "win32-x64"} {
		for tool, repo := range map[string]string{"codex": "openai/codex", "t3": "pingdotgg/t3code", "frp": "fatedier/frp"} {
			asset := targets[platform][tool]
			if len(asset) != 2 || !strings.HasPrefix(asset[0], "https://github.com/"+repo+"/releases/download/") {
				t.Fatalf("unexpected source %s %s", platform, tool)
			}
			digest, err := hex.DecodeString(asset[1])
			if err != nil || len(digest) != 32 {
				t.Fatal("missing package digest")
			}
		}
	}
}

func TestWindowsLauncher(t *testing.T) {
	for _, origin := range []string{"https://console.example.org", "https://other.example.org:8443"} {
		get := func(name string) string {
			rec := httptest.NewRecorder()
			Installer(origin, name, "1.2.3")(rec, httptest.NewRequest("GET", "/", nil))
			if rec.Result().ContentLength != int64(rec.Body.Len()) {
				t.Fatalf("%s response length mismatch", name)
			}
			return rec.Body.String()
		}
		launcher := get("win.ps1")
		if len(launcher) > 4096 || strings.ContainsAny(launcher, "\r\n") || strings.Contains(launcher, "INSTALL_") {
			t.Fatal("expected a single PowerShell command without placeholders")
		}
		if !strings.Contains(launcher, "https://nodejs.org/dist/") || !strings.Contains(launcher, "& $runtime -e") || strings.Contains(launcher, "/*") {
			t.Fatal("expected runtime preparation and Node download")
		}
		digest := sha256.Sum256([]byte(get("install.ps1")))
		if !strings.Contains(launcher, "'"+origin+"/install.ps1'") || !strings.Contains(launcher, "'"+hex.EncodeToString(digest[:])+"'") {
			t.Fatal("launcher must verify the exact installer served by its origin")
		}
	}
}

func TestRenderedSyntax(t *testing.T) {
	rec := httptest.NewRecorder()
	Installer("https://console.example.org", "install.sh", "1.2.3")(rec, httptest.NewRequest("GET", "/install.sh", nil))
	if rec.Result().ContentLength != int64(rec.Body.Len()) {
		t.Fatal("installer length must match the complete response")
	}
	script := rec.Body.String()
	cmd := exec.Command("sh", "-n")
	cmd.Stdin = strings.NewReader(script)
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	_, source, ok := strings.Cut(script, "<<'T3_MANAGER_SOURCE'\n")
	if !ok {
		t.Fatal("missing common source")
	}
	source, _, ok = strings.Cut(source, "\nT3_MANAGER_SOURCE\n")
	if !ok {
		t.Fatal("unterminated common source")
	}
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node not installed")
	}
	cmd = exec.Command("node", "--check")
	cmd.Stdin = strings.NewReader(source)
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
}

func TestInteractiveSetup(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux service harness")
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node not installed")
	}
	dir := t.TempDir()
	tests, err := os.ReadFile("setup_test.cjs")
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	Installer("https://console.example.org", "install.ps1", "1.2.3")(rec, httptest.NewRequest("GET", "/install.ps1", nil))
	if rec.Result().ContentLength != int64(rec.Body.Len()) {
		t.Fatal("installer length must match the complete response")
	}
	script := rec.Body.String()
	for _, r := range script {
		if r > 127 {
			t.Fatal("Windows installer must survive legacy code pages")
		}
	}
	_, source, ok := strings.Cut(script, "$source = @'\n")
	if !ok {
		t.Fatal("missing PowerShell source")
	}
	source, _, ok = strings.Cut(source, "\nmain().catch(")
	if !ok {
		t.Fatal("missing entry point")
	}
	name := filepath.Join(dir, "test.cjs")
	if err := os.WriteFile(name, append([]byte(source+"\n"), tests...), 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(node, name)
	cmd.Env = []string{"HOME=" + dir, "PATH=/usr/bin:/bin"}
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}
