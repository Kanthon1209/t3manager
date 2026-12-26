"""Fetch the successful main build for one approved commit into a new directory."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import tarfile
import tempfile
import time
import urllib.request
import zipfile


class Redirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        request = super().redirect_request(*args, **kwargs)
        if request is not None:
            request.remove_header("Authorization")
            if request.type != "https":
                raise ValueError("Expected HTTPS")
        return request


def fetch(path, binary=False):
    request = urllib.request.Request("https://api.github.com/repos/" + repository + path)
    request.add_unredirected_header("Authorization", "Bearer " + token)
    request.add_header("User-Agent", "console-release")
    with urllib.request.build_opener(Redirect()).open(request, timeout=90) as response:
        return response.read() if binary else json.load(response)


def require(condition, reason):
    if not condition:
        raise SystemExit(reason)


def successful_run(revision, wait):
    deadline = time.monotonic() + wait
    while True:
        runs = fetch("/actions/workflows/ci-cd.yml/runs?branch=main&event=push&head_sha=" + revision)
        if runs["workflow_runs"]:
            run = runs["workflow_runs"][0]
            require(run["head_sha"] == revision, "Unexpected build commit")
            if run["conclusion"]:
                require(run["conclusion"] == "success", "Build " + run["conclusion"])
                return run
        require(time.monotonic() < deadline, "Build not ready")
        time.sleep(min(8, max(0, deadline - time.monotonic())))


def unpack(data, target, revision):
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        stage = Path(tmp) / "app"
        stage.mkdir()
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as bundle:
            for entry in bundle:
                require(entry.isfile() or entry.isdir(), "Unexpected archive member")
                bundle.extract(entry, stage, filter="data")
        require((stage / "REVISION").read_text().strip() == revision, "Revision mismatch")
        # Host umask can be 077. Only the published tree is mounted by the non-root service.
        for directory, _, files in os.walk(stage):
            Path(directory).chmod(0o755)
            for name in files:
                path = Path(directory) / name
                path.chmod(0o755 if path in (stage / "server", stage / "init-role.sh") else 0o644)
        stage.rename(target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository")
    parser.add_argument("revision")
    parser.add_argument("destination", type=Path)
    parser.add_argument("--wait", type=int, default=0, help="seconds to wait for CI")
    args = parser.parse_args()
    repository, revision = args.repository, args.revision
    require(re.fullmatch(r"[\w.-]+/[\w.-]+", repository), "Invalid repository")
    require(re.fullmatch(r"[a-f0-9]{40}", revision), "Expected full commit ID")
    token = Path(os.environ["GH_FILE"]).read_text().strip()
    target = args.destination.absolute()
    require(not target.exists(), "Release already present")
    run = successful_run(revision, args.wait)
    items = fetch("/actions/runs/%d/artifacts" % run["id"])["artifacts"]
    artifact, = [a for a in items if a["name"] == "console-" + revision and not a["expired"]]
    raw = fetch("/actions/artifacts/%d/zip" % artifact["id"], True)
    require("sha256:" + hashlib.sha256(raw).hexdigest() == artifact["digest"], "Artifact mismatch")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        data = archive.read("console.tar.gz")
        require(hashlib.sha256(data).hexdigest() == archive.read("SHA256SUMS").decode().split()[0],
                "Package mismatch")
    unpack(data, target, revision)
    print("Verified build", run["id"], revision)
