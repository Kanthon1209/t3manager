#!/usr/bin/env bash
# Exercise the exact bundle with a disposable project and a dynamically named network.
set -euo pipefail
python3 -m unittest discover -s scripts -p 'test_*.py'
root=$PWD
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
export COMPOSE_PROJECT_NAME="console-check-$$-$RANDOM"
export CONSOLE_NETWORK="$COMPOSE_PROJECT_NAME-ingress"
export PUBLIC_ORIGIN=https://console.example.org
export RELEASE_DIR="$dir/app"
# Use production extraction twice under a restrictive umask to test rolling updates.
python3 - "$dir" <<'PYTHON'
import os
from pathlib import Path
import runpy
import subprocess
import sys

os.umask(0o077)
unpack = runpy.run_path("scripts/pull-release.py")["unpack"]
data = Path("release/console.tar.gz").read_bytes()
revision = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
for name in ("app", "next"):
    unpack(data, Path(sys.argv[1]) / name, revision)
PYTHON
cd "$dir"
compose() { docker compose --project-directory "$PWD" -f app/compose.yaml "$@"; }
cleanup() {
  compose --profile dynamic down -v --remove-orphans
  rm -rf "$dir"
}
trap cleanup EXIT
for file in db_password postgres_password; do
  openssl rand -hex 32 > "$file"
  chmod 444 "$file"
done
openssl rand -hex 24 | tee admin | "$root/scripts/deploy.sh" "$RELEASE_DIR" --bootstrap
compose exec -T console wget -qO- http://127.0.0.1:8080/api/health | grep -F "$(cat app/REVISION)"
test "$(compose exec -T database psql -U postgres -d manager -Atc "SELECT rolsuper FROM pg_roles WHERE rolname='manager'")" = f

# Reproduce the previous core schema before upgrading. Keep a legacy device.
compose exec -T database psql -v ON_ERROR_STOP=1 -U postgres -d manager <<'SQL'
ALTER TABLE devices DROP CONSTRAINT devices_fixed_retired;
DROP TRIGGER legacy_access ON devices;
DROP FUNCTION sync_legacy_access();
DROP TABLE device_events, workspace_origins;
ALTER TABLE devices DROP COLUMN unbound_at, DROP COLUMN address, DROP COLUMN browser_host, DROP COLUMN paused_at, DROP COLUMN route_epoch, DROP COLUMN revision;
ALTER TABLE devices DROP COLUMN display_name, DROP COLUMN revoked_at, DROP COLUMN approval_digest, DROP COLUMN registered_at;
INSERT INTO devices(name) VALUES ('fixed.example.org');
SQL
database=$(compose ps -q database)
test -n "$database"
"$root/scripts/deploy.sh" "$dir/next"
test "$(compose exec -T database psql -U postgres -d manager -Atc "SELECT count(*) FROM devices WHERE display_name IS NULL AND revoked_at IS NOT NULL AND unbound_at IS NOT NULL")" = 1
test "$(readlink current)" = "$dir/next"
test "$(compose ps -q database)" = "$database"
compose exec -T console wget -qO /dev/null http://127.0.0.1:8080/

# Use the same pinned FRP distribution as the installer, on the CI runner only.
test "${GITHUB_ACTIONS:-}" = true || exit 0
read -r url digest < <(python3 -c 'import json,sys; print(*json.load(open(sys.argv[1]))["linux-x64"]["frp"])' "$root/internal/bootstrap/assets.json")
curl --retry 3 -fsSL "$url" -o frp.tar.gz
echo "$digest  frp.tar.gz" | sha256sum -c -
tar xzf frp.tar.gz --strip-components=1 --wildcards '*/frpc' '*/frps'
mv frps relay/
openssl rand 32 > relay/key
chmod 444 relay/key
export WORKSPACE_ZONE=pc.example.org
"$root/scripts/deploy.sh" "$dir/next"
cat > Caddyfile <<'CADDY'
{
  on_demand_tls {
    ask http://t3-manager-console:8081/ask
  }
}
CADDY
sed -e 's/${WORKSPACE_ZONE}/pc.example.org/g' -e '/^    tls {/a\        issuer internal' app/workspaces.caddy >> Caddyfile
edge=$(docker run -d --network "$CONSOLE_NETWORK" -v "$dir/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.10.2-alpine)
trap 'docker rm -f "$edge"; cleanup' EXIT
for i in {1..30}; do
  docker cp "$edge:/data/caddy/pki/authorities/local/root.crt" root.crt 2>/dev/null && break
  sleep 1
done
test -s root.crt
ip() { docker inspect -f "{{(index .NetworkSettings.Networks \"$CONSOLE_NETWORK\").IPAddress}}" "$1"; }
python3 "$root/scripts/gateway-smoke.py" "$(ip "$(compose ps -q console)")" "$(ip "$edge")" "$(compose --profile dynamic ps -q relay)"
