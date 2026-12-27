#!/usr/bin/env bash
set -euo pipefail
python3 scripts/check.py
version=$(python3 -c 'import json;print(json.load(open("apps/frontend/package.json"))["version"])')
revision=$(git rev-parse HEAD)
test -s apps/frontend/out/index.html
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
mkdir "$dir/web"
cp -R apps/frontend/out/{index.html,icon.svg,favicon.svg,_next} "$dir/web/"
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "-s -w -X main.version=$version -X main.revision=$revision" -o "$dir/server" ./cmd/server
test "$("$dir/server" version)" = "$version $revision"
printf '%s\n' "$revision" > "$dir/REVISION"
cp deployments/workspaces.caddy deployments/init-role.sh deployments/compose.yaml deployments/console.caddy "$dir/"
mkdir -p release
tar -C "$dir" -czf release/console.tar.gz server web REVISION compose.yaml console.caddy workspaces.caddy init-role.sh
(cd release && sha256sum console.tar.gz > SHA256SUMS)
