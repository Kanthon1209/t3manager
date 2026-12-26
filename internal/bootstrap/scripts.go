// Package bootstrap renders self-contained installers for the configured HTTPS origin.
package bootstrap

import (
	"embed"
	"encoding/json"
	"net/http"
	"strings"
)

//go:embed install.sh install.ps1 setup.cjs assets.json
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
	source := "const origin = " + string(quoted) + ";\nconst assets = " + read("assets.json") + ";\n" + read("setup.cjs")
	script := strings.Replace(read(name), "/*SETUP*/", source, 1)
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte(script))
	}
}
