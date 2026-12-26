#!/bin/sh
set -eu
# Executed by the database entrypoint only when initializing a fresh volume.
export APP_DB_PASSWORD="$(cat /run/secrets/db_password)"
psql -v ON_ERROR_STOP=1 --username postgres --dbname manager <<'SQL'
\getenv app_password APP_DB_PASSWORD
CREATE ROLE manager LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO manager;
SQL
unset APP_DB_PASSWORD
