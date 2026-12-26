#!/bin/sh
set -eu
install_t3_manager() {
umask 077
# Keep the short-lived invitation out of child processes and download URLs.
invitation=${T3_INVITE-}
unset T3_INVITE
[ "$(id -u)" != 0 ] || { echo "Run as your regular account, without sudo." >&2; exit 1; }
case "$(uname -s)-$(uname -m)" in
 Linux-x86_64) target=linux-x64; digest=041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463 ;;
 Linux-aarch64|Linux-arm64) target=linux-arm64; digest=c43161714546e5d65752727747aa2cec49248b03429bc26d406a8c1b097cee85 ;;
 Darwin-arm64) target=darwin-arm64; digest=3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b ;;
 *) echo "Requires Linux x64/arm64 or a native Apple silicon terminal." >&2; exit 1 ;;
esac
root="$HOME/.t3-manager"
mkdir -p "$root"
chmod 700 "$root"
stage=$(mktemp -d "$root/setup.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
name=node-v22.24.0-$target
runtime="$root/$name"
if [ "$(node --version 2>/dev/null || :)" = v22.24.0 ]; then
 runtime=$(command -v node)
elif [ "$("$runtime" --version 2>/dev/null || :)" != v22.24.0 ]; then
 echo "Preparing private runtime..."
 curl -q -fSL --proto '=https' --proto-redir '=https' --retry 2 "https://nodejs.org/dist/v22.24.0/$name.tar.gz" -o "$stage/node.tgz"
 if command -v sha256sum >/dev/null; then
  actual=$(sha256sum < "$stage/node.tgz")
 else
  actual=$(shasum -a 256 < "$stage/node.tgz")
 fi
 [ "${actual%% *}" = "$digest" ] || { echo "Runtime checksum mismatch" >&2; exit 1; }
 tar -xzf "$stage/node.tgz" -C "$stage" "$name/bin/node"
 [ "$("$stage/$name/bin/node" --version)" = v22.24.0 ] || exit 1
 mv -f "$stage/$name/bin/node" "$runtime"
fi
echo "Node.js v22.24.0 ready"
cat > "$stage/setup.cjs" <<'T3_MANAGER_SOURCE'
/*SETUP*/
T3_MANAGER_SOURCE
if [ -t 1 ] && [ -r /dev/tty ]; then
 T3_INVITE="$invitation" "$runtime" "$stage/setup.cjs" </dev/tty
else
 T3_INVITE="$invitation" "$runtime" "$stage/setup.cjs"
fi
}
install_t3_manager
