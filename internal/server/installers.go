package server

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// The offline assistant is published independently of the console. Only serve
// the two selected packages and their checksums, never the directory itself.
var packageVersion = regexp.MustCompile("^[0-9]+[.][0-9]+[.][0-9]+$")

type windowsPackage struct {
	Arch    string `json:"arch"`
	Version string `json:"version"`
	File    string `json:"file"`
	Bytes   int64  `json:"bytes"`
}

func (s *server) windowsPackages() []windowsPackage {
	packages := []windowsPackage{}
	if s.Downloads == "" {
		return packages
	}
	raw, err := os.ReadFile(filepath.Join(s.Downloads, "version"))
	version := strings.TrimSpace(string(raw))
	if err != nil || !packageVersion.MatchString(version) {
		return packages
	}
	for _, arch := range []string{"x64", "arm64"} {
		name := "T3-Manager-Offline-" + version + "-" + arch + ".msi"
		file := filepath.Join(s.Downloads, name)
		info, err := os.Lstat(file)
		if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
			continue
		}
		sum, err := os.Lstat(file + ".sha256")
		if err != nil || !sum.Mode().IsRegular() || sum.Size() == 0 {
			continue
		}
		packages = append(packages, windowsPackage{arch, version, name, info.Size()})
	}
	return packages
}

func (s *server) installers(w http.ResponseWriter, r *http.Request) {
	if !s.admin(w, r) {
		return
	}
	packages := s.windowsPackages()
	name := r.PathValue("file")
	if name == "" {
		respond(w, packages)
		return
	}
	for _, pkg := range packages {
		if name != pkg.File && name != pkg.File+".sha256" {
			continue
		}
		file, err := os.Open(filepath.Join(s.Downloads, name))
		if err != nil {
			break
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() {
			break
		}
		// The normal API write deadline is 15s. Allow slow downloads and
		// byte-range retries without changing the limit on other requests.
		_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(2 * time.Hour))
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
		http.ServeContent(w, r, name, info.ModTime(), file)
		return
	}
	http.NotFound(w, r)
}
