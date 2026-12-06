#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Tests for the Linux helper, run against its built-in simulated keyboard.
Standard library only: python3 tests/test_helper.py"""
import http.client, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
proc = subprocess.Popen([sys.executable, os.path.join(HERE, "..", "roadsobriety.py"), "--fake", "--no-browser"],
                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
fails = []
try:
    url = None
    for _ in range(40):
        m = re.search(r"http://127\.0\.0\.1:(\d+)/\?t=(\S+)", proc.stdout.readline())
        if m:
            port, token = int(m.group(1)), m.group(2)
            break
    else:
        sys.exit("helper did not start")

    def req(method, path, body=None, host=None):
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        c.putrequest(method, path, skip_host=True)
        c.putheader("Host", host or "127.0.0.1:%d" % port)
        if body is not None:
            c.putheader("Content-Length", str(len(body)))
        c.endheaders(body)
        r = c.getresponse()
        data = r.read()
        c.close()
        req.headers = {k.lower(): v for k, v in r.getheaders()}
        return r.status, data

    def check(name, ok):
        print(("ok   " if ok else "FAIL ") + name)
        if not ok:
            fails.append(name)

    t = "?t=" + token
    s, d = req("GET", "/" + t)
    check("serves the page", s == 200 and b"RoadSobriety" in d)
    h = req.headers
    check("page cannot be framed by another site", "frame-ancestors 'none'" in h.get("content-security-policy", ""))
    check("replies are not cached or sniffed", h.get("cache-control") == "no-store" and h.get("x-content-type-options") == "nosniff")
    check("page carries its own strict content policy", b"default-src 'none'" in d and b"script-src 'sha256-" in d and b"unsafe-inline" not in d)
    check("refuses a wrong token", req("GET", "/?t=wrong")[0] == 403)
    check("refuses a missing token", req("GET", "/")[0] == 403)
    check("refuses another host name (DNS rebinding)", req("GET", "/" + t, host="evil.example:%d" % port)[0] == 403)
    check("refuses a look-alike host name", req("GET", "/" + t, host="127.0.0.1:%d.evil.example" % port)[0] == 403)
    check("refuses localhost spelled differently", req("GET", "/" + t, host="localhost:%d" % port)[0] == 403)
    check("never forwards a firmware-update command", req("POST", "/x" + t, b"\xf9\x00\x00")[0] == 400)
    check("refuses a read with a wrong token", req("GET", "/r?t=wrong")[0] == 403)
    check("refuses a write with a wrong token", req("POST", "/x?t=wrong", b"\xa0\x02")[0] == 403)
    s, d = req("POST", "/x" + t + "&ms=500", b"\xa0\x02")
    check("identify exchange returns the reply", s == 200 and len(d) == 63 and d[:2] == b"\xa0\x02")
    check("bad timeout value is tolerated", req("POST", "/x" + t + "&ms=abc", b"\xa0\x02")[0] == 200)
    check("huge timeout value is capped", req("POST", "/x" + t + "&ms=999999999", b"\xb5")[0] == 200)
    check("oversized body is cut to one report", req("POST", "/x" + t, b"\xb5" + b"\x00" * 5000)[0] == 200)
    check("empty body is rejected", req("POST", "/x" + t, b"")[0] == 400)
    check("write without waiting works", req("POST", "/w" + t, b"\xb5")[0] == 200)
    s, d = req("GET", "/r" + t + "&ms=200")
    check("read returns the pending reply", s == 200 and d[:1] == b"\xb5")
    check("read with nothing pending returns no content", req("GET", "/r" + t + "&ms=10")[0] == 204)
    check("unknown path is not found", req("GET", "/nope" + t)[0] == 404)
    check("still alive after all of that", req("GET", "/" + t)[0] == 200)
finally:
    proc.kill()

# Parts of the helper checked directly.
import importlib.util, socket, stat
spec = importlib.util.spec_from_file_location("roadsobriety", os.path.join(HERE, "..", "roadsobriety.py"))
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)

page = helper.launcher("http://127.0.0.1:1/?t=SECRET-TOKEN")
try:
    check("browser is started with a file path, not the secret", "SECRET-TOKEN" not in page)
    check("that file is readable only by its owner", stat.S_IMODE(os.stat(page).st_mode) == 0o600)
    check("that file forwards to the helper", "SECRET-TOKEN" in open(page).read())
finally:
    os.remove(page)

server = socket.socket()
server.bind(("127.0.0.1", 0))
server.listen(1)
client = socket.create_connection(server.getsockname())
try:
    sport, cport = server.getsockname()[1], client.getsockname()[1]
    check("finds the user behind a local connection", helper.peer_uid(cport, sport) == os.getuid())
    check("reports a connection it cannot find as unknown", helper.peer_uid(1, 2) is None)
finally:
    client.close()
    server.close()
print("%d FAILED" % len(fails) if fails else "all tests passed")
sys.exit(1 if fails else 0)
