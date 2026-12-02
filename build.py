#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Assemble roadsobriety.html from the three files in src/. Standard library only.
The page gets a content security policy that only allows its own script and
style, identified by their hashes, and no outside resources at all."""
import base64, hashlib, os, re
here = os.path.dirname(os.path.abspath(__file__))
read = lambda n: open(os.path.join(here, "src", n), encoding="utf-8").read()
page = read("ui.html").replace("/*DATA*/", read("data.json")).replace("/*CORE*/", read("core.js"))
h = lambda tag: "'sha256-%s'" % base64.b64encode(hashlib.sha256(
    re.search("<%s>(.*?)</%s>" % (tag, tag), page, re.S).group(1).encode()).digest()).decode()
csp = ("default-src 'none'; script-src %s; style-src %s; connect-src 'self'; "
       "base-uri 'none'; form-action 'none'" % (h("script"), h("style")))
page = page.replace("<!--CSP-->", '<meta http-equiv="Content-Security-Policy" content="%s">' % csp)
open(os.path.join(here, "roadsobriety.html"), "w", encoding="utf-8").write(page)
print("wrote roadsobriety.html,", len(page.encode()), "bytes")
