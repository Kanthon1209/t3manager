package bootstrap

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Exercise both wrappers without downloading tools or touching host services.
func TestInvitationHandoff(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("CI shell harness")
	}
	dir := t.TempDir()
	write := func(name, data string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0700); err != nil {
			t.Fatal(err)
		}
	}
	run := func(cmd *exec.Cmd) {
		t.Helper()
		cmd.Dir = dir
		cmd.Env = append(cmd.Env, "HOME="+dir, "PATH="+dir+":/usr/bin:/bin")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("installer wrapper: %v\n%s", err, out)
		}
	}
	const origin = "https://console.example.org"
	const token = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	write("id", "#!/bin/sh\necho 1000\n")
	write("node", `#!/bin/sh
if [ "$1" = --version ]; then
  [ -z "$T3_INVITE" ] && echo v22.24.0
else
  [ -f "$1" ] && [ "$T3_INVITE" = "$EXPECTED" ]
fi
`)
	for _, value := range []string{token, ""} {
		cmd := exec.Command("sh")
		cmd.Env = []string{"EXPECTED=" + value, "T3_INVITE=" + value}
		cmd.Stdin = strings.NewReader(render(origin, "install.sh"))
		run(cmd)
	}
	t.Run("PowerShell", func(t *testing.T) {
		pwsh, err := exec.LookPath("pwsh")
		if err != nil {
			t.Skip("PowerShell not installed")
		}
		// Retain the actual launcher, checksum check and nested script scopes.
		// Replace only OS preparation and the Node executable on this runner.
		original := render(origin, "install.ps1")
		start := strings.Index(original, "        $invitation =")
		end := strings.Index(original, "        if ($LASTEXITCODE -ne 0) { throw 'Setup incomplete")
		if start < 0 || end <= start {
			t.Fatal("missing handoff")
		}
		handoff := original[start:end]
		write("check.ps1", fmt.Sprintf(`$ErrorActionPreference = 'Stop'
$global:LASTEXITCODE = 0
$env:T3_INVITE = 'previous'
$runtime = { if ($env:T3_INVITE -cne '%s') { throw 'wrong invitation' }; $global:called = $true }
$stage = $PWD
function curl.exe {
    if ($args[-1] -like '*/win') { Get-Content -Raw ./launcher.ps1 }
    else { Copy-Item ./installer.ps1 $args[-2] -Force }
}
& { $T3Invite='%s'; curl.exe -qfsS https://console.example.org/win | iex }
if (!$global:called -or $env:T3_INVITE -ne 'previous' -or $T3Invite) { throw 'incorrect scope' }
`, token, token))
		write("installer.ps1", original)
		// Validate the downloaded bytes first, then substitute the OS-specific setup.
		launcher := strings.Replace(render(origin, "win.ps1"), "[Text.Encoding]::UTF8.GetString($bytes)", "(Get-Content -Raw ./handoff.ps1)", 1)
		write("launcher.ps1", launcher)
		write("handoff.ps1", "& {\n"+handoff+"\n}")
		cmd := exec.Command(pwsh, "-NoProfile", "-NonInteractive", "-File", "check.ps1")
		cmd.Dir = dir
		cmd.Env = []string{"HOME=" + dir, "PATH=/usr/bin:/bin"}
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("PowerShell launcher: %v\n%s", err, out)
		}
	})
}
