#!/usr/bin/env bash
# Keep local installs and TypeScript state within this checkout, outside Git.
set -euo pipefail
cd "$(dirname "$0")/../apps/frontend"
exec 9<.
flock 9
docker run --rm --memory=800m --memory-swap=1400m --cpus=1.5 \
    --user "$(stat -c '%u:%g' .)" -e HOME=/tmp -e NEXT_TELEMETRY_DISABLED=1 \
    -e npm_config_cache=/web/.npm-cache -v "$PWD:/web" -w /web \
    node:22-alpine sh -ec '
    if [ "$1" = version ]; then
        exec npm version "$2" --no-git-tag-version
    fi
    key=$(node -e "
        const pkg = require(\"./package.json\");
        const lock = require(\"./package-lock.json\");
        // A product version bump alone does not change the installed dependencies.
        delete pkg.version;
        delete lock.version;
        delete lock.packages[\"\"].version;
        console.log(require(\"node:crypto\").createHash(\"sha256\")
          .update(JSON.stringify([pkg, lock, process.version, process.arch, process.platform]))
          .digest(\"hex\"));
    ")
    stamp=node_modules/.manager-dependencies
    if [ "$1" = full ] || [ ! -x node_modules/.bin/tsc ] || [ ! -x node_modules/.bin/next ] ||
       [ "$(cat "$stamp" 2>/dev/null || true)" != "$key" ]; then
        echo "Installing frontend dependencies"
        npm ci --prefer-offline --no-fund --no-audit
        echo "$key" > "$stamp"
    else
        echo "Reusing frontend dependencies"
    fi
    npm run check
    if [ "$1" = full ]; then npm run build; fi
' sh "$@"
