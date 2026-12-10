#!/usr/bin/env python3
"""Add Google Play Billing for Promote (POST /promote/play/prepare, POST /promote/play/verify) to a copy of the live
Worker that already has the Play subscription routes (1.0.8, handlePlayVerify). Also lets /promote/checkout refuse to
create a Stripe session for the Android app (body.channel == "play"), so the app can never be sent to Stripe.

Usage: patch_worker_promote.py <live-worker.js> <out.js>
One-shot text patch (refuses to run twice). Does not deploy anything.
"""
import os, sys

src, out = sys.argv[1], sys.argv[2]
s = open(src, encoding="utf-8").read()
if "handlePromotePlayVerify" in s:
    sys.exit("already patched")
if "handlePlayVerify" not in s:
    sys.exit("base Worker has no Play subscription routes (patch_worker.py first)")
block = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "worker-play-promote.js"), encoding="utf-8").read()

anchor = "\nexport default {"
assert s.count(anchor) == 1, "export default anchor"
s = s.replace(anchor, "\n" + block + anchor)

route = '      if (path === "/play/recheck") return handlePlayRecheck(req, env, cors, body);\n'
assert s.count(route) == 1, "route anchor"
s = s.replace(route, route + '      if (path === "/promote/play/prepare") return handlePromotePlayPrepare(req, env, cors, body);\n'
                     + '      if (path === "/promote/play/verify") return handlePromotePlayVerify(req, env, cors, body);\n')

# Android app: paid Promote must go through Google Play. A non-free account calling /promote/checkout from the app
# (channel "play") gets use_play instead of a Stripe session. Free-list accounts are unaffected (handled just above).
stripe = '  if (exempt) return promoteStartFree(env, cors, username, kind, id, plan, cta, delegatedBy);\n  if (!promoteStripeKeyOk(env)) return json({ ok: false, error: stripeConfigError(stripeMode(env)) }, 503, cors);\n'
assert s.count(stripe) == 1, "checkout anchor"
s = s.replace(stripe, '  if (exempt) return promoteStartFree(env, cors, username, kind, id, plan, cta, delegatedBy);\n'
                      + '  if (body.channel === "play") return json({ ok: false, error: "use_play" }, 409, cors);\n'
                      + '  if (!promoteStripeKeyOk(env)) return json({ ok: false, error: stripeConfigError(stripeMode(env)) }, 503, cors);\n')

health = "play_billing: !!env.PLAY_SA_JSON, "
assert s.count(health) == 1, "health anchor"
s = s.replace(health, health + "play_promote: !!env.PLAY_SA_JSON, ")

open(out, "w", encoding="utf-8").write(s)
print("patched", out)
