#!/usr/bin/env bash
# Run from a private deployment directory with PUBLIC_ORIGIN and both database secrets.
set -euo pipefail
export RELEASE_DIR=$(realpath "${1:?Path to verified release}")
test -f "$RELEASE_DIR/REVISION"
: "${PUBLIC_ORIGIN:?Set PUBLIC_ORIGIN}"
test -s db_password && test -s postgres_password || exit 1
exec 9>.deploy.lock
flock -n 9
compose() {
    docker compose --project-directory "$PWD" -f "$RELEASE_DIR/compose.yaml" "$@"
}
compose config --quiet </dev/null
compose up --wait -d database </dev/null
compose run --rm -T --no-deps console /app/server migrate </dev/null
if [[ ${2-} == --bootstrap ]]; then
    compose run --rm -T --no-deps console /app/server init-admin
fi
compose up -d --wait --wait-timeout 80 console
compose exec -T console /app/server version
ln -s "$RELEASE_DIR" ".current-$$"
mv -Tf ".current-$$" current
