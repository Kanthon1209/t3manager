package bootstrap

import (
	"crypto/sha256"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Run the copied command in an isolated profile. Only the download sources,
// runtime version and interactive setup are fixtures. Windows uses native 5.1.
func TestWindowsBootstrap(t *testing.T) {
	shell := "pwsh"
	if runtime.GOOS == "windows" {
		shell = "powershell.exe"
	}
	if _, err := exec.LookPath(shell); err != nil {
		t.Skip("PowerShell not installed")
	}
	dir := t.TempDir()
	write := func(name, data string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const origin = "https://console.example.org"
	original := render(origin, "install.ps1", "1.2.3")
	launcher := render(origin, "win.ps1", "1.2.3")
	// Keep the full nested installer and verify the invitation at the Node boundary.
	start := strings.Index(original, "\nmain().catch(")
	end := strings.Index(original, "\n'@")
	if start < 0 || end <= start {
		t.Fatal("missing setup source")
	}
	// Run real setup for the existing-device path without touching any services.
	setup := original[:start] + `
if (win && fs.existsSync(config)) {
  Object.defineProperty(process.stdin,'isTTY',{value:true});
  Object.defineProperty(process.stdout,'isTTY',{value:true});
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
} else {
  if (win) installCLI();
  fs.writeFileSync('result',invitation || 'generic');
}` + original[end:]
	write("installer.ps1", setup)
	write("launcher.ps1", strings.Replace(launcher, fmt.Sprintf("%x", sha256.Sum256([]byte(original))), fmt.Sprintf("%x", sha256.Sum256([]byte(setup))), 1))
	write("mock.cjs", `globalThis.fetch = async (url,options) => {
  if (url !== 'https://console.example.org/install.ps1' || options.redirect !== 'error' || process.env.T3_INVITE)
    throw Error('unexpected download');
  return new Response(require('fs').readFileSync('installer.ps1'));
};`)
	script, err := filepath.Abs("windows_test.ps1")
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(shell, "-NoProfile", "-NonInteractive", "-File", script)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("Windows bootstrap: %v\n%s", err, out)
	}
}
