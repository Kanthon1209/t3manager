CREATE TABLE administrators (
    username text PRIMARY KEY,
    password_hash bytea NOT NULL
);
CREATE TABLE sessions (
    digest bytea PRIMARY KEY,
    username text NOT NULL REFERENCES administrators ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE devices (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text UNIQUE NOT NULL,
    last_seen timestamptz
);
