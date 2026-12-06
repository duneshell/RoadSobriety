#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Readability and syntax checks for the program files. Standard library and Node only:
python3 tests/lint.py"""
import os, re, subprocess, sys, tempfile

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
FILES = ["src/core.js", "src/ui.html", "roadsobriety.py", "build.py"]
MAX = 120
problems = []

for name in FILES:
    for n, line in enumerate(open(os.path.join(ROOT, name), encoding="utf-8").read().split("\n"), 1):
        where = "%s:%d" % (name, n)
        if len(line) > MAX:
            problems.append("%s: line is %d characters (at most %d)" % (where, len(line), MAX))
        if line != line.rstrip():
            problems.append(where + ": trailing whitespace")
        if "\t" in line:
            problems.append(where + ": tab character")
        if re.search(r"\b(TODO|FIXME|XXX)\b", line) and not re.search(r"\b(TODO|FIXME)\(#\d+\)", line):
            problems.append(where + ": TODO without an issue number, write TODO(#123)")

# Python files compile.
for name in ("roadsobriety.py", "build.py", "tests/test_helper.py", "tests/lint.py"):
    r = subprocess.run([sys.executable, "-m", "py_compile", os.path.join(ROOT, name)], capture_output=True, text=True)
    if r.returncode:
        problems.append(name + ": " + r.stderr.strip())

# The script inside the built page parses as JavaScript.
page = open(os.path.join(ROOT, "roadsobriety.html"), encoding="utf-8").read()
script = re.search(r"<script>(.*?)</script>", page, re.S).group(1)
with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as f:
    f.write(script)
for js in (f.name, os.path.join(ROOT, "src/core.js"), os.path.join(ROOT, "tests/run.cjs"), os.path.join(ROOT, "tests/ui.cjs")):
    r = subprocess.run(["node", "--check", js], capture_output=True, text=True)
    if r.returncode:
        problems.append(os.path.basename(js) + ": " + r.stderr.strip())
os.remove(f.name)

for p in problems:
    print("FAIL", p)
print("%d problems" % len(problems) if problems else "lint passed")
sys.exit(1 if problems else 0)
