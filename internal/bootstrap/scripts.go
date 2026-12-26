// Package bootstrap renders self-contained installers for the configured HTTPS origin.
package bootstrap

import (
	"embed"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
)

//go:embed install.sh install.ps1 provider.cjs setup.cjs assets.json
var files embed.FS

func Installer(origin, name string) http.HandlerFunc {
	read := func(file string) string {
		data, err := files.ReadFile(file)
		if err != nil {
			panic(err)
		}
		return string(data)
	}
	quoted, _ := json.Marshal(origin)
	source := "const origin = " + string(quoted) + ";\nconst assets = " + read("assets.json") + ";\n" + read("provider.cjs") + "\n" + read("setup.cjs")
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
	script := strings.Replace(read(name), "/*SETUP*/", source, 1)
	length := fmt.Sprint(len(script))
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", length)
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte(script))
	}
}
