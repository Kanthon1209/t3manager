package store

import (
	"context"
	"database/sql"
	_ "embed"
	"errors"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
)

//go:embed 001_init.sql
var initial string

//go:embed 002_workspaces.sql
var workspaces string

//go:embed 003_devices.sql
var devices string

//go:embed 004_retire_fixed.sql
var retireFixed string

func Open() (*sql.DB, error) {
	cfg, err := pgx.ParseConfig("")
	if err != nil {
		return nil, err
	}
	if file := os.Getenv("DB_PASSWORD_FILE"); file != "" {
		b, err := os.ReadFile(file)
		if err != nil {
			return nil, err
		}
		cfg.Password = strings.TrimSpace(string(b))
	}
	db := stdlib.OpenDB(*cfg)
	db.SetMaxOpenConns(6)
	db.SetMaxIdleConns(2)
	db.SetConnMaxLifetime(30 * time.Minute)
	return db, nil
}

func Migrate(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(7344101)"); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "CREATE TABLE IF NOT EXISTS schema_versions (version integer PRIMARY KEY)"); err != nil {
		return err
	}
	var version int
	if err = tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(version),0) FROM schema_versions").Scan(&version); err != nil {
		return err
	}
	switch version {
	case 0:
		if _, err = tx.ExecContext(ctx, initial); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO schema_versions VALUES (1)"); err != nil {
			return err
		}
	case 1:
	default:
		return errors.New("unsupported schema version")
	}
	var applied bool
	if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='devices' AND column_name='approval_digest')").Scan(&applied); err != nil {
		return err
	}
	if !applied {
		if _, err = tx.ExecContext(ctx, workspaces); err != nil {
			return err
		}
	}
	if err = tx.QueryRowContext(ctx, "SELECT to_regclass('workspace_origins') IS NOT NULL").Scan(&applied); err != nil {
		return err
	}
	if !applied {
		if _, err = tx.ExecContext(ctx, devices); err != nil {
			return err
		}
	}
	if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT FROM pg_constraint WHERE conrelid='devices'::regclass AND conname='devices_fixed_retired')").Scan(&applied); err != nil {
		return err
	}
	if !applied {
		if _, err = tx.ExecContext(ctx, retireFixed); err != nil {
			return err
		}
	}
	return tx.Commit()
}
