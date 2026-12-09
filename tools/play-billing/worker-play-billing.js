// ---------- Google Play Billing (Android app): verify a subscription purchase server-side ----------
// POST /play/verify-subscription { username, idToken, productId, purchaseToken }
// The page never decides Plus. This route:
//   1. checks the Firebase ID token and that it belongs to `username` (no delegates: billing is owner-only),
//   2. asks Google (Android Publisher API purchases.subscriptionsv2.get) about the token with PLAY_SA_JSON,
//   3. checks package, product, base plan, state, expiry and that the purchase was made for this account
//      (obfuscatedExternalAccountId == sha256(uid), set by the app when it started the purchase),
//   4. checks the token is not already linked to a different Pixlynote account,
//   5. writes Plus / Business Plus with the service account (rules forbid clients from setting these fields),
//   6. only then acknowledges the purchase with Google (unacknowledged purchases are refunded by Google after 3 days).
// Without PLAY_SA_JSON the route answers 503 play_unavailable and nothing changes.
const PLAY_PACKAGE = "com.pixlynote.app";
const PLAY_PRODUCTS = {
  pixlynote_plus: { plan: "plus", basePlanId: "plus-monthly" },
  pixlynote_business_plus: { plan: "business", basePlanId: "business-plus-monthly" },
};
const PLAY_TOKEN_RE = /^[A-Za-z0-9._:-]{20,1000}$/;
const PLAY_ACTIVE_STATES = ["SUBSCRIPTION_STATE_ACTIVE", "SUBSCRIPTION_STATE_IN_GRACE_PERIOD", "SUBSCRIPTION_STATE_CANCELED"];
async function playSha256Hex(s) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s))));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}
let _playTok = null;
async function playAccessToken(env) {
  if (_playTok && _playTok.exp > Date.now() + 60000 && _playTok.key === env.PLAY_SA_JSON) return _playTok.token;
  const sa = JSON.parse(env.PLAY_SA_JSON);
  const now = Math.floor(Date.now() / 1000);
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = enc({ alg: "RS256", typ: "JWT" }) + "." + enc({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/androidpublisher", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
  const pem = String(sa.private_key || "").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)));
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + unsigned + "." + b64url(sig) });
  if (!r.ok) throw new Error("play_token " + r.status);
  const j = await r.json();
  _playTok = { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000, key: env.PLAY_SA_JSON };
  return j.access_token;
}
function playApiBase(env) { return String(env.PLAY_API_BASE || "https://androidpublisher.googleapis.com").replace(/\/+$/, ""); }
// Pure decision on one subscriptionsv2 resource for this product and account.
function playDecide(sub, productId, accountHash, nowMs) {
  const want = PLAY_PRODUCTS[productId];
  if (!want) return { ok: false, error: "unknown_product" };
  if (!sub || typeof sub !== "object") return { ok: false, error: "play_bad_response" };
  const items = Array.isArray(sub.lineItems) ? sub.lineItems : [];
  const item = items.find((li) => li && li.productId === productId);
  if (!item) return { ok: false, error: "product_mismatch" };
  const basePlanId = item.offerDetails && item.offerDetails.basePlanId;
  if (basePlanId !== want.basePlanId) return { ok: false, error: "base_plan_mismatch" };
  const ext = sub.externalAccountIdentifiers || {};
  if (!ext.obfuscatedExternalAccountId || ext.obfuscatedExternalAccountId !== accountHash) return { ok: false, error: "account_mismatch" };
  const expiryMs = Date.parse(item.expiryTime || "") || 0;
  const state = String(sub.subscriptionState || "");
  const active = PLAY_ACTIVE_STATES.includes(state) && expiryMs > nowMs;
  const pending = state === "SUBSCRIPTION_STATE_PENDING";
  return {
    ok: true, plan: want.plan, basePlanId, active, pending, state, expiryMs,
    canceled: state === "SUBSCRIPTION_STATE_CANCELED",
    autoRenewing: !!(item.autoRenewingPlan && item.autoRenewingPlan.autoRenewEnabled),
    acknowledged: sub.acknowledgementState === "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED",
    test: !!sub.testPurchase,
    orderId: String(sub.latestOrderId || ""),
    linkedPurchaseToken: String(sub.linkedPurchaseToken || ""),
  };
}
function playFields(d, username) {
  const now = Date.now();
  const pub = { username };
  if (d.plan === "business") {
    pub.isBusinessPlus = d.active;
    pub.businessPlusUpdatedAt = now;
    pub.businessPlusExpiresAt = d.expiryMs || 0;
    if (!d.active) pub.businessPlusCanceledAt = now;
  } else {
    pub.isPlus = d.active;
    pub.isVerified = d.active;
    pub.subscriptionStatus = d.active ? (d.canceled || !d.autoRenewing ? "cancel_at_period_end" : "active") : "inactive";
    pub.verifiedUpdatedAt = now;
    pub.plusExpiresAt = d.expiryMs || 0;
    if (!d.active) pub.canceledAt = now;
  }
  return pub;
}
// Owner check shared by both routes: a valid Firebase ID token whose account is `username` (no delegates).
async function playOwner(req, env, cors, body) {
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const rl = await env.GUARD.get(env.GUARD.idFromName("global")).hit([{ k: `play:ip:${ip}`, limit: 30, win: 600 }]);
  if (!rl.ok) return { res: json({ ok: false, error: "rate_limited" }, 429, cors) };
  const username = normStripeUser(body.username);
  if (!USER_RE.test(username)) return { res: json({ ok: false, error: "invalid_username" }, 400, cors) };
  if (!env.PLAY_SA_JSON) return { res: json({ ok: false, error: "play_unavailable" }, 503, cors) };
  if (!env.FIREBASE_SA_JSON && !env.AUTH_EMULATOR_BASE) return { res: json({ ok: false, error: "auth_admin_unavailable" }, 503, cors) };
  let uid = "";
  try { uid = await tfaVerifyIdToken(env, body.idToken); } catch (e) { return { res: json({ ok: false, error: "auth_unavailable" }, 503, cors) }; }
  if (!uid) return { res: json({ ok: false, error: "sign_in_required" }, 401, cors) };
  let owner = "";
  try { owner = await tfaUsernameOf(env, uid); } catch (e) { return { res: json({ ok: false, error: "lookup_failed" }, 502, cors) }; }
  if (!owner || owner !== username) return { res: json({ ok: false, error: "not_owner" }, 403, cors) };
  return { username, uid };
}
// Verify one token with Google and save the result. Returns { status, body }.
async function playApply(env, username, uid, productId, purchaseToken) {
  const accountHash = await playSha256Hex(uid);
  const tokenHash = await playSha256Hex(purchaseToken);
  let sub;
  try {
    const at = await playAccessToken(env);
    const r = await fetch(`${playApiBase(env)}/androidpublisher/v3/applications/${PLAY_PACKAGE}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`, { headers: { Authorization: "Bearer " + at } });
    if (r.status === 404 || r.status === 410 || r.status === 400) return { status: 404, body: { ok: false, error: "invalid_purchase_token" } };
    if (r.status === 401 || r.status === 403) return { status: 503, body: { ok: false, error: "play_permission_denied" } };
    if (!r.ok) return { status: 502, body: { ok: false, error: "play_error" } };
    sub = await r.json();
  } catch (e) {
    return { status: 502, body: { ok: false, error: "play_error" } };
  }
  const d = playDecide(sub, productId, accountHash, Date.now());
  if (!d.ok) return { status: d.error === "account_mismatch" ? 403 : 422, body: { ok: false, error: d.error } };
  // One purchase token belongs to one Pixlynote account, forever (server-only collection; no client rule matches it).
  let link;
  try { link = await fsGetDocAdmin(env, "playPurchases/" + tokenHash); } catch (e) { return { status: 502, body: { ok: false, error: "lookup_failed" } }; }
  const linkedTo = link ? String(fsVal(link.username) || "") : "";
  if (linkedTo && linkedTo !== username) return { status: 403, body: { ok: false, error: "account_mismatch" } };
  if (d.pending) return { status: 200, body: { ok: true, applied: false, active: false, pending: true, plan: d.plan } };
  // Only a Play-granted membership may be switched off by Play: an inactive token never turns off a Stripe membership.
  let ent;
  try { ent = await fsGetDocAdmin(env, "playEntitlements/" + encodeURIComponent(username)); } catch (e) { return { status: 502, body: { ok: false, error: "lookup_failed" } }; }
  const entKey = d.plan === "business" ? "businessTokenHash" : "plusTokenHash";
  const grantedByThis = !!(ent && fsVal(ent[entKey]) === tokenHash);
  if (!d.active && !grantedByThis) {
    return { status: 200, body: { ok: true, applied: false, active: false, plan: d.plan, state: d.state, expiryTime: d.expiryMs } };
  }
  const fields = playFields(d, username);
  try {
    await fsPatchDoc(env, "playPurchases/" + tokenHash, {
      username, uid, productId, purchaseToken, plan: d.plan, basePlanId: d.basePlanId, state: d.state, active: d.active,
      expiryTime: d.expiryMs, orderId: d.orderId, testPurchase: d.test, updatedAt: Date.now(),
    });
    await fsPatchDoc(env, "users/" + encodeURIComponent(username), fields);
    const entFields = { username, updatedAt: Date.now() };
    entFields[entKey] = d.active ? tokenHash : "";
    await fsPatchDoc(env, "playEntitlements/" + encodeURIComponent(username), entFields);
  } catch (e) {
    return { status: 502, body: { ok: false, error: "write_failed" } };
  }
  // Acknowledge only now: verified with Google and saved.
  let acknowledged = d.acknowledged;
  if (d.active && !acknowledged) {
    try {
      const at = await playAccessToken(env);
      const r = await fetch(`${playApiBase(env)}/androidpublisher/v3/applications/${PLAY_PACKAGE}/purchases/subscriptions/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`, {
        method: "POST", headers: { Authorization: "Bearer " + at, "Content-Type": "application/json" }, body: JSON.stringify({}),
      });
      acknowledged = r.ok;
    } catch (e) { acknowledged = false; }
  }
  return { status: 200, body: { ok: true, applied: true, active: d.active, plan: d.plan, state: d.state, expiryTime: d.expiryMs, acknowledged, test: d.test, fields } };
}
// POST /play/verify-subscription { username, idToken, productId, purchaseToken }: after a purchase or a restore in the app.
async function handlePlayVerify(req, env, cors, body) {
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405, cors);
  const productId = String(body.productId || "");
  const purchaseToken = typeof body.purchaseToken === "string" ? body.purchaseToken.trim() : "";
  if (!Object.prototype.hasOwnProperty.call(PLAY_PRODUCTS, productId)) return json({ ok: false, error: "unknown_product" }, 400, cors);
  if (!PLAY_TOKEN_RE.test(purchaseToken)) return json({ ok: false, error: "invalid_purchase_token" }, 400, cors);
  const o = await playOwner(req, env, cors, body);
  if (o.res) return o.res;
  const r = await playApply(env, o.username, o.uid, productId, purchaseToken);
  return json(r.body, r.status, cors);
}
// POST /play/recheck { username, idToken }: the site calls this when a Play-granted membership's expiry has passed
// (renewal or cancellation), on the website or in the app. Uses the token saved server-side; the client sends none.
async function handlePlayRecheck(req, env, cors, body) {
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405, cors);
  const o = await playOwner(req, env, cors, body);
  if (o.res) return o.res;
  let ent;
  try { ent = await fsGetDocAdmin(env, "playEntitlements/" + encodeURIComponent(o.username)); } catch (e) { return json({ ok: false, error: "lookup_failed" }, 502, cors); }
  const results = [];
  for (const key of ["plusTokenHash", "businessTokenHash"]) {
    const h = ent ? String(fsVal(ent[key]) || "") : "";
    if (!/^[a-f0-9]{64}$/.test(h)) continue;
    let p;
    try { p = await fsGetDocAdmin(env, "playPurchases/" + h); } catch (e) { return json({ ok: false, error: "lookup_failed" }, 502, cors); }
    if (!p || fsVal(p.username) !== o.username || fsVal(p.uid) !== o.uid) continue;
    const r = await playApply(env, o.username, o.uid, String(fsVal(p.productId) || ""), String(fsVal(p.purchaseToken) || ""));
    results.push(Object.assign({ productId: String(fsVal(p.productId) || "") }, r.body));
  }
  return json({ ok: true, checked: results.length, results }, 200, cors);
}
