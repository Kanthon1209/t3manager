"""Check release metadata and route coverage without using deployment credentials."""
import json
import re
from pathlib import Path

frontend = Path("apps/frontend")
version = json.loads((frontend / "package.json").read_text())["version"]
lock = json.loads((frontend / "package-lock.json").read_text())
assert version == lock["version"] == lock["packages"][""]["version"]
assert re.fullmatch(r"\d+\.\d+\.\d+", version)
assert f"## v{version} " in Path("CHANGELOG.md").read_text()
spec = Path("contracts/openapi.yaml").read_text()
assert f"  version: {version}\n" in spec
operations = set()
for line in spec.splitlines():
    if line.startswith("  /"):
        path = line.strip().removesuffix(":")
    if re.match(r"^    (get|post|put|delete|patch):$", line):
        operations.add((line.strip()[:-1].upper(), path))
routes = re.findall(r'mux.HandleFunc\("([A-Z]+) (/api/[^"]+)"', Path("internal/server/server.go").read_text())
assert set(routes) == operations, "API routes and contract differ"
for file in Path("docs").rglob("*.md"):
    for link in re.findall(r"\]\(([^):]+)\)", file.read_text()):
        assert (file.parent / link).is_file(), link
overview = Path("docs/architecture/overview.md").read_text()
for entry in ("task", "scripts", "apps/frontend", "cmd/server", "internal", "contracts", "deployments"):
    assert Path(entry).exists() and entry in overview, f"Missing module or index entry: {entry}"
print("Release metadata, modules and routes match", version)
