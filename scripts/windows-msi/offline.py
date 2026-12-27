"""Stage pinned Windows archives and give the offline assistant its own MSI identity."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET


arch, stage = sys.argv[1], Path(sys.argv[2])
bootstrap = Path("internal/bootstrap")
assets = json.loads((bootstrap / "assets.json").read_text())["win32-" + arch]
# Keep Node's version and SHA in the same source as the short PowerShell command.
script = (bootstrap / "windows.ps1").read_text()
version = re.search(r'node-(v[\d.]+)-\$target', script)[1]
digest = re.search(r"\$target = 'win-" + arch + r"'; \$digest = '([0-9a-f]{64})'", script)[1]
assets["node"] = (f"https://nodejs.org/dist/{version}/node-{version}-win-{arch}.zip", digest)

namespace = "http://schemas.microsoft.com/wix/2006/wi"
ET.register_namespace("", namespace)
wxs = stage / "setup.wxs"
root = ET.fromstring(wxs.read_text().replace("T3 Manager Setup", "T3 Manager Offline"))
root.find("{*}Product").set("UpgradeCode", "64DFAF9D-3AB6-4AD4-83C0-B225AB86A035")
component = root.find(".//{*}Component[@Id='SetupFiles']")
component.set("Guid", "C5052436-FB86-439F-9499-80F5B1AEC9C6")
component.find("{*}RegistryValue").set("Key", r"Software\T3Manager\Offline")
for name, (url, expected) in assets.items():
    filename = Path(url).name
    target = stage / ("node.zip" if name == "node" else filename)
    if os.getenv("MSI_CACHE"):
        shutil.copyfile(Path(os.environ["MSI_CACHE"]) / filename, target)
    else:
        subprocess.run(["curl", "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
                        "--retry", "3", "--max-time", "480", "-o", target, url], check=True)
    checksum = hashlib.sha256()
    with target.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(chunk)
    if checksum.hexdigest() != expected:
        raise SystemExit(f"Checksum mismatch: {filename}")
    ET.SubElement(component, f"{{{namespace}}}File", Id="Archive_" + name, Source=target.name)
    print(f"Bundling {filename}", flush=True)
ET.ElementTree(root).write(wxs, encoding="utf-8", xml_declaration=True)
