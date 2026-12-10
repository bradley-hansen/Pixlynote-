#!/usr/bin/env python3
"""Build a Worker preview payload: the LIVE script plus the push sender (POST /push/notify). Nothing else changes.

Usage: python3 tools/push/build_from_live.py <live worker.js> <out.js>

Adds tools/push/push_module.js just before `export default {` and wires one route after the /google/login route.
Refuses when the live script lacks what the module reuses (tfaCaller, tfaUsernameOf, fsGetDocAdmin, googleAccessToken,
the Guard rate limiter) or already has /push/notify. Prints the full diff stats; nothing is deployed by this script.
"""
import difflib, hashlib, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
NEEDS = ["async function tfaCaller(", "async function tfaUsernameOf(", "async function fsGetDocAdmin(", "async function googleAccessToken(",
         "function tfaAdminReady(", "export class Guard extends DurableObject", "const fsBase = ", "function fsVal(", "const json = "]
ANCHOR = '      if (path === "/google/login") return handleGoogleLogin(req, env, cors, body);\n'
ROUTE = '      if (path === "/push/notify") return handlePushNotify(req, env, cors, body);\n'

def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    live = open(sys.argv[1], encoding="utf-8").read()
    module = open(os.path.join(HERE, "push_module.js"), encoding="utf-8").read()
    for n in NEEDS:
        if n not in live:
            raise SystemExit("live script lacks %r: wrong base, refusing to build" % n)
    if "/push/notify" in live or "handlePushNotify" in live:
        raise SystemExit("live script already has the push sender: refusing to add it twice")
    if live.count(ANCHOR) != 1 or live.count("\nexport default {\n") != 1:
        raise SystemExit("route/export anchor not found exactly once")
    out = live.replace("\nexport default {\n", "\n" + module.rstrip("\n") + "\n\nexport default {\n", 1).replace(ANCHOR, ANCHOR + ROUTE, 1)
    open(sys.argv[2], "w", encoding="utf-8").write(out)
    diff = list(difflib.unified_diff(live.splitlines(), out.splitlines(), lineterm="", n=0))
    removed = [l for l in diff if l[:1] == "-" and not l.startswith("---")]
    added = [l for l in diff if l[:1] == "+" and not l.startswith("+++")]
    print("base sha256=%s" % hashlib.sha256(live.encode()).hexdigest())
    print("wrote %s sha256=%s" % (sys.argv[2], hashlib.sha256(out.encode()).hexdigest()))
    print("lines removed from live: %d, added: %d" % (len(removed), len(added)))
    for l in removed:
        print("  REMOVED " + l[:160])
    if removed:
        raise SystemExit("the build removed live lines: this must be purely additive")

if __name__ == "__main__":
    main()
