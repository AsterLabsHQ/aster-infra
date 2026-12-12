"""Black-box tests against the deployed systemd unit on a fresh Linux VM."""
import datetime
import hashlib
import http.client
import json
import secrets
import ssl
import struct
import subprocess
import sys
import time
import zlib
from pathlib import Path

certs = Path(sys.argv[1])
cg = Path("/sys/fs/cgroup/system.slice/aster-media.service")
spool = "/var/lib/aster-media/attempts/"


def tls(client):
    ctx = ssl.create_default_context(cafile=certs / "coordinator-ca.crt")
    if client:
        ctx.load_cert_chain(certs / (client + ".crt"), certs / (client + ".key"))
    return ctx


coordinator = tls("coordinator")


def call(method, url, body=None, headers=None, ctx=coordinator):
    conn = http.client.HTTPSConnection("127.0.0.1", 9443, context=ctx, timeout=8)
    try:
        conn.request(method, url, body, headers or {})
        res = conn.getresponse()
        return res.status, res.read()
    finally:
        conn.close()


def poll(fn, timeout=30):
    until = time.monotonic() + timeout
    while True:
        if result := fn():
            return result
        assert time.monotonic() < until, fn
        time.sleep(0.15)


def up():
    try:
        return call("GET", "/")[0] == 404
    except OSError:
        return False


def headers(data, seconds=45):
    until = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=seconds)
    return {"X-Input-SHA256": hashlib.sha256(data).hexdigest(), "X-Lease-Until": until.isoformat()}


class Attempt:
    def __init__(self, recipe, data, seconds=45):
        self.id = secrets.token_hex(16)
        self.url = "/v1/attempts/" + self.id + "/" + recipe
        self.group = cg / ("aster-media-" + self.id)
        self.data = data
        code, payload = call("PUT", self.url, data, headers(data, seconds))
        assert code == 202, (code, payload)
        print("Started", recipe, self.id, flush=True)

    def wait(self, state):
        def done():
            code, body = call("GET", self.url)
            current = json.loads(body)["state"]
            assert code == 200 and current in ("running", state), (state, code, body)
            return current == state
        poll(done)

    def result(self):
        return call("GET", self.url + "?file=preview")

    def populated(self):
        events = self.group / "cgroup.events"
        return events.exists() and "populated 1" in events.read_text()

    def gone(self):
        def clean():
            return not self.group.exists() and subprocess.run(
                ["sudo", "test", "!", "-e", spool + self.id]).returncode == 0
        poll(clean)

    def cancel(self):
        assert call("DELETE", self.url)[0] == 200
        self.gone()
        assert self.result()[0] == 404

    def failed(self):
        self.wait("failed")
        self.gone()
        assert self.result()[0] == 404


def png(width, height, pixels):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    return (bytes.fromhex("89504e470d0a1a0a") + chunk(b"IHDR", ihdr) +
            chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b""))


poll(up)
for client in (None, "sibling"):
    try:
        call("GET", "/", ctx=tls(client))
    except (ssl.SSLError, ConnectionError):
        pass
    else:
        raise AssertionError("unauthorized client connected")

for data in (b"first private input", b"second private input"):
    a = Attempt("isolation", data)
    assert call("PUT", a.url, b"", headers(data))[0] == 200
    assert call("PUT", a.url, b"", headers(b"conflict"))[0] == 409
    a.wait("ready")
    assert a.result() == (200, data)
    assert call("GET", a.url + "?file=../source")[0] == 400
    a.cancel()
    assert call("PUT", a.url, b"", headers(data))[0] == 409
print("PASS mTLS, network isolation, per-attempt mounts and idempotency", flush=True)

a = Attempt("hold", b"lease lost")
poll(a.populated)
assert (a.group / "cpu.max").read_text().split()[0] != "max"
assert int((a.group / "memory.max").read_text()) == 2 << 30
assert (a.group / "memory.swap.max").read_text().strip() == "0"
assert a.result()[0] == 404
a.cancel()
a = Attempt("hold", b"no renewed lease", seconds=4)
a.wait("canceled")
a.gone()
assert a.result()[0] == 404
a = Attempt("isolation", b"expired result", seconds=6)
a.wait("ready")
a.gone()
assert a.result()[0] == 404
print("PASS lost lease, no result delivery, cancellation and resource reclamation", flush=True)

a = Attempt("hold", b"crash")
poll(a.populated)
subprocess.run(["sudo", "systemctl", "restart", "aster-media.service"], check=True)
poll(up)
a.gone()
assert a.result()[0] == 404
print("PASS orphan recovery after service restart", flush=True)

Attempt("unsafe", b"link").failed()
Attempt("overspend", b"quota").failed()
a = Attempt("image", png(8, 8, bytes(9 * 8)))
a.wait("ready")
assert a.result() == (200, bytes(64))
a.cancel()
Attempt("image", png(4096, 4096, bytes(4097 * 4096))).failed()
Attempt("image", png(100000, 100000, b"")).failed()
Attempt("malformed", bytes.fromhex("000000186674797069736f6d")).failed()
print("PASS real decoder, output exhaustion, decompression expansion, oversized dimensions, malformed container")
