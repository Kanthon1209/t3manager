package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/Kanthon1209/t3manager/internal/auth"
	"github.com/Kanthon1209/t3manager/internal/server"
	"github.com/Kanthon1209/t3manager/internal/store"
)

var version = "dev"
var revision = "local"

func main() {
	if len(os.Args) == 2 && os.Args[1] == "version" {
		fmt.Println(version, revision)
		return
	}
	db, err := store.Open()
	if err != nil {
		log.Fatal("Database configuration unavailable")
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err = store.Migrate(ctx, db); err != nil {
		log.Fatal("Database migration failed")
	}
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "migrate":
			return
		case "init-admin":
			password, err := io.ReadAll(io.LimitReader(os.Stdin, 80))
			if err != nil || auth.Bootstrap(ctx, db, bytes.TrimRight(password, "\r\n")) != nil {
				log.Fatal("Administrator setup failed. Check password requirements and existing account.")
			}
			return
		default:
			log.Fatal("Unknown command")
		}
	}
	origin := os.Getenv("PUBLIC_ORIGIN")
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Host == "" || origin != "https://"+u.Host {
		log.Fatal("Expected an HTTPS origin")
	}
	web := os.Getenv("WEB_ROOT")
	if web == "" {
		web = "/app/web"
	}
	if _, err = os.Stat(web + "/index.html"); err != nil {
		log.Fatal("Web assets missing")
	}
	profiles, err := server.Profiles("/run/enrollment/profiles.json")
	if err != nil {
		log.Fatal("Invalid gateway profiles")
	}
	monitor := server.NewMonitor(os.Getenv("WORKSPACE_GATEWAY"))
	s := &http.Server{Addr: ":8080", Handler: server.New(db, server.Options{Monitor: monitor, Profiles: profiles, Origin: origin, Web: web, Version: version, Revision: revision}), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16384}
	stop, done := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer done()
	go monitor.Run(stop, db, profiles)
	go func() {
		<-stop.Done()
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		_ = s.Shutdown(ctx)
	}()
	if err = s.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal("HTTP server stopped")
	}
}
