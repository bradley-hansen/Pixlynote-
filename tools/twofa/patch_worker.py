#!/usr/bin/env python3
"""To-do #3: two-factor sign-in (authenticator app + backup codes) and passkeys for the misty-frog Worker.

Usage: python3 tools/twofa/patch_worker.py <deployed worker.js> <out.js>

Adds tools/twofa/twofa_module.js and these POST routes (Origin-checked like every other POST route):
  /2fa/status /2fa/setup /2fa/enable /2fa/verify /2fa/disable /2fa/sms/send /2fa/sms/enable
  /passkey/register/options /passkey/register/verify /passkey/remove /passkey/login/options /passkey/login/verify
  /google/login /google/remove
/promote/checkout uses the same ID token check (tfaVerifyIdToken).
/health gains two_factor and passkeys. Needs no new secret: it uses FIREBASE_SA_JSON (already bound).
Optional plain variables: PASSKEY_RP_ID (default pixlynote.com), PASSKEY_ORIGINS (default the pixlynote.com origins).
Nothing is deployed by this script.
"""
import os, sys

HERE = os.path.dirname(os.path.abspath(__file__))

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
    src = open(sys.argv[1], encoding="utf-8").read()
    module = open(os.path.join(HERE, "twofa_module.js"), encoding="utf-8").read()

    def rep(old, new, count=1):
        nonlocal src
        n = src.count(old)
        if n != count:
            raise SystemExit("anchor found %d times (want %d): %r" % (n, count, old[:90]))
        src = src.replace(old, new)

    for name in ("async function verifyFirebaseIdToken(", "async function authAdminUpdate(", "async function googleAccessToken(",
                 "async function fsAdminToken(", "async function fsGetDocAdmin(", "function firestoreValue(", "function b64url("):
        if name not in src:
            raise SystemExit("base Worker is missing " + name)
    if "handleTfaStatus" in src:
        raise SystemExit("already patched")

    rep("export default {\n", module + "\nexport default {\n")
    rep('      if (path === "/") {\n        if (env.LEGACY_EMAIL !== "on")',
        '      if (path === "/2fa/status") return handleTfaStatus(req, env, cors, body);\n'
        '      if (path === "/2fa/setup") return handleTfaSetup(req, env, cors, body);\n'
        '      if (path === "/2fa/enable") return handleTfaEnable(req, env, cors, body);\n'
        '      if (path === "/2fa/verify") return handleTfaVerify(req, env, cors, body);\n'
        '      if (path === "/2fa/disable") return handleTfaDisable(req, env, cors, body);\n'
        '      if (path === "/2fa/sms/send") return handleTfaSmsSend(req, env, cors, body);\n'
        '      if (path === "/2fa/sms/enable") return handleTfaSmsEnable(req, env, cors, body);\n'
        '      if (path === "/passkey/register/options") return handlePasskeyRegisterOptions(req, env, cors, body);\n'
        '      if (path === "/passkey/register/verify") return handlePasskeyRegisterVerify(req, env, cors, body);\n'
        '      if (path === "/passkey/remove") return handlePasskeyRemove(req, env, cors, body);\n'
        '      if (path === "/passkey/login/options") return handlePasskeyLoginOptions(req, env, cors, body);\n'
        '      if (path === "/passkey/login/verify") return handlePasskeyLoginVerify(req, env, cors, body);\n'
        '      if (path === "/google/login") return handleGoogleLogin(req, env, cors, body);\n'
        '      if (path === "/google/remove") return handleGoogleRemove(req, env, cors, body);\n'
        '      if (path === "/") {\n        if (env.LEGACY_EMAIL !== "on")')
    # Promote checkout had the same broken check (accounts:lookup with the referrer-restricted web key -> 403 from the
    # Worker -> sign_in_required for everyone). Same shared token check; nothing else in Promote changes.
    rep('  const uid = await verifyFirebaseIdToken(env, body.idToken);\n  if (!uid) return json({ ok: false, error: "sign_in_required" }, 401, cors);',
        '  let uid = "";\n  try { uid = await tfaVerifyIdToken(env, body.idToken); } catch (e) { return json({ ok: false, error: "auth_unavailable" }, 503, cors); }\n  if (!uid) return json({ ok: false, error: "sign_in_required" }, 401, cors);')
    rep('return json({ ok: true, signup_verify: true,',
        'return json({ ok: true, two_factor: tfaAdminReady(env), passkeys: tfaAdminReady(env), signup_verify: true,')
    src = set_verify_friendly_name(src)
    open(sys.argv[2], "w", encoding="utf-8").write(src)
    print("wrote " + sys.argv[2])

if __name__ == "__main__":
    main()
