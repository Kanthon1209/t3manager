package store

import (
	"os"
	"testing"
)

// Use a private schema so this test can run concurrently with server tests.
func TestUpgradeDevices(t *testing.T) {
	if os.Getenv("PGDATABASE") != "t3_manager_test" {
		t.Skip("requires disposable database")
	}
	db, err := Open()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	ctx := t.Context()
	exec := func(sql string) {
		t.Helper()
		if _, err := db.ExecContext(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	exec("CREATE SCHEMA upgrade_fixture; SET search_path=upgrade_fixture")
	defer exec("DROP SCHEMA upgrade_fixture CASCADE")
	exec("CREATE TABLE schema_versions(version integer PRIMARY KEY); INSERT INTO schema_versions VALUES(1)")
	exec(initial)
	exec(workspaces)
	exec("INSERT INTO devices(name,display_name,revoked_at) VALUES ('office.test','Office',NULL),('old.test','Old',now()),('fixed.test',NULL,NULL)")
	for range 2 {
		if err = Migrate(ctx, db); err != nil {
			t.Fatal(err)
		}
	}
	check := func(sql string) {
		t.Helper()
		var ok bool
		if err := db.QueryRowContext(ctx, sql).Scan(&ok); err != nil || !ok {
			t.Fatalf("migration assertion failed: %v", err)
		}
	}
	check("SELECT count(*)=2 FROM workspace_origins")
	check("SELECT address=name AND browser_host=name AND unbound_at IS NULL FROM devices WHERE name='office.test'")
	check("SELECT unbound_at IS NOT NULL FROM devices WHERE name='old.test'")
	check("SELECT address IS NULL AND unbound_at IS NOT NULL AND revoked_at IS NOT NULL FROM devices WHERE name='fixed.test'")
	check("SELECT count(*)=1 FROM device_events WHERE action='retire_fixed'")
	for _, query := range []string{"INSERT INTO devices(name) VALUES ('fixed2.test')", "UPDATE devices SET unbound_at=NULL WHERE name='fixed.test'"} {
		if _, err = db.ExecContext(ctx, query); err == nil {
			t.Fatal("fixed registration allowed")
		}
	}
	exec("UPDATE devices SET paused_at=now() WHERE name='office.test'")
	check("SELECT revoked_at IS NOT NULL AND unbound_at IS NULL FROM devices WHERE name='office.test'")
	exec("UPDATE devices SET paused_at=NULL WHERE name='office.test'")
	check("SELECT revoked_at IS NULL FROM devices WHERE name='office.test'")
	exec("INSERT INTO devices(name,display_name) VALUES ('legacy.test','Legacy')")
	exec("UPDATE devices SET revoked_at=now() WHERE name='legacy.test'")
	check("SELECT unbound_at IS NOT NULL AND address=name FROM devices WHERE name='legacy.test'")
}
