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
  compose down -v --remove-orphans
  rm -rf "$dir"
}
trap cleanup EXIT
for file in db_password postgres_password; do
  openssl rand -hex 32 > "$file"
  chmod 444 "$file"
done
openssl rand -hex 24 | "$root/scripts/deploy.sh" "$RELEASE_DIR" --bootstrap
compose exec -T console wget -qO- http://127.0.0.1:8080/api/health | grep -F "$(cat app/REVISION)"
test "$(compose exec -T database psql -U postgres -d manager -Atc "SELECT rolsuper FROM pg_roles WHERE rolname='manager'")" = f

database=$(compose ps -q database)
test -n "$database"
"$root/scripts/deploy.sh" "$dir/next"
test "$(readlink current)" = "$dir/next"
test "$(compose ps -q database)" = "$database"
compose exec -T console wget -qO /dev/null http://127.0.0.1:8080/
