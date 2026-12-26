#!/usr/bin/env bash
# Exercise the exact bundle with a disposable project and a dynamically named network.
set -euo pipefail
root=$PWD
dir=$(mktemp -d)
export COMPOSE_PROJECT_NAME="console-check-$$-$RANDOM"
export CONSOLE_NETWORK="$COMPOSE_PROJECT_NAME-ingress"
export PUBLIC_ORIGIN=https://console.example.org
export RELEASE_DIR="$dir/app"
mkdir "$RELEASE_DIR"
tar xzf release/console.tar.gz -C "$RELEASE_DIR"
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
