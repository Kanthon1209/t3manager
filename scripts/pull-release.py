"""Fetch the successful main build for one approved commit into a new directory."""
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sys
import tarfile
import tempfile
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


if __name__ == "__main__":
    repository, revision, destination = sys.argv[1:]
    require(re.fullmatch(r"[\w.-]+/[\w.-]+", repository), "Invalid repository")
    require(re.fullmatch(r"[a-f0-9]{40}", revision), "Expected full commit ID")
    token = Path(os.environ["GH_FILE"]).read_text().strip()
    target = Path(destination).resolve()
    require(not target.exists(), "Release already present")
    runs = fetch("/actions/workflows/ci-cd.yml/runs?branch=main&event=push&head_sha=" + revision)
    run = runs["workflow_runs"][0]
    require(run["head_sha"] == revision and run["conclusion"] == "success", "Build not ready")
    items = fetch("/actions/runs/%d/artifacts" % run["id"])["artifacts"]
    artifact, = [a for a in items if a["name"] == "console-" + revision and not a["expired"]]
    raw = fetch("/actions/artifacts/%d/zip" % artifact["id"], True)
    require("sha256:" + hashlib.sha256(raw).hexdigest() == artifact["digest"], "Artifact mismatch")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        data = archive.read("console.tar.gz")
        require(hashlib.sha256(data).hexdigest() == archive.read("SHA256SUMS").decode().split()[0],
                "Package mismatch")
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        stage = Path(tmp) / "app"
        stage.mkdir(mode=0o755)
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as bundle:
            for entry in bundle:
                require(entry.isfile() or entry.isdir(), "Unexpected archive member")
                bundle.extract(entry, stage, filter="data")
        require((stage / "REVISION").read_text().strip() == revision, "Revision mismatch")
        stage.rename(target)
    print("Verified build", run["id"], revision)
