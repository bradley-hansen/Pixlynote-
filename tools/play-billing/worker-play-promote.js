// ---------- Google Play Billing for Promote (Android app 1.0.10) ----------
// The website keeps Stripe Checkout for Promote. Inside the Android app, paid Promote is a Google Play one-time
// (consumable) purchase of one of four fixed-price products. The id carries the US dollar price; what that price buys
// (time, guaranteed views, placement) is the same as the website slider at that amount under the current tiers.
//
// POST /promote/play/prepare { username, idToken, kind, id, productId, ctaLabel, ctaUrl, expect }
//   Same checks as /promote/checkout (sign-in, owner or delegate with the promote grant, public, not already promoted,
//   plan unchanged). Free-list accounts start for free here (no Play purchase). Otherwise saves a server-only order
//   playPromoOrders/{orderId} and returns orderId; the app passes it to Play as the obfuscated profile id.
// POST /promote/play/verify { idToken, productId, purchaseToken }
//   Asks Google (purchases.products.get) about the token, checks state, account (sha256 of the buyer's uid), quantity
//   and the order, starts (or extends) the promotion, records it in Billing History, and only then consumes the
//   purchase with Google. One token is fulfilled once (playPromoPurchases/{sha256(token)}). Unconsumed purchases are
//   refunded by Google after 3 days, so a purchase that never verifies costs the person nothing.
// Without PLAY_SA_JSON both routes answer 503 play_unavailable and nothing is sold.
const PROMOTE_PLAY_PRODUCTS = { promote_5: 5, promote_25: 25, promote_100: 100, promote_500: 500 };
const PROMOTE_PLAY_ORDER_RE = /^[a-f0-9]{24}$/;
function promotePlayDays(plan) { return plan.durationHours >= 48 ? Math.round(plan.durationHours / 24) + " days" : plan.durationHours + " hours"; }
// Pure decision on one purchases.products resource for this product and buyer.
function promotePlayDecide(p, accountHash) {
  if (!p || typeof p !== "object") return { ok: false, error: "play_bad_response" };
  const state = Number(p.purchaseState);
  if (state === 2) return { ok: true, pending: true };
  if (state !== 0) return { ok: false, error: "purchase_canceled" };
  if (!p.obfuscatedExternalAccountId || p.obfuscatedExternalAccountId !== accountHash) return { ok: false, error: "account_mismatch" };
  const orderId = String(p.obfuscatedExternalProfileId || "");
  if (!PROMOTE_PLAY_ORDER_RE.test(orderId)) return { ok: false, error: "order_missing" };
  const qty = p.quantity == null ? 1 : Number(p.quantity);
  if (qty !== 1) return { ok: false, error: "quantity_unsupported" };
  return {
    ok: true, pending: false, orderId, consumed: Number(p.consumptionState) === 1,
    test: Number(p.purchaseType) === 0, googleOrderId: String(p.orderId || ""),
  };
}
async function promotePlayConsume(env, productId, token) {
  try {
    const at = await playAccessToken(env);
    const r = await fetch(`${playApiBase(env)}/androidpublisher/v3/applications/${PLAY_PACKAGE}/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}:consume`, {
      method: "POST", headers: { Authorization: "Bearer " + at, "Content-Type": "application/json" }, body: JSON.stringify({}),
    });
    return r.ok;
  } catch (e) { return false; }
}
async function handlePromotePlayPrepare(req, env, cors, body) {
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405, cors);
  if (!env.FIREBASE_SA_JSON && !env.AUTH_EMULATOR_BASE) return json({ ok: false, error: "auth_admin_unavailable" }, 503, cors);
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const rl = await env.GUARD.get(env.GUARD.idFromName("global")).hit([{ k: `promo:gp:ip:${ip}`, limit: 20, win: HOUR }]);
  if (!rl.ok) return json({ ok: false, error: "rate_limited" }, 429, cors);
  const username = normStripeUser(body.username);
  const kind = body.kind === "note" ? "note" : (body.kind === "post" ? "post" : "");
  const id = String(body.id == null ? "" : body.id);
  const productId = String(body.productId || "");
  if (!USER_RE.test(username)) return json({ ok: false, error: "invalid_username" }, 400, cors);
  if (!kind || !PROMOTE_ITEM_RE.test(id)) return json({ ok: false, error: "invalid_item" }, 400, cors);
  if (!Object.prototype.hasOwnProperty.call(PROMOTE_PLAY_PRODUCTS, productId)) return json({ ok: false, error: "unknown_product" }, 400, cors);
  let anchors;
  try { anchors = await promoteLoadAnchors(env); } catch (e) { return json({ ok: false, error: "lookup_failed" }, 502, cors); }
  const plan = promotePlan(PROMOTE_PLAY_PRODUCTS[productId], anchors);
  // The admin moved the tiers so this fixed price is outside the range: not sold (nobody pays for a plan we can't apply).
  if (!plan) return json({ ok: false, error: "product_unavailable" }, 409, cors);
  const ex = body.expect;
  if (ex && typeof ex === "object" && (Number(ex.durationHours) !== plan.durationHours || Number(ex.targetImpressions) !== plan.targetImpressions)) {
    return json({ ok: false, error: "plan_changed", plan }, 409, cors);
  }
  let uid = "";
  try { uid = await tfaVerifyIdToken(env, body.idToken); } catch (e) { return json({ ok: false, error: "auth_unavailable" }, 503, cors); }
  if (!uid) return json({ ok: false, error: "sign_in_required" }, 401, cors);
  let elig;
  try { elig = await promoteEligibility(env, username, kind, id); } catch (e) { return json({ ok: false, error: "lookup_failed" }, 502, cors); }
  if (elig.error) return json({ ok: false, error: elig.error }, elig.error === "not_found" || elig.error === "no_account" ? 404 : (elig.error === "already_promoted" ? 409 : 403), cors);
  let delegatedBy = "";
  if (!elig.uid || elig.uid !== uid) {
    try { delegatedBy = await promoteDelegateAllowed(env, username, uid); } catch (e) { return json({ ok: false, error: "lookup_failed" }, 502, cors); }
    if (!delegatedBy) return json({ ok: false, error: "not_owner" }, 403, cors);
  }
  const cta = promoteCleanCta(body.ctaLabel, body.ctaUrl, plan.tier);
  let exempt;
  try { exempt = await promoteIsExempt(env, username); } catch (e) { return json({ ok: false, error: "lookup_failed" }, 502, cors); }
  if (exempt) return promoteStartFree(env, cors, username, kind, id, plan, cta, delegatedBy);
  if (!env.PLAY_SA_JSON) return json({ ok: false, error: "play_unavailable" }, 503, cors);
  const orderId = promoteRandId();
  try {
    await fsPatchDoc(env, "playPromoOrders/" + orderId, {
      username, buyerUid: uid, kind, itemId: id, productId, amount: plan.amount, durationHours: plan.durationHours,
      targetImpressions: plan.targetImpressions, tier: plan.tier, ctaLabel: cta.ctaLabel, ctaUrl: cta.ctaUrl,
      delegatedBy: delegatedBy || "", createdAt: Date.now(),
    });
  } catch (e) { return json({ ok: false, error: "write_failed" }, 502, cors); }
  return json({ ok: true, orderId, productId, plan }, 200, cors);
}
async function handlePromotePlayVerify(req, env, cors, body) {
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405, cors);
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const guard = env.GUARD.get(env.GUARD.idFromName("global"));
  const rl = await guard.hit([{ k: `promo:gpv:ip:${ip}`, limit: 30, win: 600 }]);
  if (!rl.ok) return json({ ok: false, error: "rate_limited" }, 429, cors);
  const productId = String(body.productId || "");
  const purchaseToken = typeof body.purchaseToken === "string" ? body.purchaseToken.trim() : "";
  if (!Object.prototype.hasOwnProperty.call(PROMOTE_PLAY_PRODUCTS, productId)) return json({ ok: false, error: "unknown_product" }, 400, cors);
  if (!PLAY_TOKEN_RE.test(purchaseToken)) return json({ ok: false, error: "invalid_purchase_token" }, 400, cors);
  if (!env.PLAY_SA_JSON) return json({ ok: false, error: "play_unavailable" }, 503, cors);
  if (!env.FIREBASE_SA_JSON && !env.AUTH_EMULATOR_BASE) return json({ ok: false, error: "auth_admin_unavailable" }, 503, cors);
  let uid = "";
  try { uid = await tfaVerifyIdToken(env, body.idToken); } catch (e) { return json({ ok: false, error: "auth_unavailable" }, 503, cors); }
  if (!uid) return json({ ok: false, error: "sign_in_required" }, 401, cors);
  const accountHash = await playSha256Hex(uid);
  const tokenHash = await playSha256Hex(purchaseToken);
  const linkPath = "playPromoPurchases/" + tokenHash;
  // Already fulfilled (a retry, or restore after the app closed): never start it twice; finish consuming if needed.
  let link;
  try { link = await fsGetDocAdmin(env, linkPath); } catch (e) { return json({ ok: false, error: "lookup_failed" }, 502, cors); }
  if (link && fsVal(link.fulfilled) === true) {
    if (fsVal(link.uid) !== uid) return json({ ok: false, error: "account_mismatch" }, 403, cors);
    let consumed = fsVal(link.consumed) === true;
    if (!consumed) {
      consumed = await promotePlayConsume(env, productId, purchaseToken);
      if (consumed) { try { await fsPatchDoc(env, linkPath, { consumed: true, updatedAt: Date.now() }); } catch (e) {} }
    }
    return json({ ok: true, duplicate: true, promoted: fsVal(link.outcome) !== "not_started", key: String(fsVal(link.key) || ""), consumed }, 200, cors);
  }
  let gp;
  try {
    const at = await playAccessToken(env);
    const r = await fetch(`${playApiBase(env)}/androidpublisher/v3/applications/${PLAY_PACKAGE}/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}`, { headers: { Authorization: "Bearer " + at } });
    if (r.status === 404 || r.status === 410 || r.status === 400) return json({ ok: false, error: "invalid_purchase_token" }, 404, cors);
    if (r.status === 401 || r.status === 403) return json({ ok: false, error: "play_permission_denied" }, 503, cors);
    if (!r.ok) return json({ ok: false, error: "play_error" }, 502, cors);
    gp = await r.json();
  } catch (e) {
    return json({ ok: false, error: "play_error" }, 502, cors);
  }
  const d = promotePlayDecide(gp, accountHash);
  if (!d.ok) return json({ ok: false, error: d.error }, d.error === "account_mismatch" ? 403 : 422, cors);
  if (d.pending) return json({ ok: true, pending: true, promoted: false }, 200, cors);
  // Consumed with Google but never fulfilled here: only this route consumes after fulfilling, so refuse.
  if (d.consumed) return json({ ok: false, error: "already_consumed" }, 409, cors);
  let order;
  try { order = await fsGetDocAdmin(env, "playPromoOrders/" + d.orderId); } catch (e) { return json({ ok: false, error: "lookup_failed" }, 502, cors); }
  if (!order) return json({ ok: false, error: "order_missing" }, 422, cors);
  if (fsVal(order.buyerUid) !== uid) return json({ ok: false, error: "account_mismatch" }, 403, cors);
  if (fsVal(order.productId) !== productId) return json({ ok: false, error: "product_mismatch" }, 422, cors);
  const username = normStripeUser(fsVal(order.username));
  const kind = fsVal(order.kind) === "note" ? "note" : (fsVal(order.kind) === "post" ? "post" : "");
  const id = String(fsVal(order.itemId) || "");
  const plan = { amount: Number(fsVal(order.amount)), durationHours: Number(fsVal(order.durationHours)), targetImpressions: Number(fsVal(order.targetImpressions)), tier: String(fsVal(order.tier) || "") };
  if (!USER_RE.test(username) || !kind || !PROMOTE_ITEM_RE.test(id) || plan.amount !== PROMOTE_PLAY_PRODUCTS[productId]
      || !Number.isInteger(plan.durationHours) || plan.durationHours < 1 || !Number.isInteger(plan.targetImpressions) || plan.targetImpressions < 1
      || ["feed", "explore", "cta"].indexOf(plan.tier) === -1) {
    return json({ ok: false, error: "order_invalid" }, 422, cors);
  }
  const sid = "gp_" + tokenHash.slice(0, 40);
  const key = kind + "_" + id;
  const rec = (status, note) => {
    const r = promoteBillingRecord({ id: sid, amount_total: plan.amount * 100, currency: "usd", created: Math.floor(Date.now() / 1000), livemode: !d.test,
      metadata: { delegatedBy: String(fsVal(order.delegatedBy) || "") } }, plan, kind, id, status, note || "Paid with Google Play");
    r.source = "google_play"; r.googleOrderId = d.googleOrderId; r.productId = productId; r.testPurchase = d.test;
    return r;
  };
  let outcome = "started";
  try {
    const seen = await guard.promoGet(key);
    const elig = (seen && seen.sid === sid) ? { error: "already_promoted", sessionId: sid } : await promoteEligibility(env, username, kind, id);
    if (elig.error === "already_promoted" && elig.sessionId === sid) {
      // A retry after the promotion was already written: finish the bookkeeping only.
      if (!seen || seen.sid !== sid) await guard.promoStart(key, sid, plan.targetImpressions, Date.now() + plan.durationHours * HOUR * 1000);
      await billingUpsert(env, username, sid, rec("paid"));
    } else if (elig.error === "already_promoted") {
      // Bought while another promotion of this item is running: add it on top (more time and views), like Stripe.
      const cur = await fsGetDocAdmin(env, promoteDocPath(kind, id));
      const now2 = Date.now();
      const curUntil = Number(fsVal(cur && cur.promotedUntil) || 0), curTarget = Number(fsVal(cur && cur.targetImpressions) || 0);
      const until2 = Math.max(curUntil, now2) + plan.durationHours * HOUR * 1000;
      const target2 = curTarget + plan.targetImpressions;
      if (!(await fsPatchExisting(env, promoteDocPath(kind, id), { isPromoted: true, promotedUntil: until2, targetImpressions: target2, promoteSessionId: sid }))) throw new Error("extend_failed");
      await guard.promoExtend(key, sid, target2, until2, Number(fsVal(cur && cur.promotedImpressionsCount) || 0));
      await billingUpsert(env, username, sid, rec("paid", "Paid with Google Play. Added to the promotion already running"));
      outcome = "extended";
    } else if (elig.error) {
      // No refunds (same rule as Stripe, t1022u): record it; nothing is promoted.
      await billingUpsert(env, username, sid, rec("paid", "Paid with Google Play. " + (PROMOTE_NOT_STARTED[elig.error] || "Not started")));
      outcome = "not_started";
    } else {
      const now = Date.now();
      const until = now + plan.durationHours * HOUR * 1000;
      const cta = promoteCleanCta(fsVal(order.ctaLabel), fsVal(order.ctaUrl), plan.tier);
      const fields = {
        isPromoted: true, promotedUntil: until, targetImpressions: plan.targetImpressions, promotedImpressionsCount: 0,
        ctaLabel: cta.ctaLabel, ctaUrl: cta.ctaUrl, promotedAt: now, promotionTier: plan.tier, promotionAmount: plan.amount,
        promotionDurationHours: plan.durationHours, promoteSessionId: sid,
      };
      if (kind === "post") {
        if (!(await fsPatchExisting(env, promoteDocPath(kind, id), fields))) {
          await billingUpsert(env, username, sid, rec("paid", "Paid with Google Play. " + PROMOTE_NOT_STARTED.not_found));
          outcome = "not_started";
        }
      } else {
        await fsPatchDoc(env, promoteDocPath(kind, id), Object.assign({ kind: "note", noteId: id, author: username }, fields));
      }
      if (outcome === "started") {
        await guard.promoStart(key, sid, plan.targetImpressions, until);
        await billingUpsert(env, username, sid, rec("paid"));
      }
    }
    await fsPatchDoc(env, linkPath, {
      username, uid, productId, orderId: d.orderId, googleOrderId: d.googleOrderId, sid, key, outcome, fulfilled: true,
      consumed: false, testPurchase: d.test, updatedAt: Date.now(),
    });
  } catch (e) {
    // Nothing consumed: the app retries; an unconsumed purchase that never verifies is refunded by Google.
    return json({ ok: false, error: "write_failed" }, 502, cors);
  }
  // Consume only now: verified with Google, promotion written, purchase recorded.
  const consumed = await promotePlayConsume(env, productId, purchaseToken);
  if (consumed) { try { await fsPatchDoc(env, linkPath, { consumed: true, updatedAt: Date.now() }); } catch (e) {} }
  return json({ ok: true, promoted: outcome !== "not_started", extended: outcome === "extended", reason: outcome === "not_started" ? "not_started" : "", key, plan, consumed, test: d.test }, 200, cors);
}
