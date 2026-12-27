#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${PUBLIC_ORIGIN:?Set the console HTTPS origin}"
mkdir -p dist
out=$PWD/dist
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
case "$*" in
  "") variant=Setup; suffix="" ;;
  x64|arm64) variant=Offline; suffix="-$1" ;;
  *) echo "Usage: $0 [x64|arm64]" >&2; exit 2 ;;
esac
version=$(go run ./scripts/windows-msi/render.go "$stage/connect.ps1" "$@")
GOOS=windows GOARCH=386 CGO_ENABLED=0 go build -trimpath -ldflags='-s -w -H windowsgui' -o "$stage/T3Manager.exe" ./scripts/windows-msi/launcher/main_windows.go
cp scripts/windows-msi/setup.wxs "$stage/"
if [[ $variant == Offline ]]; then
  python3 scripts/windows-msi/offline.py "$1" "$stage"
fi
cd "$stage"
file="T3-Manager-$variant-$version$suffix.msi"
wixl -D Version="$version" -o "$file" setup.wxs
# Installed EXE (18), asynchronous without waiting (192). Run in the UI
# sequence only, after the transaction succeeds. Never enroll on repair,
# removal or unattended installs, or from an elevated deferred action.
msibuild "$file" \
  -q "INSERT INTO \`CustomAction\` (\`Action\`, \`Type\`, \`Source\`, \`Target\`) VALUES ('StartSetup', 210, 'Launcher', '')" \
  -q "INSERT INTO \`InstallUISequence\` (\`Action\`, \`Condition\`, \`Sequence\`) VALUES ('StartSetup', 'NOT Installed AND NOT REMOVE AND UILevel = 5', 6600)"
if [[ $variant == Offline ]]; then
  # Deferred installed EXE (1024 + 18) runs as the installing user after
  # InstallFiles, before InstallFinalize. Propagate failure on install/repair.
  msibuild "$file" \
    -q "INSERT INTO \`CustomAction\` (\`Action\`, \`Type\`, \`Source\`, \`Target\`) VALUES ('InstallComponentsOffline', 1042, 'Launcher', '--install-components')" \
    -q "INSERT INTO \`InstallExecuteSequence\` (\`Action\`, \`Condition\`, \`Sequence\`) VALUES ('InstallComponentsOffline', 'NOT REMOVE AND (NOT Installed OR REINSTALL)', 6500)"
fi
mv "$file" "$out/"
cd "$out"
sha256sum "$file" > "$file.sha256"
