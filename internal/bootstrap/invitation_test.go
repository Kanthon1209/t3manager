package bootstrap

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Exercise the shell wrapper without downloading tools or touching host services.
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
		cmd.Stdin = strings.NewReader(render(origin, "install.sh", "1.2.3"))
		run(cmd)
	}
}
