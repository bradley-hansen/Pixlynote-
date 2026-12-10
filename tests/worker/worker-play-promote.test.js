'use strict';

/**
 * Google Play Billing for Promote (Android 1.0.10): POST /promote/play/prepare and POST /promote/play/verify, plus
 * the /promote/checkout guard that never gives the Android app a Stripe session (channel "play").
 *
 * Builds the Worker from the live copy (Play subscriptions already in) + tools/play-billing/patch_worker_promote.py
 * (or uses WORKER_PLAY_PROMOTE_FILE) and runs it against the Firestore emulator. Google is mocked: Firebase ID tokens
 * are real RS256 JWTs signed by a test key; the Android Publisher API (purchases.products.get + :consume) answers from
 * `play`. Checks: nothing is promoted without Google's answer, the buyer and the server-side order must match, a token
 * is fulfilled once, free-list accounts never pay, pending / canceled / multi-quantity purchases do nothing, and the
 * purchase is consumed only after the promotion and the Billing History record are written.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const LIVE = process.env.WORKER_PLAY_PROMOTE_LIVE || path.resolve(REPO, '..', 'apk-108-notes', 'worker.play-billing.js');
const PATCH = path.join(REPO, 'tools', 'play-billing', 'patch_worker_promote.py');
const PROJECT = 'demo-pixlynote-rules';
const FS = 'http://' + (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085');
const ORIGIN = 'https://pixlynote.com';
const JWKS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const PLAY = 'https://play.test';
const PKG = 'com.pixlynote.app';

const haveWorker = !!process.env.WORKER_PLAY_PROMOTE_FILE || fs.existsSync(LIVE);
let mod, env;
const realFetch = globalThis.fetch;
const sa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const signer = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const accounts = {};
const play = {};          // token -> purchases.products resource (or { __status: n })
const consumes = [];      // { productId, token, docAtConsume, billingAtConsume }
let consumeStatus = 200;
let playCalls = 0, stripeCalls = 0;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u === JWKS) return new Response(JSON.stringify({ keys: [{ ...signer.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] }), { status: 200 });
  if (u === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'owner', expires_in: 3600 }), { status: 200 });
  if (u === `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`) {
    const ids = JSON.parse(opts.body).localId || [];
    const users = ids.map((id) => accounts[id]).filter(Boolean);
    return new Response(JSON.stringify(users.length ? { users } : {}), { status: 200 });
  }
  if (u.startsWith('https://api.stripe.com/')) { stripeCalls++; return new Response('{"error":"not in this test"}', { status: 500 }); }
  const cm = u.match(/\/purchases\/products\/([^/]+)\/tokens\/(.+):consume$/);
  if (u.startsWith(PLAY) && cm) {
    const tok = decodeURIComponent(cm[2]);
    const p = play[tok] || {};
    consumes.push({ productId: decodeURIComponent(cm[1]), token: tok, docAtConsume: p.__doc ? await getDoc(p.__doc) : null, billingAtConsume: p.__billing ? await getDoc(p.__billing()) : null });
    if (consumeStatus === 200 && play[tok]) play[tok].consumptionState = 1;
    return new Response('{}', { status: consumeStatus });
  }
  const gm = u.match(/\/androidpublisher\/v3\/applications\/([^/]+)\/purchases\/products\/([^/]+)\/tokens\/([^/:]+)$/);
  if (u.startsWith(PLAY) && gm) {
    playCalls++;
    assert.equal(gm[1], PKG);
    const tok = decodeURIComponent(gm[3]);
    const r = play[tok];
    if (!r || r.productId !== decodeURIComponent(gm[2])) return new Response('{"error":{"code":404}}', { status: 404 });
    if (r.__status) return new Response('{}', { status: r.__status });
    const out = Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith('__')));
    return new Response(JSON.stringify(out), { status: 200 });
  }
  if (u.startsWith('https://')) throw new Error('unexpected network call in test: ' + u.split('?')[0]);
  return realFetch(url, opts);
};

const now = () => Math.floor(Date.now() / 1000);
function mint(uid) {
  const t = now();
  const enc = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
  const signing = enc({ alg: 'RS256', kid: 'k1', typ: 'JWT' }) + '.' + enc({ iss: 'https://securetoken.google.com/' + PROJECT, aud: PROJECT, auth_time: t, user_id: uid, sub: uid, iat: t, exp: t + 3600 });
  return signing + '.' + crypto.sign('sha256', Buffer.from(signing), signer.privateKey).toString('base64url');
}
const toVal = (v) => Array.isArray(v) ? { arrayValue: { values: v.map(toVal) } }
  : (v && typeof v === 'object') ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toVal(x)])) } }
  : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : { stringValue: String(v) };
const fromVal = (v) => !v ? undefined : 'booleanValue' in v ? v.booleanValue : 'integerValue' in v ? Number(v.integerValue) : 'stringValue' in v ? v.stringValue : 'doubleValue' in v ? v.doubleValue : 'nullValue' in v ? null
  : 'arrayValue' in v ? ((v.arrayValue.values || []).map(fromVal)) : 'mapValue' in v ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, fromVal(x)])) : v;
async function fsPut(p, fields) {
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, toVal(v)])) }) });
  assert.ok(r.ok, 'seed ' + p + ' ' + r.status);
}
async function fsDel(p) {
  await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { method: 'DELETE', headers: { Authorization: 'Bearer owner' } });
}
async function getDoc(p) {
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { headers: { Authorization: 'Bearer owner' } });
  if (r.status === 404) return null;
  const d = await r.json();
  return Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, fromVal(v)]));
}
async function listDocs(p) {
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}?pageSize=300`, { headers: { Authorization: 'Bearer owner' } });
  if (!r.ok) return [];
  const d = await r.json();
  return (d.documents || []).map((x) => ({ id: x.name.split('/').pop(), ...Object.fromEntries(Object.entries(x.fields || {}).map(([k, v]) => [k, fromVal(v)])) }));
}
let seq = 0;
const RUN = crypto.randomBytes(3).toString('hex');
async function makeUser(base, extra) {
  const name = (base + '_' + RUN).slice(0, 30);
  const uid = 'uid-gpp-' + name;
  accounts[uid] = { localId: uid, email: name + '@users.pixlynote.app', validSince: String(now() - 86400 * 30) };
  await fsPut('users/' + name, Object.assign({ username: name, uid, isPrivate: false }, extra || {}));
  await fsPut('uidIndex/' + uid, { username: name });
  return { name, uid };
}
async function makePost(owner, extra) {
  const id = 'p' + RUN + (++seq);
  await fsPut('posts/' + id, Object.assign({ author: owner, audience: 'public', caption: 'hello' }, extra || {}));
  return id;
}
function token() { return 'gp-promote-token-' + crypto.randomBytes(16).toString('hex'); }
function purchase(o) {
  return {
    kind: 'androidpublisher#productPurchase', productId: o.productId || 'promote_25',
    purchaseState: o.state == null ? 0 : o.state, consumptionState: o.consumed ? 1 : 0, acknowledgementState: 0,
    orderId: 'GPA.3333-' + (++seq), purchaseType: o.test ? 0 : undefined, quantity: o.quantity,
    obfuscatedExternalAccountId: o.noAccount ? undefined : sha(o.forUid),
    obfuscatedExternalProfileId: o.orderId,
    __doc: o.doc, __billing: o.billing
  };
}
function freshGuard() {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const sql = { exec(q, ...args) { const st = db.prepare(q); const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []); return { toArray: () => rows }; } };
  const g = new mod.Guard({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
  env.GUARD = { idFromName: () => 'global', get: () => g };
  return g;
}
async function post(p, body, origin) {
  const headers = { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.' + (1 + (seq++ % 200)) };
  if (origin !== null) headers.Origin = origin || ORIGIN;
  const req = new Request('https://worker.test' + p, { method: 'POST', headers, body: JSON.stringify(body) });
  const res = await mod.default.fetch(req, env);
  return { status: res.status, body: await res.json() };
}
const prepare = (o) => post('/promote/play/prepare', Object.assign({ kind: 'post', productId: 'promote_25' }, o));
const verify = (idToken, productId, purchaseToken) => post('/promote/play/verify', { idToken, productId, purchaseToken });
const planOf = (amount) => mod.__test_promotePlan ? mod.__test_promotePlan(amount) : null;

before(async () => {
  if (!haveWorker) return;
  let src = process.env.WORKER_PLAY_PROMOTE_FILE;
  if (!src) {
    src = path.join(os.tmpdir(), 'worker-play-promote-built-' + process.pid + '.js');
    execFileSync('python3', [PATCH, LIVE, src]);
  }
  const out = path.join(os.tmpdir(), 'worker-play-promote-' + process.pid + '.mjs');
  fs.writeFileSync(out, fs.readFileSync(src, 'utf8').replace(/import\s*\{\s*DurableObject\s*\}\s*from\s*["']cloudflare:workers["'];?/, 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }')
    + '\nexport const __test_promotePlan = (a, A) => promotePlan(a, A);\n');
  mod = await import('file://' + out);
  const pem = sa.privateKey.export({ type: 'pkcs8', format: 'pem' });
  env = {
    FIRESTORE_BASE: FS, FIREBASE_PROJECT_ID: PROJECT, FIREBASE_API_KEY: 'AIza-test',
    FIREBASE_SA_JSON: JSON.stringify({ client_email: 'worker@pixlynote.test', private_key: pem }),
    PLAY_SA_JSON: JSON.stringify({ client_email: 'play@pixlynote.test', private_key: pem }),
    PLAY_API_BASE: PLAY,
  };
  freshGuard();
  await fsDel('promoteSettings/tiers');
  await fsDel('promoteSettings/exempt');
});
after(() => { globalThis.fetch = realFetch; });

const t = (name, fn) => test(name, { skip: haveWorker ? false : 'live Worker copy not found (set WORKER_PLAY_PROMOTE_FILE)' }, fn);

// Buys `productId` for an order the Worker prepared; returns the token.
async function buy(user, orderId, productId, extra) {
  const tok = token();
  play[tok] = purchase(Object.assign({ forUid: user.uid, orderId, productId: productId || 'promote_25' }, extra || {}));
  return tok;
}

t('play promote: without PLAY_SA_JSON nothing is sold (prepare and verify 503 play_unavailable); /health reports play_promote', async () => {
  freshGuard();
  const u = await makeUser('gpp_nosa');
  const id = await makePost(u.name);
  const saved = env.PLAY_SA_JSON; delete env.PLAY_SA_JSON;
  try {
    let r = await prepare({ username: u.name, idToken: mint(u.uid), id });
    assert.equal(r.status, 503); assert.equal(r.body.error, 'play_unavailable');
    r = await verify(mint(u.uid), 'promote_25', token());
    assert.equal(r.status, 503); assert.equal(r.body.error, 'play_unavailable');
    const h = await mod.default.fetch(new Request('https://worker.test/health'), env);
    assert.equal((await h.json()).play_promote, false);
  } finally { env.PLAY_SA_JSON = saved; }
  const h2 = await mod.default.fetch(new Request('https://worker.test/health'), env);
  assert.equal((await h2.json()).play_promote, true);
  assert.equal((await getDoc('posts/' + id)).isPromoted, undefined);
});

t('play promote: prepare checks input, sign-in, owner, public and tiers before any order is saved', async () => {
  freshGuard();
  const u = await makeUser('gpp_checks');
  const other = await makeUser('gpp_checks_o');
  const id = await makePost(u.name);
  const cf = await makePost(u.name, { audience: 'close_friends' });
  const before = (await listDocs('playPromoOrders')).length;
  let r = await prepare({ username: u.name, idToken: mint(u.uid), id, productId: 'promote_50' });
  assert.deepEqual([r.status, r.body.error], [400, 'unknown_product']);
  r = await prepare({ username: u.name, idToken: mint(u.uid), id, productId: 'pixlynote_plus' });
  assert.deepEqual([r.status, r.body.error], [400, 'unknown_product']);
  r = await prepare({ username: u.name, idToken: '', id });
  assert.deepEqual([r.status, r.body.error], [401, 'sign_in_required']);
  r = await prepare({ username: u.name, idToken: mint(other.uid), id });
  assert.deepEqual([r.status, r.body.error], [403, 'not_owner']);
  r = await prepare({ username: u.name, idToken: mint(u.uid), id: cf });
  assert.deepEqual([r.status, r.body.error], [403, 'not_public']);
  r = await prepare({ username: u.name, idToken: mint(u.uid), id: 'nope' + RUN });
  assert.deepEqual([r.status, r.body.error], [404, 'not_found']);
  r = await prepare({ username: u.name, idToken: mint(u.uid), id, expect: { durationHours: 1, targetImpressions: 50 } });
  assert.deepEqual([r.status, r.body.error], [409, 'plan_changed']);
  r = await post('/promote/play/prepare', { username: u.name, idToken: mint(u.uid), kind: 'post', id, productId: 'promote_25' }, 'https://evil.example');
  assert.equal(r.status, 403, 'other origins refused');
  const priv = await makeUser('gpp_private', { isPrivate: true });
  const pid = await makePost(priv.name);
  r = await prepare({ username: priv.name, idToken: mint(priv.uid), id: pid });
  assert.deepEqual([r.status, r.body.error], [403, 'private_account']);
  assert.equal((await listDocs('playPromoOrders')).length, before, 'no order saved');
  assert.equal(stripeCalls, 0, 'Stripe never called');
});

t('play promote: an admin tier change that puts a fixed price outside the range stops that product before purchase', async () => {
  freshGuard();
  const u = await makeUser('gpp_tiers');
  const id = await makePost(u.name);
  await fsPut('promoteSettings/tiers', { tiers: [{ price: 10, hours: 24, views: 300 }, { price: 25, hours: 72, views: 1500 }, { price: 100, hours: 168, views: 7000 }, { price: 400, hours: 720, views: 50000 }] });
  try {
    let r = await prepare({ username: u.name, idToken: mint(u.uid), id, productId: 'promote_5' });
    assert.deepEqual([r.status, r.body.error], [409, 'product_unavailable']);
    r = await prepare({ username: u.name, idToken: mint(u.uid), id, productId: 'promote_500' });
    assert.deepEqual([r.status, r.body.error], [409, 'product_unavailable']);
    r = await prepare({ username: u.name, idToken: mint(u.uid), id, productId: 'promote_100' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.plan, { amount: 100, durationHours: 168, targetImpressions: 7000, tier: 'cta' }, 'plan follows the saved tiers');
  } finally { await fsDel('promoteSettings/tiers'); }
});

t('play promote: free-list accounts start for free at prepare (no order, no Play purchase, $0 Free record)', async () => {
  freshGuard();
  const u = await makeUser('gpp_free');
  const id = await makePost(u.name);
  await fsPut('promoteSettings/exempt', { usernames: [u.name] });
  try {
    const calls = playCalls;
    const r = await prepare({ username: u.name, idToken: mint(u.uid), id, productId: 'promote_100' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.free, true);
    assert.equal(r.body.orderId, undefined, 'no Play order');
    const p = await getDoc('posts/' + id);
    assert.equal(p.isPromoted, true); assert.equal(p.promotionAmount, 0);
    const bills = await listDocs('users/' + u.name + '/billing');
    assert.equal(bills.length, 1); assert.equal(bills[0].status, 'free'); assert.equal(bills[0].amountCents, 0);
    assert.equal(playCalls, calls, 'Google not asked');
    // /promote/checkout from the app (channel play) also stays free for them.
    const id2 = await makePost(u.name);
    const c = await post('/promote/checkout', { username: u.name, idToken: mint(u.uid), kind: 'post', id: id2, amount: 25, channel: 'play' });
    assert.equal(c.status, 200, JSON.stringify(c.body)); assert.equal(c.body.free, true);
  } finally { await fsDel('promoteSettings/exempt'); }
});

t('play promote: /promote/checkout from the app (channel play) never creates a Stripe session for a paying account', async () => {
  freshGuard();
  const u = await makeUser('gpp_nostripe');
  const id = await makePost(u.name);
  const r = await post('/promote/checkout', { username: u.name, idToken: mint(u.uid), kind: 'post', id, amount: 25, channel: 'play' });
  assert.deepEqual([r.status, r.body.error], [409, 'use_play']);
  assert.equal(r.body.url, undefined);
  assert.equal(stripeCalls, 0, 'Stripe never called');
});

t('play promote: success (post) - order, Google check, promotion + Billing History written, then consumed', async () => {
  freshGuard();
  const u = await makeUser('gpp_ok');
  const id = await makePost(u.name);
  const pr = await prepare({ username: u.name, idToken: mint(u.uid), id, productId: 'promote_25', expect: { durationHours: 72, targetImpressions: 1500 } });
  assert.equal(pr.status, 200, JSON.stringify(pr.body));
  assert.match(pr.body.orderId, /^[a-f0-9]{24}$/);
  assert.deepEqual(pr.body.plan, planOf(25));
  const order = await getDoc('playPromoOrders/' + pr.body.orderId);
  assert.equal(order.username, u.name); assert.equal(order.buyerUid, u.uid); assert.equal(order.productId, 'promote_25'); assert.equal(order.amount, 25);
  assert.equal((await getDoc('posts/' + id)).isPromoted, undefined, 'prepare promotes nothing');
  const tok = await buy(u, pr.body.orderId, 'promote_25', { doc: 'posts/' + id, billing: () => 'users/' + u.name + '/billing/gp_' + sha(tok).slice(0, 40) });
  const r = await verify(mint(u.uid), 'promote_25', tok);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.ok, r.body.promoted, r.body.extended, r.body.consumed], [true, true, false, true]);
  const p = await getDoc('posts/' + id);
  assert.equal(p.isPromoted, true); assert.equal(p.targetImpressions, 1500); assert.equal(p.promotionAmount, 25); assert.equal(p.promotionTier, 'explore');
  assert.equal(p.promoteSessionId, 'gp_' + sha(tok).slice(0, 40));
  assert.ok(Math.abs(p.promotedUntil - (Date.now() + 72 * 3600000)) < 60000);
  const bill = await getDoc('users/' + u.name + '/billing/gp_' + sha(tok).slice(0, 40));
  assert.equal(bill.kind, 'promote'); assert.equal(bill.status, 'paid'); assert.equal(bill.amountCents, 2500); assert.equal(bill.source, 'google_play');
  assert.equal(bill.note, 'Paid with Google Play'); assert.equal(bill.productId, 'promote_25');
  const link = await getDoc('playPromoPurchases/' + sha(tok));
  assert.deepEqual([link.fulfilled, link.consumed, link.outcome, link.username, link.uid], [true, true, 'started', u.name, u.uid]);
  const c = consumes.filter((x) => x.token === tok);
  assert.equal(c.length, 1, 'consumed once');
  assert.equal(c[0].docAtConsume.isPromoted, true, 'promotion written before consume');
  assert.equal(c[0].billingAtConsume.status, 'paid', 'billing record written before consume');
  const g = env.GUARD.get();
  assert.equal((await g.promoGet('post_' + id)).target, 1500, 'view counter started');
});

t('play promote: verifying the same token again never promotes twice or adds a second record', async () => {
  freshGuard();
  const u = await makeUser('gpp_dup');
  const id = await makePost(u.name);
  const pr = await prepare({ username: u.name, idToken: mint(u.uid), id, productId: 'promote_5' });
  const tok = await buy(u, pr.body.orderId, 'promote_5');
  let r = await verify(mint(u.uid), 'promote_5', tok);
  assert.equal(r.body.promoted, true);
  const p1 = await getDoc('posts/' + id);
  const calls = playCalls, cons = consumes.length;
  r = await verify(mint(u.uid), 'promote_5', tok);
  assert.equal(r.status, 200); assert.equal(r.body.duplicate, true); assert.equal(r.body.promoted, true);
  const p2 = await getDoc('posts/' + id);
  assert.equal(p2.promotedUntil, p1.promotedUntil, 'not extended');
  assert.equal(p2.targetImpressions, p1.targetImpressions);
  assert.equal((await listDocs('users/' + u.name + '/billing')).length, 1);
  assert.equal(playCalls, calls, 'Google not asked again');
  assert.equal(consumes.length, cons, 'not consumed again');
  // Another account can't claim it.
  const o = await makeUser('gpp_dup_o');
  r = await verify(mint(o.uid), 'promote_5', tok);
  assert.deepEqual([r.status, r.body.error], [403, 'account_mismatch']);
});

t('play promote: if Google refuses the consume, the promotion stays, the app is told consumed:false, and a retry consumes', async () => {
  freshGuard();
  const u = await makeUser('gpp_consume');
  const id = await makePost(u.name);
  const pr = await prepare({ username: u.name, idToken: mint(u.uid), id, productId: 'promote_25' });
  const tok = await buy(u, pr.body.orderId, 'promote_25');
  consumeStatus = 500;
  try {
    const r = await verify(mint(u.uid), 'promote_25', tok);
    assert.deepEqual([r.status, r.body.promoted, r.body.consumed], [200, true, false]);
    assert.equal((await getDoc('playPromoPurchases/' + sha(tok))).consumed, false);
  } finally { consumeStatus = 200; }
  const r2 = await verify(mint(u.uid), 'promote_25', tok);
  assert.deepEqual([r2.status, r2.body.duplicate, r2.body.consumed], [200, true, true]);
  assert.equal((await getDoc('playPromoPurchases/' + sha(tok))).consumed, true);
  assert.equal((await listDocs('users/' + u.name + '/billing')).length, 1);
});

t('play promote: failures promote nothing and consume nothing (other account, pending, canceled, no order, wrong product, quantity, Google errors)', async () => {
  freshGuard();
  const u = await makeUser('gpp_fail');
  const o = await makeUser('gpp_fail_o');
  const id = await makePost(u.name);
  const pr = await prepare({ username: u.name, idToken: mint(u.uid), id, productId: 'promote_25' });
  const oid = pr.body.orderId;
  const cons = consumes.length;
  // Bought by another Google Play account id (not this Pixlynote account).
  let tok = token(); play[tok] = purchase({ forUid: o.uid, orderId: oid });
  let r = await verify(mint(u.uid), 'promote_25', tok);
  assert.deepEqual([r.status, r.body.error], [403, 'account_mismatch']);
  // Someone else presenting this account's purchase.
  tok = await buy(u, oid, 'promote_25');
  r = await verify(mint(o.uid), 'promote_25', tok);
  assert.deepEqual([r.status, r.body.error], [403, 'account_mismatch']);
  // Pending payment (e.g. cash at a store): nothing yet.
  tok = await buy(u, oid, 'promote_25', { state: 2 });
  r = await verify(mint(u.uid), 'promote_25', tok);
  assert.deepEqual([r.status, r.body.pending, r.body.promoted], [200, true, false]);
  // Canceled.
  tok = await buy(u, oid, 'promote_25', { state: 1 });
  r = await verify(mint(u.uid), 'promote_25', tok);
  assert.deepEqual([r.status, r.body.error], [422, 'purchase_canceled']);
  // No order id, or an order that doesn't exist.
  tok = await buy(u, undefined, 'promote_25');
  r = await verify(mint(u.uid), 'promote_25', tok);
  assert.deepEqual([r.status, r.body.error], [422, 'order_missing']);
  tok = await buy(u, 'f'.repeat(24), 'promote_25');
  r = await verify(mint(u.uid), 'promote_25', tok);
  assert.deepEqual([r.status, r.body.error], [422, 'order_missing']);
  // A $100 purchase can't use the $25 order.
  tok = await buy(u, oid, 'promote_100');
  r = await verify(mint(u.uid), 'promote_100', tok);
  assert.deepEqual([r.status, r.body.error], [422, 'product_mismatch']);
  // The token is for promote_25 but the app says promote_100: Google doesn't know it under that product.
  tok = await buy(u, oid, 'promote_25');
  r = await verify(mint(u.uid), 'promote_100', tok);
  assert.deepEqual([r.status, r.body.error], [404, 'invalid_purchase_token']);
  // Multi-quantity.
  tok = await buy(u, oid, 'promote_25', { quantity: 2 });
  r = await verify(mint(u.uid), 'promote_25', tok);
  assert.deepEqual([r.status, r.body.error], [422, 'quantity_unsupported']);
  // Already consumed with Google but never fulfilled here.
  tok = await buy(u, oid, 'promote_25', { consumed: true });
  r = await verify(mint(u.uid), 'promote_25', tok);
  assert.deepEqual([r.status, r.body.error], [409, 'already_consumed']);
  // Google errors.
  tok = token(); play[tok] = { productId: 'promote_25', __status: 403 };
  r = await verify(mint(u.uid), 'promote_25', tok);
  assert.deepEqual([r.status, r.body.error], [503, 'play_permission_denied']);
  tok = token(); play[tok] = { productId: 'promote_25', __status: 500 };
  r = await verify(mint(u.uid), 'promote_25', tok);
  assert.deepEqual([r.status, r.body.error], [502, 'play_error']);
  r = await verify(mint(u.uid), 'promote_25', token());
  assert.deepEqual([r.status, r.body.error], [404, 'invalid_purchase_token']);
  // Input checks before Google.
  const calls = playCalls;
  r = await verify('', 'promote_25', token());
  assert.deepEqual([r.status, r.body.error], [401, 'sign_in_required']);
  r = await verify(mint(u.uid), 'promote_7', token());
  assert.deepEqual([r.status, r.body.error], [400, 'unknown_product']);
  r = await verify(mint(u.uid), 'promote_25', 'short');
  assert.deepEqual([r.status, r.body.error], [400, 'invalid_purchase_token']);
  assert.equal(playCalls, calls, 'Google not asked for bad input');
  assert.equal((await getDoc('posts/' + id)).isPromoted, undefined, 'nothing promoted');
  assert.equal((await listDocs('users/' + u.name + '/billing')).length, 0, 'no billing record');
  assert.equal(consumes.length, cons, 'nothing consumed');
});

t('play promote: notes, a promotion already running (added on top), and a post deleted before verify (recorded, not started)', async () => {
  freshGuard();
  const u = await makeUser('gpp_more');
  // Note.
  await fsPut('users/' + u.name + '/content/profile', { notes: [{ id: 'n' + RUN, author: u.name, audience: 'public', text: 'hi' }] });
  let pr = await prepare({ username: u.name, idToken: mint(u.uid), kind: 'note', id: 'n' + RUN, productId: 'promote_100' });
  assert.equal(pr.status, 200, JSON.stringify(pr.body));
  let tok = await buy(u, pr.body.orderId, 'promote_100');
  let r = await verify(mint(u.uid), 'promote_100', tok);
  assert.deepEqual([r.status, r.body.promoted], [200, true]);
  const n = await getDoc('promotions/note_n' + RUN);
  assert.deepEqual([n.isPromoted, n.author, n.promotionTier, n.targetImpressions], [true, u.name, 'cta', 7000]);
  // Already running (e.g. bought on the website between prepare and verify): added on top.
  const id = await makePost(u.name);
  pr = await prepare({ username: u.name, idToken: mint(u.uid), id, productId: 'promote_5' });
  await fsPut('posts/' + id, { author: u.name, audience: 'public', isPromoted: true, promotedUntil: Date.now() + 3600000, targetImpressions: 1000, promotedImpressionsCount: 10, promoteSessionId: 'cs_test_web' });
  tok = await buy(u, pr.body.orderId, 'promote_5');
  r = await verify(mint(u.uid), 'promote_5', tok);
  assert.deepEqual([r.status, r.body.promoted, r.body.extended], [200, true, true]);
  const p = await getDoc('posts/' + id);
  assert.equal(p.targetImpressions, 1250);
  assert.ok(p.promotedUntil > Date.now() + 3600000 + 23 * 3600000);
  // Deleted between prepare and verify: no refunds rule, recorded as Not started, consumed.
  const id2 = await makePost(u.name);
  pr = await prepare({ username: u.name, idToken: mint(u.uid), id: id2, productId: 'promote_25' });
  await fsDel('posts/' + id2);
  tok = await buy(u, pr.body.orderId, 'promote_25');
  r = await verify(mint(u.uid), 'promote_25', tok);
  assert.deepEqual([r.status, r.body.promoted, r.body.reason, r.body.consumed], [200, false, 'not_started', true]);
  assert.equal(await getDoc('posts/' + id2), null, 'deleted post not re-created');
  const bill = await getDoc('users/' + u.name + '/billing/gp_' + sha(tok).slice(0, 40));
  assert.match(bill.note, /Not started: the item was deleted/);
});

t('play promote: a delegate with the promote grant can buy for the owner; the receipt says by @delegate', async () => {
  freshGuard();
  const d = await makeUser('gpp_deleg');
  const ow = await makeUser('gpp_owner');
  await fsPut('users/' + ow.name, { username: ow.name, uid: ow.uid, isPrivate: false, delegateUids: [d.uid], delegateGrants: { [d.uid]: ['promote'] } });
  const id = await makePost(ow.name);
  const pr = await prepare({ username: ow.name, idToken: mint(d.uid), id, productId: 'promote_25' });
  assert.equal(pr.status, 200, JSON.stringify(pr.body));
  const tok = await buy(d, pr.body.orderId, 'promote_25');
  const r = await verify(mint(d.uid), 'promote_25', tok);
  assert.deepEqual([r.status, r.body.promoted], [200, true]);
  const bill = await getDoc('users/' + ow.name + '/billing/gp_' + sha(tok).slice(0, 40));
  assert.equal(bill.delegatedBy, d.name);
  // The owner's own Google account can't present the delegate's purchase.
  const r2 = await verify(mint(ow.uid), 'promote_25', tok);
  assert.equal(r2.status, 403);
});

t('play promote: the patch only adds code (Stripe checkout, webhook and the Play subscription routes are unchanged)', async () => {
  const live = fs.existsSync(LIVE) ? fs.readFileSync(LIVE, 'utf8') : '';
  if (!live) return;
  const built = path.join(os.tmpdir(), 'worker-play-promote-cmp-' + process.pid + '.js');
  execFileSync('python3', [PATCH, LIVE, built]);
  const patched = fs.readFileSync(built, 'utf8');
  for (const fn of ['handleStripeWebhook', 'promoteStartFree', 'handlePlayVerify', 'handlePlayRecheck', 'playApply', 'promoteEligibility', 'promotePlan', 'handleBillingEvent']) {
    const grab = (s) => { const i = s.indexOf('function ' + fn + '('); assert.ok(i > 0, fn); return s.slice(i, s.indexOf('\n}\n', i)); };
    assert.equal(grab(patched), grab(live), fn + ' unchanged');
  }
  const removed = live.split('\n').filter((l) => !patched.includes(l));
  assert.deepEqual(removed.filter((l) => !/play_billing:/.test(l)), [], 'only the /health line changed');
  const grabC = (s) => { const i = s.indexOf('function handlePromoteCheckout('); return s.slice(i, s.indexOf('\n}\n', i)); };
  const added = grabC(patched).split('\n').filter((l) => !grabC(live).includes(l));
  assert.deepEqual(added, ['  if (body.channel === "play") return json({ ok: false, error: "use_play" }, 409, cors);'], 'checkout gets exactly one line');
});
