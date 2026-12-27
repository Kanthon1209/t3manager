// Package bootstrap renders self-contained installers for the configured HTTPS origin.
package bootstrap

import (
	"crypto/sha256"
	"embed"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
)

//go:embed windows.ps1 node-online.ps1 win.ps1 install.sh install.ps1 provider.cjs cli-install.cjs client.cjs tm.cjs setup.cjs windows-runner.cjs windows-processes.ps1 assets.json
var files embed.FS

func render(origin, name, version string) string {
	return renderWithBundle(origin, name, version, "")
}

// WindowsOfflineInstaller uses the MSI directory as the only archive source.
func WindowsOfflineInstaller(origin, version, arch string) string {
	if arch != "x64" && arch != "arm64" {
		panic("invalid Windows architecture")
	}
	return renderWithBundle(origin, "install.ps1", version, arch)
}

func renderWithBundle(origin, name, version, arch string) string {
	read := func(file string) string {
		data, err := files.ReadFile(file)
		if err != nil {
			panic(err)
		}
		return string(data)
	}
	template := read(name)
	if name == "win.ps1" || name == "install.ps1" {
		guard := ""
		if name == "install.ps1" {
			guard = "if (!$PSCommandPath -and $LASTEXITCODE) { throw 'Installer download failed.' }"
		}
		nodeSource := strings.TrimRight(read("node-online.ps1"), "\r\n")
		if arch != "" {
			nodeSource = `        if ($target -ne 'win-` + arch + `') { throw 'Wrong MSI architecture. Download the package for your CPU.' };
        if (!(Test-NodeVersion $runtime)) {
            Write-Host 'Preparing private runtime...';
            $zip = Join-Path $PSScriptRoot 'node.zip';`
			template = strings.Replace(template, "& $runtime $entry", `& $runtime $entry --offline $PSScriptRoot $mode
            if ($mode -eq 'components') {
                if ($LASTEXITCODE -ne 0) { throw 'Offline installation failed.' }
                return
            }`, 1)
		}
		template = strings.NewReplacer("/*NODE_SOURCE*/", nodeSource, "/*GUARD*/", guard, "/*ACTION*/", strings.TrimRight(template, "\r\n")).Replace(read("windows.ps1"))
	}
	if name == "win.ps1" {
		// Native curl pipes each line separately to Invoke-Expression.
		lines := strings.Split(strings.TrimSpace(template), "\n")
		for i := range lines {
			lines[i] = strings.TrimSpace(lines[i])
		}
		launcher := strings.Join(lines, " ")
		digest := sha256.Sum256([]byte(render(origin, "install.ps1", version)))
		return strings.NewReplacer(
			"INSTALL_URL", strings.ReplaceAll(origin, "'", "''")+"/install.ps1",
			"INSTALL_SHA256", fmt.Sprintf("%x", digest),
		).Replace(launcher)
	}
	quoted, _ := json.Marshal(origin)
	source := "const origin = " + string(quoted) + ";\nconst assets = " + read("assets.json") + ";\n" + read("client.cjs") + "\n" + read("provider.cjs") + "\n" + read("setup.cjs")
	runner, _ := json.Marshal(read("windows-runner.cjs"))
	workers, _ := json.Marshal(read("windows-processes.ps1"))
	release, _ := json.Marshal(version)
	cli, _ := json.Marshal("const tmVersion = " + string(release) + ";\nconst tmOrigin = " + string(quoted) + ";\n" + read("client.cjs") + "\n" + read("tm.cjs"))
	source = "const windowsProcesses = " + string(workers) + ";\nconst windowsRunner = " + string(runner) + ";\nconst tmSource = " + string(cli) + ";\n" + read("cli-install.cjs") + "\n" + source
	// Windows PowerShell may decode native curl output with a legacy code page.
	if name == "install.ps1" {
		var ascii strings.Builder
		for _, r := range source {
			if r > 127 {
				fmt.Fprintf(&ascii, `\u{%x}`, r)
			} else {
				ascii.WriteRune(r)
			}
		}
		source = ascii.String()
	}
	return strings.Replace(template, "/*SETUP*/", source, 1)
}

func Installer(origin, name, version string) http.HandlerFunc {
	script := render(origin, name, version)
	length := fmt.Sprint(len(script))
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", length)
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte(script))
	}
}
