#!/usr/bin/env bash
# Operator-triggered compatible upgrades of an existing deployment.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root=$PWD
: "${PUBLIC_ORIGIN:?Set the console HTTPS origin}"
: "${GH_FILE:?Set the path to a read-only Actions token}"
: "${DEPLOY_DIR:?Set the existing deployment directory}"
test -s "$GH_FILE"
dir=$(realpath "$DEPLOY_DIR")
test -L "$dir/current"
exec 8>"$dir/.release.lock"
flock -n 8
previous=$(realpath "$dir/current")
revision=$(git rev-parse HEAD)
version=$(python3 -c 'import json;print(json.load(open("apps/frontend/package.json"))["version"])')
tag=v$version
remote=$(git remote get-url origin)
[[ $remote =~ ^https://github\.com/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)\.git$ ]]
repository=${BASH_REMATCH[1]}
test "$(git remote get-url --push origin)" = "$remote"
clean_main() {
    [[ $(git branch --show-current) == main && -z $(git status --porcelain) &&
       $(git rev-parse HEAD) == "$revision" ]]
}
clean_main
git pull --ff-only origin main
clean_main || { echo "Review the updated branch and re-run checks." >&2; exit 1; }
remote_tag=$(git ls-remote --tags origin "refs/tags/$tag")
test -z "$remote_tag" || { echo "Tag already published" >&2; exit 1; }
if git show-ref --verify --quiet "refs/tags/$tag"; then
    test "$(git cat-file -t "$tag")" = tag
    test "$(git rev-parse "$tag^{}")" = "$revision"
fi
./task modules:check
git -c push.followTags=false push origin "$revision:refs/heads/main"
echo "Waiting for the verified main build of $revision"
target="$dir/releases/$revision"
scratch=$(mktemp -d "$dir/.release-XXXXXX")
trap 'rm -rf "$scratch"' EXIT
python3 scripts/pull-release.py "$repository" "$revision" "$scratch/app" --wait 900
test "$("$scratch/app/server" version)" = "$version $revision"
clean_main
main=$(git ls-remote origin refs/heads/main)
test "${main%%[[:space:]]*}" = "$revision"
test "$(realpath "$dir/current")" = "$previous"
if [[ -e $target ]]; then
    diff -qr "$scratch/app" "$target" >/dev/null
else
    mv -T "$scratch/app" "$target"
fi
verify() {
    python3 "$root/scripts/verify.py" "$PUBLIC_ORIGIN" "$target" "$version"
}
if [[ $previous != "$target" ]]; then
    prior=$(cat "$previous/REVISION")
    git merge-base --is-ancestor "$prior" "$revision"
    prior_version=$("$previous/server" version)
    python3 "$root/scripts/verify.py" "$PUBLIC_ORIGIN" "$previous" "${prior_version%% *}"
    (
        cd "$dir"
        export RELEASE_DIR="$previous"
        compose() { docker compose --project-directory "$dir" -f "$previous/compose.yaml" "$@"; }
        mkdir -p backups
        backup=$(mktemp -d "backups/pre-$tag-XXXXXXXX")
        echo "$previous" > "$backup/previous"
        compose exec -T database pg_dump -U postgres -d manager -Fc > "$backup/manager.dump"
        compose exec -T database pg_restore -l < "$backup/manager.dump" >/dev/null
        echo "Backup verified. Deploying $revision"
    )
    # Only use this command for backward-compatible migrations.
    if ! (cd "$dir" && "$root/scripts/deploy.sh" "$target") || ! verify; then
        echo "Upgrade or verification failed. Restoring the previous application." >&2
        (cd "$dir" && "$root/scripts/deploy.sh" "$previous")
        python3 "$root/scripts/verify.py" "$PUBLIC_ORIGIN" "$previous" "${prior_version%% *}"
        exit 1
    fi
else
    verify
fi
clean_main
if ! git show-ref --verify --quiet "refs/tags/$tag"; then
    git tag -a "$tag" "$revision" -m "Release $tag"
fi
git -c push.followTags=false push origin "refs/tags/$tag:refs/tags/$tag"
refs=$(git ls-remote origin "refs/tags/$tag" "refs/tags/$tag^{}")
grep -Fxq "$(git rev-parse "$tag")"$'\t'"refs/tags/$tag" <<< "$refs"
grep -Fxq "$revision"$'\t'"refs/tags/$tag^{}" <<< "$refs"
echo "Published and verified $tag $revision"
