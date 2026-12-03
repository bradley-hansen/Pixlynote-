#!/usr/bin/env python3
"""Build a Worker deploy payload from the LIVE script (never from an older repo base).

Usage: python3 tools/twofa/build_from_live.py <live worker.js> <out.js>

Why: on Dec 1 a payload built from a stale module silently dropped the Nov 30 session fix and broke every 2FA call.
This swaps ONLY the Two-factor module block (from its header comment up to `export default {`) for
tools/twofa/twofa_module.js and makes sure every 2FA/Google route is wired. It refuses if the live script lacks the
session-fix code (tfaVerifyIdToken) or the module block. It prints the lines removed from live so a human can check them.
Nothing is deployed by this script.
"""
import difflib, hashlib, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
MARK = "// ---------- Two-factor sign-in (authenticator app"
ROUTES = [
    '/2fa/status', '/2fa/setup', '/2fa/enable', '/2fa/verify', '/2fa/disable', '/2fa/sms/send', '/2fa/sms/enable',
    '/passkey/register/options', '/passkey/register/verify', '/passkey/remove', '/passkey/login/options', '/passkey/login/verify',
    '/google/login', '/google/remove',
]
HANDLERS = {
    '/2fa/status': 'handleTfaStatus', '/2fa/setup': 'handleTfaSetup', '/2fa/enable': 'handleTfaEnable', '/2fa/verify': 'handleTfaVerify',
    '/2fa/disable': 'handleTfaDisable', '/2fa/sms/send': 'handleTfaSmsSend', '/2fa/sms/enable': 'handleTfaSmsEnable', '/passkey/register/options': 'handlePasskeyRegisterOptions',
    '/passkey/register/verify': 'handlePasskeyRegisterVerify', '/passkey/remove': 'handlePasskeyRemove',
    '/passkey/login/options': 'handlePasskeyLoginOptions', '/passkey/login/verify': 'handlePasskeyLoginVerify',
    '/google/login': 'handleGoogleLogin', '/google/remove': 'handleGoogleRemove',
}

def set_verify_friendly_name(src):
    """The default Verify SMS template says 'Your (SAMPLE TEST) verification code is: ...' unless we pass a friendly name.
    One shared helper (twilioVerifyStart) creates every SMS verification (sign-up /sms/send and 2FA /2fa/sms/send)."""
    old = '    body: new URLSearchParams({ To: phone, Channel: "sms" }),'
    new = '    body: new URLSearchParams({ To: phone, Channel: "sms", CustomFriendlyName: "Pixlynote" }),'
    n = src.count(old)
    if n != 1:
        raise SystemExit("twilioVerifyStart body found %d times (want 1)" % n)
    return src.replace(old, new)

def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    live = open(sys.argv[1], encoding="utf-8").read()
    module = open(os.path.join(HERE, "twofa_module.js"), encoding="utf-8").read()
    s = live.find(MARK)
    e = live.find("\nexport default {\n", s)
    if s < 0 or e < 0:
        raise SystemExit("live script has no Two-factor module block; use patch_worker.py on a base that never had it")
    if "async function tfaVerifyIdToken" not in live[s:e]:
        raise SystemExit("live Two-factor block lacks the Nov 30 session fix (async function tfaVerifyIdToken): wrong base")
    if "async function tfaVerifyIdToken" not in module:
        raise SystemExit("repo module lacks the session fix: refusing to build")
    out = live[:s] + module.rstrip("\n") + "\n" + live[e:]
    anchor = '      if (path === "/passkey/login/verify") return handlePasskeyLoginVerify(req, env, cors, body);\n'
    if out.count(anchor) != 1:
        raise SystemExit("route anchor not found exactly once")
    add = ""
    for r in ROUTES:
        if ('path === "%s"' % r) not in out:
            add += '      if (path === "%s") return %s(req, env, cors, body);\n' % (r, HANDLERS[r])
    out = out.replace(anchor, anchor + add)
    for r in ROUTES:
        if ('path === "%s"' % r) not in out:
            raise SystemExit("route missing after build: " + r)
    out = set_verify_friendly_name(out)
    open(sys.argv[2], "w", encoding="utf-8").write(out)
    removed = [l for l in difflib.unified_diff(live.splitlines(), out.splitlines(), lineterm="", n=0) if l[:1] == "-" and not l.startswith("---")]
    added = [l for l in difflib.unified_diff(live.splitlines(), out.splitlines(), lineterm="", n=0) if l[:1] == "+" and not l.startswith("+++")]
    print("wrote %s sha256=%s" % (sys.argv[2], hashlib.sha256(out.encode()).hexdigest()))
    print("lines removed from live: %d, added: %d" % (len(removed), len(added)))
    for l in removed:
        print("  " + l[:160])

if __name__ == "__main__":
    main()
