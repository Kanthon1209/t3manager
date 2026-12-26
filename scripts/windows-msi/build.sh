#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${PUBLIC_ORIGIN:?Set the console HTTPS origin}"
mkdir -p dist
out=$PWD/dist
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
version=$(go run ./scripts/windows-msi/render.go "$stage/connect.ps1")
GOOS=windows GOARCH=386 CGO_ENABLED=0 go build -trimpath -ldflags='-s -w -H windowsgui' -o "$stage/T3Manager.exe" ./scripts/windows-msi/launcher/main_windows.go
cp scripts/windows-msi/setup.wxs "$stage/"
cd "$stage"
file="T3-Manager-Setup-$version.msi"
wixl -D Version="$version" -o "$file" setup.wxs
# Installed EXE (18), asynchronous without waiting (192). Run in the UI
# sequence only, after the transaction succeeds. Never enroll on repair,
# removal or unattended installs, or from an elevated deferred action.
msibuild "$file" \
  -q "INSERT INTO \`CustomAction\` (\`Action\`, \`Type\`, \`Source\`, \`Target\`) VALUES ('StartSetup', 210, 'Launcher', '')" \
  -q "INSERT INTO \`InstallUISequence\` (\`Action\`, \`Condition\`, \`Sequence\`) VALUES ('StartSetup', 'NOT Installed AND NOT REMOVE AND UILevel = 5', 6600)"
mv "$file" "$out/"
cd "$out"
sha256sum "$file" > "$file.sha256"
