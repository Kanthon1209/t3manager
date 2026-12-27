"""Verify the public origin against a specific, already verified release."""
import http.client
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit


def verify(origin, release, version):
    url = urlsplit(origin)
    if url.scheme != "https" or not url.hostname or url.path or url.username or url.query or url.fragment:
        raise ValueError("Expected an HTTPS origin without a path")

    def get(path, expected=200):
        conn = http.client.HTTPSConnection(url.hostname, url.port, timeout=10)
        try:
            conn.request("GET", path)
            response = conn.getresponse()
            if response.status != expected:
                raise ValueError(f"Unexpected HTTP {response.status} for {path}")
            return response.read()
        finally:
            conn.close()

    revision = (release / "REVISION").read_text().strip()
    health = json.loads(get("/api/health"))
    if (health.get("status"), health.get("version"), health.get("revision")) != ("ok", version, revision):
        raise ValueError("Incorrect deployed version or revision")
    get("/api/session", 401)
    if (release / "compose.yaml").is_file() and any(marker in (release / "compose.yaml").read_text() for marker in ("/run/enrollment", "WORKSPACE_ZONE")):
        get("/api/enrollment", 401)
        for suffix in ("sh", "ps1"):
            installer = get("/install." + suffix)
            if origin.encode() not in installer or b"/*SETUP*/" in installer or b"/api/enrollment/redeem" not in installer:
                raise ValueError("Unexpected installer")
        print("Verified installers and enrollment protection")
    page = get("/")
    if page != (release / "web/index.html").read_bytes():
        raise ValueError("Unexpected console page")
    assets = set(re.findall(r'(?:src|href)="(/_next/static/[^"]+|/icon.svg)"', page.decode()))
    if not any(asset.endswith(".js") for asset in assets):
        raise ValueError("Console scripts missing")
    for asset in assets:
        get(asset)
    favicon = release / "web/favicon.svg"
    if favicon.is_file():
        if b'href="/favicon.svg"' not in page or get("/favicon.svg") != favicon.read_bytes():
            raise ValueError("Unexpected console favicon")
        print("Verified console favicon")
    if probes := os.environ.get("SITE_CHECKS"):
        for line in Path(probes).read_text().splitlines():
            if not line.strip() or line.startswith("#"):
                continue
            status, address = line.split()
            site = urlsplit(address)
            if site.scheme != "https" or not site.hostname or site.username or site.query or site.fragment:
                raise ValueError("Expected an HTTPS site check without credentials or query")
            conn = http.client.HTTPSConnection(site.hostname, site.port, timeout=10)
            try:
                conn.request("GET", site.path or "/")
                if conn.getresponse().status != int(status):
                    raise ValueError("Unexpected shared site status")
            finally:
                conn.close()
        print("Verified shared sites")
    print("Verified HTTPS, console assets and session protection", version, revision)


if __name__ == "__main__":
    verify(sys.argv[1], Path(sys.argv[2]), sys.argv[3])
