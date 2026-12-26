package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"errors"
	"time"
	"unicode/utf8"

	"golang.org/x/crypto/bcrypt"
)

const Lifetime = 8 * time.Hour

var ErrDenied = errors.New("access denied")

func Bootstrap(ctx context.Context, db *sql.DB, password []byte) error {
	if !utf8.Valid(password) || utf8.RuneCount(password) < 16 || len(password) > 72 {
		return errors.New("invalid password length")
	}
	hash, err := bcrypt.GenerateFromPassword(password, 12)
	if err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, "INSERT INTO administrators(username,password_hash) VALUES ('admin',$1)", hash)
	return err
}

func digest(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

func Login(ctx context.Context, db *sql.DB, username, password string) (string, time.Time, error) {
	var hash []byte
	if err := db.QueryRowContext(ctx, "SELECT password_hash FROM administrators WHERE username='admin'").Scan(&hash); err != nil {
		return "", time.Time{}, err
	}
	if len(password) > 72 || bcrypt.CompareHashAndPassword(hash, []byte(password)) != nil || username != "admin" {
		return "", time.Time{}, ErrDenied
	}
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", time.Time{}, err
	}
	token := base64.RawURLEncoding.EncodeToString(buf)
	expires := time.Now().UTC().Add(Lifetime).Truncate(time.Second)
	if _, err := db.ExecContext(ctx, "DELETE FROM sessions WHERE expires_at<=now()"); err != nil {
		return "", time.Time{}, err
	}
	_, err := db.ExecContext(ctx, "INSERT INTO sessions VALUES($1,$2,$3)", digest(token), username, expires)
	return token, expires, err
}

func Session(ctx context.Context, db *sql.DB, token string) (string, time.Time, error) {
	var name string
	var until time.Time
	err := db.QueryRowContext(ctx, "SELECT username,expires_at FROM sessions WHERE digest=$1 AND expires_at>now()", digest(token)).Scan(&name, &until)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrDenied
	}
	return name, until, err
}
func Logout(ctx context.Context, db *sql.DB, token string) error {
	_, err := db.ExecContext(ctx, "DELETE FROM sessions WHERE digest=$1", digest(token))
	return err
}
