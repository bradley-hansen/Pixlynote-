#!/usr/bin/env python3
"""Stripe live-mode prep for misty-frog-0c99 (to-do #2, Nov 30 2026). PREP ONLY: nothing here deploys anything.

    python3 tools/stripe-live/patch_worker.py <deployed worker.js> <out.js> [index.html]

Input: the deployed Worker source (version 10d06241, sha256 d42ba10e7a83d2e3...; a copy lives at
/workspace/pixlynote/bizver-sync-deploy/worker.decision-sync.js). Output: the same Worker with one explicit mode switch.

  STRIPE_MODE absent or "test"  -> test mode (today's behavior). The secret key must be sk_test_/rk_test_.
  STRIPE_MODE = "live"          -> live mode, only when EVERYTHING agrees: sk_live_/rk_live_ key, whsec_ webhook secret,
                                   PLUS_PRICE_IDS and BUSINESS_PRICE_IDS set (no test default), pk_live_ publishable key,
                                   both live buy button ids, and a live customer-portal link.
  anything else                 -> misconfigured.

When the mode is not ready, every Stripe call is refused with an honest error (stripe_not_configured when the key is
missing, otherwise stripe_misconfigured) and nothing is charged. Stripe objects whose livemode does not match the mode
are refused (live_mode_forbidden in test mode, test_mode_forbidden in live mode). PROMOTE_ALLOW_LIVE is no longer
honored: STRIPE_MODE=live is the only switch. Paid webhooks that arrive while the config is broken get a 503 so Stripe
retries them after the fix (nothing is lost; still no refunds). GET /stripe/config gives the app the public values
(publishable key, buy button ids, portal link) so going live needs no site change after this ships.
"""
import re
import sys

src_path, out_path = sys.argv[1], sys.argv[2]
index_path = sys.argv[3] if len(sys.argv) > 3 else None
s = open(src_path, encoding="utf-8").read()


def rep(old, new, count=1):
    global s
    n = s.count(old)
    if n != count:
        raise SystemExit("patch anchor found %d times (want %d): %r" % (n, count, old[:90]))
    s = s.replace(old, new)


# Test-mode public values come from index.html (they are public: publishable key, buy button ids, portal link).
pub = {"pk": "", "plus": "", "biz": "", "portal": ""}
if index_path:
    html = open(index_path, encoding="utf-8").read()
    m = re.search(r'id="pixly-stripe-buy-btn"\s+buy-button-id="(buy_btn_[A-Za-z0-9]+)"\s+publishable-key="(pk_test_[A-Za-z0-9]+)"', html)
    b = re.search(r'id="pixly-stripe-business-buy-btn"\s+buy-button-id="(buy_btn_[A-Za-z0-9]+)"', html)
    p = re.search(r"(?:const|let) STRIPE_BILLING_PORTAL_URL = '(https://billing\.stripe\.com/p/login/test_[A-Za-z0-9]+)'", html)
    if not (m and b and p):
        raise SystemExit("could not read the test Stripe public values from index.html")
    pub = {"pk": m.group(2), "plus": m.group(1), "biz": b.group(1), "portal": p.group(1)}

MODE_BLOCK = r'''
// ---------- Stripe mode (to-do #2): test unless STRIPE_MODE=live, and live only when everything agrees ----------
const STRIPE_TEST_PUBLIC = { publishableKey: "%(pk)s", plusBuyButtonId: "%(plus)s", businessBuyButtonId: "%(biz)s", portalUrl: "%(portal)s" };
function stripeKeyMode(k) {
  k = String(k || "");
  if (!k) return "";
  if (/^(sk|rk)_live_/.test(k)) return "live";
  if (/^(sk|rk)_test_/.test(k)) return "test";
  return "unknown";
}
function stripeIdList(v) { return String(v || "").split(",").map(x => x.trim()).filter(Boolean); }
function stripePublicValues(env, mode) {
  const live = mode === "live";
  const pick = (name, def) => { const v = String(env[name] || "").trim(); return v || (live ? "" : def); };
  return {
    publishableKey: pick("STRIPE_PUBLISHABLE_KEY", STRIPE_TEST_PUBLIC.publishableKey),
    plusBuyButtonId: pick("STRIPE_PLUS_BUY_BUTTON_ID", STRIPE_TEST_PUBLIC.plusBuyButtonId),
    businessBuyButtonId: pick("STRIPE_BUSINESS_BUY_BUTTON_ID", STRIPE_TEST_PUBLIC.businessBuyButtonId),
    portalUrl: pick("STRIPE_PORTAL_URL", STRIPE_TEST_PUBLIC.portalUrl),
  };
}
// Never returns or logs a secret: only the mode and the names of what is wrong.
function stripeMode(env) {
  const raw = env.STRIPE_MODE == null ? "" : String(env.STRIPE_MODE).trim();
  const mode = (raw === "" || raw === "test") ? "test" : (raw === "live" ? "live" : "invalid");
  const problems = [];
  if (mode === "invalid") problems.push("stripe_mode_invalid");
  const km = stripeKeyMode(env.STRIPE_SECRET_KEY);
  if (!km) problems.push("secret_key_missing");
  else if (km === "unknown") problems.push("secret_key_unrecognized");
  else if (mode !== "invalid" && km !== mode) problems.push("secret_key_mode_mismatch");
  const pubv = stripePublicValues(env, mode);
  if (pubv.publishableKey && mode !== "invalid" && !pubv.publishableKey.startsWith(mode === "live" ? "pk_live_" : "pk_test_")) problems.push("publishable_key_mode_mismatch");
  if (mode === "live") {
    if (!/^whsec_/.test(String(env.STRIPE_WEBHOOK_SECRET || ""))) problems.push("webhook_secret_missing");
    const plus = stripeIdList(env.PLUS_PRICE_IDS), biz = stripeIdList(env.BUSINESS_PRICE_IDS);
    if (!plus.length) problems.push("plus_price_ids_missing");
    if (!biz.length) problems.push("business_price_ids_missing");
    if (plus.concat(biz).some(id => !/^price_[A-Za-z0-9]+$/.test(id))) problems.push("price_ids_invalid");
    if (plus.concat(biz).includes(DEFAULT_PLUS_PRICES)) problems.push("price_ids_are_test");
    if (!pubv.publishableKey) problems.push("publishable_key_missing");
    if (!/^buy_btn_[A-Za-z0-9]+$/.test(pubv.plusBuyButtonId)) problems.push("plus_buy_button_missing");
    if (!/^buy_btn_[A-Za-z0-9]+$/.test(pubv.businessBuyButtonId)) problems.push("business_buy_button_missing");
    if (pubv.plusBuyButtonId === STRIPE_TEST_PUBLIC.plusBuyButtonId || pubv.businessBuyButtonId === STRIPE_TEST_PUBLIC.businessBuyButtonId) problems.push("buy_button_is_test");
    if (!/^https:\/\/billing\.stripe\.com\/p\/login\/[A-Za-z0-9]+$/.test(pubv.portalUrl) || /\/login\/test_/.test(pubv.portalUrl)) problems.push("portal_url_not_live");
  }
  return { mode, ready: problems.length === 0, problems };
}
function stripeConfigError(m) { return m.problems.includes("secret_key_missing") ? "stripe_not_configured" : "stripe_misconfigured"; }
// A Stripe object (session, subscription, invoice) must be from the same mode the Worker runs in.
function stripeObjectModeOk(env, o) { return !!(o && o.livemode) === (stripeMode(env).mode === "live"); }
function stripeForbiddenModeError(env) { return stripeMode(env).mode === "live" ? "test_mode_forbidden" : "live_mode_forbidden"; }
function handleStripeConfig(env, cors) {
  const m = stripeMode(env);
  if (!m.ready) return json({ ok: false, mode: m.mode === "invalid" ? "invalid" : m.mode, error: stripeConfigError(m) }, 200, cors);
  const p = stripePublicValues(env, m.mode);
  return json({ ok: true, mode: m.mode, publishableKey: p.publishableKey, plusBuyButtonId: p.plusBuyButtonId, businessBuyButtonId: p.businessBuyButtonId, portalUrl: p.portalUrl }, 200, cors);
}
''' % pub

# 1. Mode block right after the test Plus price default.
rep('const DEFAULT_PLUS_PRICES = "', MODE_BLOCK.replace("%%", "%") + '\nconst DEFAULT_PLUS_PRICES = "')
# The block references DEFAULT_PLUS_PRICES before its declaration line; functions run later, so move the const above it.
s = re.sub(r'(\n// ---------- Stripe mode \(to-do #2\).*?\n\})\n\n(const DEFAULT_PLUS_PRICES = "[^"]+";)', lambda mm: "\n" + mm.group(2) + mm.group(1), s, count=1, flags=re.S)
if s.count('const DEFAULT_PLUS_PRICES = "') != 1:
    raise SystemExit("DEFAULT_PLUS_PRICES moved incorrectly")

# 2. /verify-stripe-session (also used by /sync-subscription): mode gate, no test price default in live, livemode match.
rep('''  if (!env.STRIPE_SECRET_KEY) return { status: 503, body: { verified: false, error: "stripe_not_configured" } };
  const url = `https://api.stripe.com/v1/checkout/sessions/''',
    '''  const sm = stripeMode(env);
  if (!sm.ready) return { status: 503, body: { verified: false, error: stripeConfigError(sm) } };
  const url = `https://api.stripe.com/v1/checkout/sessions/''')
rep('''  const s = await r.json();
  const plusIds = String(env.PLUS_PRICE_IDS || DEFAULT_PLUS_PRICES)''',
    '''  const s = await r.json();
  if (!stripeObjectModeOk(env, s)) return { status: 200, body: { verified: false, plus_active: false, error: "stripe_mode_mismatch", livemode: !!s.livemode } };
  const plusIds = String(env.PLUS_PRICE_IDS || (sm.mode === "live" ? "" : DEFAULT_PLUS_PRICES))''')

# 3. Cancel / cancel at period end.
rep('''async function handleCancelSubscription(req, env, cors, body, opts) {
  if (!env.STRIPE_SECRET_KEY) return json({ ok: false, error: "stripe_not_configured" }, 503, cors);''',
    '''async function handleCancelSubscription(req, env, cors, body, opts) {
  const sm = stripeMode(env);
  if (!sm.ready) return json({ ok: false, error: stripeConfigError(sm) }, 503, cors);''')
rep('''    if (s.livemode === true) return json({ ok: false, error: "live_mode_forbidden" }, 403, cors);''',
    '''    if (!stripeObjectModeOk(env, s)) return json({ ok: false, error: stripeForbiddenModeError(env) }, 403, cors);''')
rep('''    if (r.data && r.data.livemode === true) return json({ ok: false, error: "live_mode_forbidden" }, 403, cors);''',
    '''    if (!stripeObjectModeOk(env, r.data || {})) return json({ ok: false, error: stripeForbiddenModeError(env) }, 403, cors);''')
rep('''      current_period_end: periodEnd,
      livemode: false,''', '''      current_period_end: periodEnd,
      livemode: sm.mode === "live",''')
rep('''    subscription_id: subId,
    livemode: false,
  }, 200, cors);''', '''    subscription_id: subId,
    livemode: sm.mode === "live",
  }, 200, cors);''')

# 4. Promote: one switch (PROMOTE_ALLOW_LIVE no longer honored). The checkout guard (webhook secret) stays.
rep('''function promoteStripeKeyOk(env) {
  const k = String(env.STRIPE_SECRET_KEY || "");
  if (!k) return false;
  if (k.startsWith("sk_test_") || k.startsWith("rk_test_")) return true;
  return env.PROMOTE_ALLOW_LIVE === "on";
}''', '''function promoteStripeKeyOk(env) {
  // STRIPE_MODE is the only switch. PROMOTE_ALLOW_LIVE is ignored (it was never set in production).
  return stripeMode(env).ready;
}''')
rep('''  if (!promoteStripeKeyOk(env)) return json({ ok: false, error: "stripe_not_configured" }, 503, cors);''',
    '''  if (!promoteStripeKeyOk(env)) return json({ ok: false, error: stripeConfigError(stripeMode(env)) }, 503, cors);''')
rep('''  if (!r.ok || !r.data || typeof r.data.url !== "string" || !/^https:\\/\\/checkout\\.stripe\\.com\\//.test(r.data.url)) return json({ ok: false, error: "stripe_error" }, 502, cors);''',
    '''  if (!r.ok || !r.data || typeof r.data.url !== "string" || !/^https:\\/\\/checkout\\.stripe\\.com\\//.test(r.data.url)) return json({ ok: false, error: "stripe_error" }, 502, cors);
  // A session from the other mode is never handed to the buyer (nothing is charged; the session just expires unpaid).
  if (!stripeObjectModeOk(env, r.data)) return json({ ok: false, error: "stripe_mode_mismatch" }, 502, cors);''')
rep('''  return json({ ok: true, url: r.data.url, plan, livemode: !!r.data.livemode }, 200, cors);''',
    '''  return json({ ok: true, url: r.data.url, plan, livemode: !!r.data.livemode }, 200, cors);''')
rep('''    const rec = promoteBillingRecord({ id: sid, currency: "usd", created: Math.floor(now / 1000), livemode: false,''',
    '''    const rec = promoteBillingRecord({ id: sid, currency: "usd", created: Math.floor(now / 1000), livemode: stripeMode(env).mode === "live",''')

# 5. Webhooks: events from the other mode are ignored; a broken config returns 503 so Stripe retries after the fix.
rep('''function stripeLiveBlocked(env, o) { return !!(o && o.livemode) && env.PROMOTE_ALLOW_LIVE !== "on"; }''',
    '''function stripeLiveBlocked(env, o) { return !stripeObjectModeOk(env, o); }''')
rep('''  if (!promoteStripeKeyOk(env) || (s.livemode && env.PROMOTE_ALLOW_LIVE !== "on")) return json({ received: true, ignored: "livemode" }, 200, cors);''',
    '''  if (!stripeObjectModeOk(env, s)) return json({ received: true, ignored: "livemode" }, 200, cors);''')
rep('''  let evt; try { evt = JSON.parse(raw); } catch (e) { return json({ error: "bad_json" }, 400, cors); }''',
    '''  let evt; try { evt = JSON.parse(raw); } catch (e) { return json({ error: "bad_json" }, 400, cors); }
  // Signed by Stripe but the Worker's Stripe config is broken: 503 so Stripe retries once it is fixed (nothing is dropped).
  { const smw = stripeMode(env); if (!smw.ready) return json({ error: stripeConfigError(smw) }, 503, cors); }''')

# 6. Legacy Terms Day-30 cancel (cancel at period end only, never a refund).
rep('''async function ltCancelAtPeriodEnd(env, sid) {
  if (!env.STRIPE_SECRET_KEY) throw new Error("stripe_not_configured");''',
    '''async function ltCancelAtPeriodEnd(env, sid) {
  { const smc = stripeMode(env); if (!smc.ready) throw new Error(stripeConfigError(smc)); }''')
rep('''  if (s.livemode === true) throw new Error("stripe_livemode_refused");''',
    '''  if (!stripeObjectModeOk(env, s)) throw new Error(stripeMode(env).mode === "live" ? "stripe_testmode_refused" : "stripe_livemode_refused");''')

# 7. Health reports the mode (names only) and GET /stripe/config gives the app the public values.
rep('''promote: promoteStripeKeyOk(env) && !!(env.FIREBASE_SA_JSON || env.AUTH_EMULATOR_BASE) && !!env.STRIPE_WEBHOOK_SECRET,''',
    '''promote: promoteStripeKeyOk(env) && !!(env.FIREBASE_SA_JSON || env.AUTH_EMULATOR_BASE) && !!env.STRIPE_WEBHOOK_SECRET, stripe_mode: stripeMode(env).mode, stripe_ready: stripeMode(env).ready, stripe_problems: stripeMode(env).problems,''')
rep('''      if (req.method === "GET" && path === "/verify-stripe-session") {''',
    '''      if (req.method === "GET" && path === "/stripe/config") return handleStripeConfig(env, cors);
      if (req.method === "GET" && path === "/verify-stripe-session") {''')

for bad in ("PROMOTE_ALLOW_LIVE ===", "PROMOTE_ALLOW_LIVE !=="):
    if bad in s:
        raise SystemExit("PROMOTE_ALLOW_LIVE is still honored somewhere")
open(out_path, "w", encoding="utf-8").write(s)
print("wrote " + out_path)
