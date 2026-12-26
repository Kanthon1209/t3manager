#!/usr/bin/env bash
# Run from a private deployment directory with PUBLIC_ORIGIN and both database secrets.
set -euo pipefail
RELEASE_DIR=$(realpath "${1:?Path to verified release}")
export RELEASE_DIR
test -f "$RELEASE_DIR/REVISION"
: "${PUBLIC_ORIGIN:?Set PUBLIC_ORIGIN}"
test -s db_password && test -s postgres_password || exit 1
exec 9>.deploy.lock
flock -n 9
compose() {
    docker compose --project-directory "$PWD" -f "$RELEASE_DIR/compose.yaml" "$@"
}
compose config --quiet </dev/null
if [[ ! -d relay ]]; then mkdir -m 755 relay; fi
if [[ ! -d enrollment ]]; then mkdir -m 755 enrollment; fi
# The release-specific init script mount changes path even when its content is identical.
database_flags=()
# Compare both database definitions using the same release path. A console-only
# mount change should not interrupt the running database.
database_config() {
    docker compose --project-directory "$PWD" -f "$1/compose.yaml" config --format json database
}
if [[ -L current ]] && previous_db=$(database_config current) &&
   next_db=$(database_config "$RELEASE_DIR") && [[ "$previous_db" == "$next_db" ]] &&
   cmp -s current/init-role.sh "$RELEASE_DIR/init-role.sh"; then
    database_flags+=(--no-recreate)
fi
compose up --wait --wait-timeout 80 -d "${database_flags[@]}" database </dev/null
compose run --rm -T --no-deps console /app/server migrate </dev/null
if [[ ${2-} == --bootstrap ]]; then
    compose run --rm -T --no-deps console /app/server init-admin
fi
services=(console)
if [[ -n $(compose config --format json console | python3 -c 'import json,sys; print(json.load(sys.stdin)["services"]["console"]["environment"].get("WORKSPACE_ZONE") or "")') ]]; then
    test -x relay/frps && test -s relay/key || exit 1
    services+=(relay)
fi
compose up -d --no-deps --wait --wait-timeout 80 "${services[@]}"
compose exec -T console /app/server version
ln -s "$RELEASE_DIR" ".current-$$"
mv -Tf ".current-$$" current
