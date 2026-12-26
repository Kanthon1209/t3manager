package bootstrap

import (
	"encoding/hex"
	"encoding/json"
	"net/http/httptest"
	"os/exec"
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
func TestRenderedSyntax(t *testing.T) {
	rec := httptest.NewRecorder()
	Installer("https://console.example.org", "install.sh")(rec, httptest.NewRequest("GET", "/install.sh", nil))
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
