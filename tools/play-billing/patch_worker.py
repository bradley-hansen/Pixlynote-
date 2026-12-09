#!/usr/bin/env python3
"""Add POST /play/verify-subscription (Google Play Billing) to a copy of the live Worker.

Usage: patch_worker.py <live-worker.js> <out.js>
One-shot text patch (refuses to run twice). Does not deploy anything.
"""
import os, sys

src, out = sys.argv[1], sys.argv[2]
s = open(src, encoding="utf-8").read()
if "handlePlayVerify" in s:
    sys.exit("already patched")
block = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "worker-play-billing.js"), encoding="utf-8").read()

anchor = "\nexport default {"
assert s.count(anchor) == 1, "export default anchor"
s = s.replace(anchor, "\n" + block + anchor)

route = '      if (path === "/sync-subscription") return handleSyncSubscription(req, env, cors, body);\n'
assert s.count(route) == 1, "route anchor"
s = s.replace(route, route + '      if (path === "/play/verify-subscription") return handlePlayVerify(req, env, cors, body);\n'
                     + '      if (path === "/play/recheck") return handlePlayRecheck(req, env, cors, body);\n')

health = "sync_subscription: !!(env.FIREBASE_SA_JSON || env.AUTH_EMULATOR_BASE), "
assert s.count(health) == 1, "health anchor"
s = s.replace(health, health + "play_billing: !!env.PLAY_SA_JSON, ")

open(out, "w", encoding="utf-8").write(s)
print("patched", out)
