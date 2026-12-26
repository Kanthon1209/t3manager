"""Only for the disposable Compose project in CI. Use real Caddy, frpc and frps."""
import base64
import contextlib
import concurrent.futures
import hashlib
import http.client
import http.server
import json
import os
from pathlib import Path
import secrets
import socket
import ssl
import subprocess
import sys
import threading
import time

assert os.getenv("GITHUB_ACTIONS") == "true"
assert os.environ["COMPOSE_PROJECT_NAME"].startswith("console-check-")
zone = os.environ["WORKSPACE_ZONE"]
assert zone == "pc.example.org"
console, edge, relay = sys.argv[1:]
cookie = ""
clients = []


def api(method, path, data, expected, admin=True):
    global cookie
    conn = http.client.HTTPConnection(console, 8080, timeout=5)
    headers = {"Origin": os.environ["PUBLIC_ORIGIN"], "Content-Type": "application/json"}
    if admin and cookie:
        headers["Cookie"] = cookie
    conn.request(method, "/api/" + path, json.dumps(data), headers)
    resp = conn.getresponse()
    assert resp.status in (expected if isinstance(expected, tuple) else (expected,)), (method, path, resp.status, expected)
    if resp.getheader("Set-Cookie"):
        cookie = resp.getheader("Set-Cookie").split(";")[0]
    if method == "GET" and path == "enrollment":
        assert resp.getheader("X-Workspace-Zone") == zone
    body = resp.read()
    conn.close()
    if resp.status == 404:
        # Removed routes return the standard Go text response.
        assert resp.getheader("Content-Type", "").startswith("text/plain")
        return None
    return json.loads(body) if body else None


def register(label):
    host = label + "." + zone
    nonce = secrets.token_hex(32)
    form = {"host": host, "name": label, "code": hashlib.sha256(nonce.encode()).hexdigest()[:32]}
    api("POST", "enrollment", form, 401, False)
    api("POST", "enrollment", dict(form, host="bad."+host), 400)
    api("POST", "enrollment", form, 204)
    api("POST", "enrollment", form, 409)
    api("DELETE", "enrollment", {"host": host}, 204)
    api("POST", "enrollment/redeem", {"nonce": nonce}, 202, False)
    api("POST", "enrollment", form, 204)
    profile = api("POST", "enrollment/redeem", {"nonce": nonce}, 200, False)
    api("POST", "enrollment/redeem", {"nonce": nonce}, 202, False)
    api("POST", "enrollment", dict(form, host="unused."+zone), 409)
    assert profile["host"] == profile["gateway"] == host and profile["proxy"] == label
    return profile


def invited_device(label, recycled=False):
    host = label + "." + zone
    form = {"host": host, "name": label}
    path = "enrollment/invite"
    api("POST", path, form, 401, False)
    api("POST", path, dict(form, host="bad."+host), 400)
    api("POST", path, dict(form, name=" "), 400)
    first = api("POST", path, form, 200)
    assert first["host"] == host
    items = api("GET", "enrollment", None, 200)
    row = next(t for t in items if t["host"] == host and t["pending"])
    assert row["inviteUntil"] == first["expiresAt"] and row["pending"] and not row["claimed"]
    assert first["invite"] not in json.dumps(items)
    api("POST", path, form, 409)
    api("POST", "enrollment", dict(form, code=secrets.token_hex(16)), 409)
    api("DELETE", "enrollment", {"host":host}, 204)
    new = api("POST", path, form, 200)
    api("POST", "enrollment/redeem", {"invite":first["invite"]}, 410, False)
    proof = {"invite":new["invite"]}
    api("POST", "enrollment/redeem", dict(proof, nonce=secrets.token_hex(32)), 400, False)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: api("POST","enrollment/redeem",proof,(200,410),False),range(4)))
    profiles = [value for value in results if value]
    assert len(profiles) == 1 and (profiles[0]["host"] != host) == recycled
    api("POST", "enrollment/redeem", proof, 410, False)
    api("POST", path, form, 409)
    print("Invitation isolation, cancellation and single redemption verified", flush=True)
    return profiles[0]


class Device(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == "/ws":
            key = self.headers["Sec-WebSocket-Key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
            self.send_response(101)
            self.send_header("Connection", "Upgrade")
            self.send_header("Upgrade", "websocket")
            self.send_header("Sec-WebSocket-Accept", base64.b64encode(hashlib.sha1(key.encode()).digest()).decode())
            self.end_headers()
            self.connection.recv(1)
            self.close_connection = True
            return
        body = self.server.label.encode()
        self.send_response(200)
        if self.headers.get("Sec-Fetch-Dest") == "iframe":
            body = b'<!doctype html><html><head><script src="/assets/index-test.js"></script></head></html>'
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Security-Policy", "frame-ancestors 'none'")
            self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def connect(profile, token=None, foreign=None):
    label, host = profile["proxy"], profile["host"]
    device = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Device)
    device.label = label
    threading.Thread(target=device.serve_forever, daemon=True).start()
    file = Path("client%d.toml" % len(clients))
    file.write_text(f'''serverAddr = "{edge}"
serverPort = 443
loginFailExit = false
auth.token = "{token or profile['token']}"
auth.additionalScopes = ["HeartBeats", "NewWorkConns"]
transport.protocol = "wss"
transport.tls.serverName = "{host}"
transport.tls.trustedCaFile = "{Path('root.crt').resolve()}"
webServer.addr = "127.0.0.1"
webServer.port = {19700+len(clients)}
[[proxies]]
name = "{label}"
type = "http"
localIP = "127.0.0.1"
localPort = {device.server_port}
customDomains = ["{foreign or host}"]
''')
    proc = subprocess.Popen(["./frpc", "-c", str(file)], stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    clients.append(proc)
    return proc


def tls(host):
    ctx = ssl.create_default_context(cafile="root.crt")
    return ctx.wrap_socket(socket.create_connection((edge, 443), timeout=4), server_hostname=host)


def get(host, origin=None):
    conn = http.client.HTTPSConnection(host)
    conn.sock = tls(host)
    conn.request("GET", "/", headers={"Origin": origin} if origin else {})
    resp = conn.getresponse()
    data = resp.status, resp.read()
    conn.close()
    return data


def wait_for(fn, stage):
    for _ in range(100):
        try:
            if fn():
                return
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(0.3)
    raise RuntimeError(stage)


def rejected():
    c = http.client.HTTPConnection("127.0.0.1", 19700, timeout=2)
    c.request("GET", "/api/status")
    body = json.loads(c.getresponse().read())
    c.close()
    return any(p.get("status") == "start error" for p in body.get("http") or [])


def manage(host, action, **fields):
    items = api("GET", "enrollment", None, 200)
    row = next(t for t in items if t["host"] == host and not t.get("revokedAt"))
    data = dict(host=host, id=row["id"], revision=row["revision"], action=action, **fields)
    return api("POST", "enrollment/manage", data, 200 if action == "transfer" else 204)


def check_reused(host, profile):
    workspace = profile["host"]
    assert workspace != host and workspace.startswith("ws-")
    connect(profile)
    wait_for(lambda: get(workspace) == (200, profile["proxy"].encode()), "new isolated workspace")
    for path, status in [("/", 200), ("/draft/abc", 200), ("/api/auth/session", 403), ("/ws", 403), ("/pair", 200)]:
        conn = http.client.HTTPSConnection(host)
        conn.sock = tls(host)
        conn.request("GET", path, headers={"Cookie": "old=fixture"})
        resp = conn.getresponse()
        assert resp.status == status and not resp.getheader("Location")
        body = resp.read()
        if status == 200:
            assert ("https://" + workspace).encode() in body and b"old=fixture" not in body
            assert resp.getheader("Cache-Control") == "no-store"
        else:
            assert not body
        conn.close()
    for dest, status in [("document", 302), ("iframe", 200)]:
        conn = http.client.HTTPSConnection(workspace)
        conn.sock = tls(workspace)
        conn.request("GET", "/draft/abc", headers={"Sec-Fetch-Dest": dest})
        resp = conn.getresponse()
        assert resp.status == status
        if status == 302:
            assert resp.getheader("Location") == "https://" + host + "/draft/abc#"
        else:
            assert resp.getheader("Content-Security-Policy") == "frame-ancestors https://" + host
            assert b"tm-navigation" in resp.read()
        conn.close()


def run():
    api("POST", "session", {"username":"admin", "password":Path("admin").read_text().strip()}, 204)
    a, b = register("office"), invited_device("studio")
    assert a["token"] != b["token"]
    ah, bh = a["host"], b["host"]
    items = api("GET", "enrollment", None, 200)
    assert len(items) == 2 and all("token" not in row for row in items)
    try:
        tls("unused." + zone).close()
    except ssl.SSLError:
        pass
    else:
        raise RuntimeError("unregistered hostname received a certificate")
    assert get(ah)[0] == 404
    print("Enrollment, certificate permissions and idle route verified", flush=True)
    bad = connect(a, foreign=bh)
    wait_for(rejected, "cross-domain route was not explicitly rejected")
    bad.terminate()
    bad.wait(timeout=5)
    wrong = connect(a, token=b["token"])
    time.sleep(3)
    assert get(ah)[0] == 404
    wrong.terminate()
    wrong.wait(timeout=5)
    print("Registration scope and token isolation verified", flush=True)
    connect(a)
    connect(b)
    def both():
        return get(ah) == (200, b"office") and get(bh) == (200, b"studio")
    wait_for(both, "parallel routing")
    assert get(ah,"https://"+bh)[0] == 403
    subprocess.run(["docker","restart","-t","2",relay], check=True, stdout=subprocess.DEVNULL)
    wait_for(both, "relay restart recovery")
    print("Independent workspaces and reconnection verified", flush=True)
    with tls(ah) as stream:
        stream.sendall(("GET /ws HTTP/1.1\r\nHost: "+ah+"\r\nOrigin: https://"+ah+
                        "\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: "+
                        base64.b64encode(os.urandom(16)).decode()+"\r\n\r\n").encode())
        data = b""
        while b"\r\n\r\n" not in data:
            part = stream.recv(1024)
            assert part
            data += part
        assert b" 101 " in data
        api("POST","enrollment/manage",{"host":ah,"action":"revoke"},401,False)
        api("POST","enrollment/revoke",{"host":ah},404)
        manage(ah, "revoke")
        stream.settimeout(8)
        with contextlib.suppress(ConnectionResetError):
            assert not stream.recv(1)
    assert get(ah)[0] == 403 and get(bh) == (200,b"studio")
    assert api("GET","enrollment",None,200)[0]["revokedAt"]
    print("Revoked live WebSocket, cached certificate denied, second device unaffected", flush=True)
    check_reused(ah, invited_device("office", recycled=True))
    manage(bh, "pause")
    assert get(bh)[0] == 403
    manage(bh, "resume")
    wait_for(lambda: get(bh) == (200, b"studio"), "resume")
    fresh = "renamed." + zone
    manage(bh, "edit", name="New name", address=fresh)
    assert get(bh)[0] == 403
    wait_for(lambda: get(fresh, "https://" + fresh) == (200, b"studio"), "edit")
    invitation = manage(fresh, "transfer")
    assert get(fresh) == (200, b"studio")
    replacement = api("POST", "enrollment/redeem", {"invite": invitation["invite"]}, 200, False)
    assert replacement["token"] != b["token"]
    assert get(bh)[0] == 403
    check_reused(fresh, replacement)
    print("Pause, resume, rename, transfer and safe address reuse verified", flush=True)


try:
    run()
finally:
    for client in clients:
        if client.poll() is None:
            client.terminate()
