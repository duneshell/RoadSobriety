#!/usr/bin/env python3
# RoadSobriety - settings tool for magnetic-switch keyboards
# Copyright (C) 2026 RoadSobriety contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# This program is free software: you can redistribute it and/or modify it under
# the terms of the GNU General Public License as published by the Free Software
# Foundation, either version 3 of the License, or (at your option) any later
# version. It comes with ABSOLUTELY NO WARRANTY. See the LICENSE file.
"""RoadSobriety Linux helper. Lets roadsobriety.html talk to a supported keyboard
without a udev rule: run it with sudo, it opens the page in your browser.
Python standard library only. Access ends when you close this program."""
import atexit, glob, hmac, os, pwd, secrets, select, subprocess, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

IDS = ("352D:", "05AC:0000024F", "1A81:00002094")
HERE = os.path.dirname(os.path.abspath(__file__))


class Fake:
    """Simulated keyboard for trying the page without one (--fake)."""

    def __init__(self, ident):
        self.q = []
        self.ident = ident

    def write(self, b):
        r = bytearray(63)
        r[0] = b[0]
        if b[0] == 0xA0 and b[2] == 0:
            r[:9] = bytes([0xA0, 2, 0, 0] + self.ident)
        if b[0] == 0xB6 and b[1] == 3:
            self.q += [bytes([0xB7, 0, 0, c]).ljust(63, b"\0") for c in range(3)] if b[2] else []
            return
        if b[0] == 0xFD and b[1] == 3:  # key travel on newer models: five chunks, the last one short
            self.q += [bytes([0xFD, 6, c]).ljust(63, b"\0") for c in range(5)] if b[2] else []
            return
        if b[0] == 0xFD and b[1] == 7:
            sub = {1: 8, 3: 10, 4: 11}.get(b[2], 8)
            self.q += [bytes([0xFD, sub, c] + [100, 0] * 30) for c in range(5)]
            return
        if b[0] == 0xFC and b[1] in (5, 7):
            r[1] = b[1] + 1
        self.q.append(bytes(r))

    def read(self, ms):
        return self.q.pop(0) if self.q else None


class Hidraw:
    def __init__(self, path):
        self.fd = os.open(path, os.O_RDWR)

    def write(self, b):
        os.write(self.fd, b"\x04" + bytes(b).ljust(63, b"\0")[:63])

    def read(self, ms):
        end = time.time() + ms / 1000
        while select.select([self.fd], [], [], max(0, end - time.time()))[0]:
            try:
                r = os.read(self.fd, 64)
            except OSError:
                return None
            if r and r[0] == 4:
                return r[1:].ljust(63, b"\0")
        return None


def find():
    for u in sorted(glob.glob("/sys/class/hidraw/*/device/uevent")):
        try:
            text = open(u).read().upper()
            desc = open(os.path.dirname(u) + "/report_descriptor", "rb").read()
        except OSError:
            continue
        if any(":0000" + i in text for i in IDS) and b"\x06\x00\xff" in desc:
            return "/dev/" + u.split("/")[4]
    return None


class Tee:
    """Wraps a keyboard and writes every request and reply to a log file, so a
    run against real hardware records exactly what the keyboard answers."""

    def __init__(self, dev, path):
        self.dev = dev
        # Never follow a link someone else may have planted, and keep the file private.
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        if os.geteuid() == 0 and os.environ.get("SUDO_UID", "").isdigit():
            os.fchown(fd, int(os.environ["SUDO_UID"]), int(os.environ.get("SUDO_GID", "-1")))
        self.f = os.fdopen(fd, "a")
        self.f.write("# RoadSobriety capture %s\n" % time.strftime("%Y-%m-%d %H:%M:%S"))
        self.f.flush()

    def _log(self, tag, b):
        self.f.write("%s %8.3f %s\n" % (tag, time.monotonic() % 10000,
                                         bytes(b).hex()))
        self.f.flush()

    def write(self, b):
        self._log(">", b)
        return self.dev.write(b)

    def read(self, ms):
        r = self.dev.read(ms)
        if r is not None:
            self._log("<", r)
        return r


def num(text, default, lo, hi):
    """Parse a number from a request without ever raising."""
    try:
        return max(lo, min(hi, int(text)))
    except (TypeError, ValueError):
        return default


def desktop_user():
    """The ordinary account behind this run: the one that used sudo, or, in a
    root shell opened with su, the one that owns the terminal window."""
    uid, gid = os.environ.get("SUDO_UID", ""), os.environ.get("SUDO_GID", "")
    if uid.isdigit() and gid.isdigit() and int(uid):
        return int(uid), int(gid)
    for fd in (0, 1, 2):
        try:
            uid = os.stat(os.ttyname(fd)).st_uid
            if uid:
                return uid, pwd.getpwuid(uid).pw_gid
        except (OSError, KeyError):
            pass
    return None


def drop_privileges():
    """Started as root: the keyboard is already open, so give up root for good
    before talking to any browser. Returns the user ids allowed to connect."""
    who = desktop_user()
    if os.geteuid() != 0 or not who:
        return {os.geteuid(), 0} | ({who[0]} if who else set())
    uid, gid = who
    try:
        user = pwd.getpwuid(uid)
        os.initgroups(user.pw_name, gid)
        os.environ.update(HOME=user.pw_dir, USER=user.pw_name, LOGNAME=user.pw_name)
    except KeyError:
        os.setgroups([])
    os.setgid(gid)
    os.setuid(uid)
    runtime = "/run/user/%d" % uid
    if os.path.isdir(runtime):  # not every system has one (e.g. without systemd or elogind)
        os.environ["XDG_RUNTIME_DIR"] = runtime
        os.environ["DBUS_SESSION_BUS_ADDRESS"] = "unix:path=%s/bus" % runtime
    else:
        os.environ.pop("XDG_RUNTIME_DIR", None)
        os.environ.pop("DBUS_SESSION_BUS_ADDRESS", None)
    return {uid, 0}


def peer_uid(client_port, server_port):
    """Which local user owns the other end of this connection (Linux only).
    None when the connection is not listed, -1 when the list cannot be read."""
    try:
        with open("/proc/net/tcp") as f:
            for line in f.readlines()[1:]:
                p = line.split()
                if p[1] == "0100007F:%04X" % client_port and p[2] == "0100007F:%04X" % server_port:
                    return int(p[7])
    except (OSError, ValueError, IndexError):
        return -1
    return None


def launcher(url):
    """Write a private page that forwards the browser to `url`. The browser is started with this
    file's path instead of the address, so the secret token never shows up in a command line that
    other users on the computer can list. Only the owner can read the file (mode 0600)."""
    fd, path = tempfile.mkstemp(prefix="roadsobriety-", suffix=".html")
    with os.fdopen(fd, "w") as f:
        f.write('<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=%s">'
                '<title>RoadSobriety</title><a href="%s">Open RoadSobriety</a>\n' % (url, url))
    return path


def serve(dev):
    token = secrets.token_urlsafe(24)
    lock = threading.Lock()
    asking = threading.Lock()
    state = {}

    def allowed(uid):
        """A browser running under an unexpected account: ask at the terminal, once."""
        with asking:
            if uid in state["uids"] or uid in state.setdefault("denied", set()):
                return uid in state["uids"]
            try:
                name = pwd.getpwuid(uid).pw_name
            except KeyError:
                name = "unknown"
            answer = ""
            if sys.stdin and sys.stdin.isatty():
                print("\nA browser running as user '%s' (id %d) wants to use the keyboard.\n"
                      "If that is your browser, type y and press Enter. Otherwise just press Enter: " % (name, uid),
                      end="", flush=True)
                answer = sys.stdin.readline().strip().lower()
            ok = answer in ("y", "yes")
            state["uids" if ok else "denied"].add(uid)
            print("Allowed. Reload the page in your browser.\n" if ok else
                  "Refused connections from user '%s' (id %d).\n" % (name, uid), flush=True)
            return ok
    try:
        page = open(os.path.join(HERE, "roadsobriety.html"), "rb").read()
    except OSError:
        sys.exit("roadsobriety.html is missing. Keep it in the same folder as this program.")

    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"  # keep the connection open between packets
        disable_nagle_algorithm = True  # send each small reply at once
        timeout = 60  # an idle or stalled connection is closed
        trusted = None
        unknown = False

        def log_message(self, *a):
            pass

        def reply(self, code, body=b"", kind="application/octet-stream"):
            self.send_response(code)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Cross-Origin-Resource-Policy", "same-origin")
            self.send_header("Content-Security-Policy", "frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(body)

        def check(self):
            """Only this computer's own user, using the exact address and the secret token."""
            if self.trusted is None:
                uid = peer_uid(self.client_address[1], state["port"])
                # a connection whose owner cannot be found is refused, not trusted
                self.trusted = uid is not None and uid >= 0 and allowed(uid)
                self.unknown = uid is None or uid < 0
            u = urlparse(self.path)
            q = parse_qs(u.query)
            why = None
            if not self.trusted and self.unknown:
                why = ("The helper program could not check which user account this browser runs under, "
                       "so it refused the connection. Reload the page; if this keeps happening, report it.")
            elif not self.trusted:
                why = ("The helper program did not expect a browser from this user account. If a question "
                       "appeared in the helper's window, answer it there, then reload this page.")
            elif self.headers.get("Host", "") != "127.0.0.1:%d" % state["port"]:
                why = "Use the exact address the helper program printed (it starts with http://127.0.0.1)."
            elif not hmac.compare_digest(q.get("t", [""])[0].encode(), token.encode()):
                why = ("This address is from an earlier run and no longer works. Open the address "
                       "printed in the window where the helper program is running.")
            if why:
                if u.path in ("/", "/index.html") and not state.get("told"):
                    state["told"] = True
                    print("A browser tab used an old or incomplete address. Open this one instead:\n\n  "
                          + state["url"] + "\n", flush=True)
                body = ("<!DOCTYPE html><meta charset=utf-8><title>RoadSobriety</title>"
                        "<p style='font:18px sans-serif;max-width:40em;margin:3em auto'>%s</p>" % why)
                self.reply(403, body.encode(), "text/html; charset=utf-8")
            return None if why else u.path, q

        def do_GET(self):
            path, q = self.check()
            if path == "/":
                self.reply(200, page, "text/html; charset=utf-8")
            elif path == "/r":
                with lock:
                    r = dev.read(num(q.get("ms", [""])[0], 500, 0, 3000))
                self.reply(200, r) if r else self.reply(204)
            elif path:
                self.reply(404, b"<!DOCTYPE html><title>RoadSobriety</title><p>Nothing here.</p>",
                           "text/html; charset=utf-8")

        def do_POST(self):
            path, q = self.check()
            data = self.rfile.read(num(self.headers.get("Content-Length"), 0, 0, 4096))[:63]
            if path in ("/w", "/x"):
                if not data or data[0] == 0xF9:  # 0xF9 is firmware update: never forwarded
                    return self.reply(400)
                data = data.ljust(63, b"\0")  # always one full report
                try:
                    with lock:
                        dev.write(data)
                        r, end = None, time.time() + num(q.get("ms", [""])[0], 2000, 0, 3000) / 1000
                        # /x also waits for the reply that carries the same command byte
                        while path == "/x" and time.time() < end:
                            r = dev.read(max(1, int((end - time.time()) * 1000)))
                            if r is None or r[0] == data[0]:
                                break
                            r = None
                except OSError:
                    print("The keyboard stopped answering. If you unplugged it, close this program "
                          "and start it again.", flush=True)
                    return self.reply(503)
                self.reply(200, r or b"") if r or path == "/w" else self.reply(204)
            elif path:
                self.reply(404)

    # A fixed port keeps the page's saved settings between runs (the browser stores
    # them per address); fall back to any free port if it is taken.
    try:
        srv = ThreadingHTTPServer(("127.0.0.1", 47365), H)
    except OSError:
        srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    srv.daemon_threads = True
    srv.handle_error = lambda *a: None  # a browser closing a connection is not an error
    state["port"] = srv.server_address[1]
    state["uids"] = drop_privileges()
    url = state["url"] = "http://127.0.0.1:%d/?t=%s" % (state["port"], token)
    print("\nRoadSobriety is running. If your browser did not open, open this address:\n\n  " + url +
          "\n\nKeep this window open while you change settings. Press Ctrl+C here when you are done.\n", flush=True)
    if "--no-browser" not in sys.argv:
        try:
            page_file = launcher(url)
            atexit.register(lambda: os.path.exists(page_file) and os.remove(page_file))
            os.environ.setdefault("DISPLAY", ":0")
            subprocess.Popen(["xdg-open", page_file],
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError:
            pass
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nClosed. The keyboard keeps the settings you sent.")


def main():
    log = None
    for a in sys.argv:
        if a.startswith("--log"):
            log = a.split("=", 1)[1] if "=" in a else "roadsobriety-capture.txt"

    def wrap(d):
        if not log:
            return d
        print("Logging every request and reply to " + os.path.abspath(log))
        try:
            return Tee(d, log)
        except OSError as e:
            sys.exit("Could not write the log file (%s)." % e)

    for a in sys.argv:
        if a.startswith("--fake"):  # --fake, or --fake=11,6,5,20 : model bytes, then firmware number
            v = [num(x, 0, 0, 255) for x in a[7:].split(",")] if "=" in a else [11, 2, 1, 19]
            v = (v + [0, 0, 0, 0])[:4]
            return serve(wrap(Fake(v[:3] + [v[3] % 10, v[3] // 10])))
    path = find()
    if not path:
        sys.exit("No supported keyboard found. Plug it in with the USB cable and try again.")
    try:
        dev = Hidraw(path)
    except PermissionError:
        sys.exit("Permission denied. Start it like this:\n\n  sudo python3 " + os.path.abspath(__file__) + "\n")
    except OSError as e:
        sys.exit("Could not open the keyboard (%s). Unplug it, plug it back in and try again." % e)
    serve(wrap(dev))


if __name__ == "__main__":
    main()
