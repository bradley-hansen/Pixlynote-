'use strict';

/**
 * Google Play Billing (Android 1.0.8): POST /play/verify-subscription and POST /play/recheck.
 *
 * Builds the Worker from the live copy + tools/play-billing/patch_worker.py (or uses WORKER_PLAY_FILE) and runs it
 * against the Firestore emulator. Google is mocked: Firebase ID tokens are real RS256 JWTs signed by a test key the
 * mocked key list publishes; the Android Publisher API (subscriptionsv2.get + :acknowledge) answers from `play`.
 * Checks: nothing is granted without Google's answer, the account and product/base plan must match, a token can't
 * move to another account, an inactive token never turns off a Stripe membership, and acknowledge happens only after
 * the server-side write.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const LIVE = process.env.WORKER_PLAY_LIVE || path.resolve(REPO, '..', 'apk-108-notes', 'worker.live-a6119f9c.js');
const PATCH = path.join(REPO, 'tools', 'play-billing', 'patch_worker.py');
const PROJECT = 'demo-pixlynote-rules';
const FS = 'http://' + (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085');
const ORIGIN = 'https://pixlynote.com';
const JWKS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const PLAY = 'https://play.test';
const PKG = 'com.pixlynote.app';

const haveWorker = !!process.env.WORKER_PLAY_FILE || fs.existsSync(LIVE);
let mod, env;
const realFetch = globalThis.fetch;
const sa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const signer = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const accounts = {};
const play = {};          // token -> subscriptionsv2 resource (or { __status: n })
const acks = [];          // { productId, token, userDocAtAck }
let ackStatus = 200;
let playCalls = 0;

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
  if (u.startsWith(PLAY + '/androidpublisher/v3/applications/' + PKG + '/purchases/subscriptionsv2/tokens/')) {
    playCalls++;
    const tok = decodeURIComponent(u.split('/tokens/')[1]);
    const r = play[tok];
    if (!r) return new Response('{"error":{"code":404}}', { status: 404 });
    if (r.__status) return new Response('{}', { status: r.__status });
    return new Response(JSON.stringify(r), { status: 200 });
  }
  const ackM = u.match(/\/purchases\/subscriptions\/([^/]+)\/tokens\/(.+):acknowledge$/);
  if (u.startsWith(PLAY) && ackM) {
    const tok = decodeURIComponent(ackM[2]);
    const owner = play[tok] && play[tok].__owner;
    const doc = owner ? await getDoc('users/' + owner) : null;
    acks.push({ productId: decodeURIComponent(ackM[1]), token: tok, userDocAtAck: doc });
    if (ackStatus === 200 && play[tok]) play[tok].acknowledgementState = 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED';
    return new Response('{}', { status: ackStatus });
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
  : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : { stringValue: String(v) };
const fromVal = (v) => !v ? undefined : 'booleanValue' in v ? v.booleanValue : 'integerValue' in v ? Number(v.integerValue) : 'stringValue' in v ? v.stringValue : 'doubleValue' in v ? v.doubleValue : 'nullValue' in v ? null : v;
async function fsPut(p, fields) {
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, toVal(v)])) }) });
  assert.ok(r.ok, 'seed ' + p);
}
async function getDoc(p) {
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { headers: { Authorization: 'Bearer owner' } });
  if (r.status === 404) return null;
  const d = await r.json();
  return Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, fromVal(v)]));
}
let seq = 0;
async function makeUser(name, extra) {
  const uid = 'uid-play-' + name;
  accounts[uid] = { localId: uid, email: name + '@users.pixlynote.app', validSince: String(now() - 86400 * 30) };
  await fsPut('users/' + name, Object.assign({ username: name, uid, isPrivate: false }, extra || {}));
  await fsPut('uidIndex/' + uid, { username: name });
  return uid;
}
function sub(o) {
  const expiry = new Date(Date.now() + (o.expiresInMs != null ? o.expiresInMs : 30 * 86400000)).toISOString();
  return {
    kind: 'androidpublisher#subscriptionPurchaseV2',
    subscriptionState: o.state || 'SUBSCRIPTION_STATE_ACTIVE',
    acknowledgementState: o.acked ? 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED' : 'ACKNOWLEDGEMENT_STATE_PENDING',
    latestOrderId: 'GPA.1234-' + (++seq),
    externalAccountIdentifiers: o.noAccount ? {} : { obfuscatedExternalAccountId: sha(o.forUid) },
    testPurchase: o.test ? {} : undefined,
    lineItems: [{ productId: o.productId || 'pixlynote_plus', expiryTime: expiry, autoRenewingPlan: { autoRenewEnabled: o.autoRenew !== false }, offerDetails: { basePlanId: o.basePlanId || 'plus-monthly' } }],
    __owner: o.owner
  };
}
function token() { return 'play-token-' + crypto.randomBytes(16).toString('hex'); }
function freshGuard() {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const sql = { exec(q, ...args) { const st = db.prepare(q); const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []); return { toArray: () => rows }; } };
  const g = new mod.Guard({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
  env.GUARD = { idFromName: () => 'global', get: () => g };
}
async function post(p, body, origin) {
  const headers = { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.' + (1 + (seq++ % 200)) };
  if (origin !== null) headers.Origin = origin || ORIGIN;
  const req = new Request('https://worker.test' + p, { method: 'POST', headers, body: JSON.stringify(body) });
  const res = await mod.default.fetch(req, env);
  return { status: res.status, body: await res.json() };
}
const verify = (username, idToken, productId, purchaseToken) => post('/play/verify-subscription', { username, idToken, productId, purchaseToken });

before(async () => {
  if (!haveWorker) return;
  let src = process.env.WORKER_PLAY_FILE;
  if (!src) {
    src = path.join(os.tmpdir(), 'worker-play-built-' + process.pid + '.js');
    execFileSync('python3', [PATCH, LIVE, src]);
  }
  const out = path.join(os.tmpdir(), 'worker-play-' + process.pid + '.mjs');
  fs.writeFileSync(out, fs.readFileSync(src, 'utf8').replace(/import\s*\{\s*DurableObject\s*\}\s*from\s*["']cloudflare:workers["'];?/, 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }'));
  mod = await import('file://' + out);
  const pem = sa.privateKey.export({ type: 'pkcs8', format: 'pem' });
  env = {
    FIRESTORE_BASE: FS, FIREBASE_PROJECT_ID: PROJECT, FIREBASE_API_KEY: 'AIza-test',
    FIREBASE_SA_JSON: JSON.stringify({ client_email: 'worker@pixlynote.test', private_key: pem }),
    PLAY_SA_JSON: JSON.stringify({ client_email: 'play@pixlynote.test', private_key: pem }),
    PLAY_API_BASE: PLAY,
  };
  freshGuard();
});
after(() => { globalThis.fetch = realFetch; });

const t = (name, fn) => test(name, { skip: haveWorker ? false : 'live Worker copy not found (set WORKER_PLAY_FILE)' }, fn);

t('play: without PLAY_SA_JSON the route is 503 play_unavailable and nothing is written; /health reports play_billing', async () => {
  freshGuard();
  const uid = await makeUser('play_nosa');
  const tok = token(); play[tok] = sub({ forUid: uid, owner: 'play_nosa' });
  const saved = env.PLAY_SA_JSON; delete env.PLAY_SA_JSON;
  try {
    const r = await verify('play_nosa', mint(uid), 'pixlynote_plus', tok);
    assert.equal(r.status, 503); assert.equal(r.body.error, 'play_unavailable');
    const h = await mod.default.fetch(new Request('https://worker.test/health'), env);
    assert.equal((await h.json()).play_billing, false);
  } finally { env.PLAY_SA_JSON = saved; }
  const h2 = await mod.default.fetch(new Request('https://worker.test/health'), env);
  assert.equal((await h2.json()).play_billing, true);
  assert.equal((await getDoc('users/play_nosa')).isPlus, undefined);
});

t('play: sign-in, ownership, origin and input checks come before Google is asked', async () => {
  freshGuard();
  const uid = await makeUser('play_auth');
  const other = await makeUser('play_auth_other');
  const tok = token(); play[tok] = sub({ forUid: uid, owner: 'play_auth' });
  const before = playCalls;
  let r = await verify('play_auth', '', 'pixlynote_plus', tok);
  assert.equal(r.status, 401); assert.equal(r.body.error, 'sign_in_required');
  r = await verify('play_auth', 'x'.repeat(50), 'pixlynote_plus', tok);
  assert.equal(r.status, 401);
  r = await verify('play_auth', mint(other), 'pixlynote_plus', tok);
  assert.equal(r.status, 403); assert.equal(r.body.error, 'not_owner');
  r = await verify('play_auth', mint(uid), 'pixlynote_gold', tok);
  assert.equal(r.status, 400); assert.equal(r.body.error, 'unknown_product');
  r = await verify('play_auth', mint(uid), 'pixlynote_plus', 'short');
  assert.equal(r.status, 400); assert.equal(r.body.error, 'invalid_purchase_token');
  r = await post('/play/verify-subscription', { username: 'play_auth', idToken: mint(uid), productId: 'pixlynote_plus', purchaseToken: tok }, 'https://evil.example');
  assert.equal(r.status, 403); assert.equal(r.body.error, 'origin_not_allowed');
  r = await post('/play/verify-subscription', { username: 'play_auth', idToken: mint(uid), productId: 'pixlynote_plus', purchaseToken: tok, isPlus: true, subscribed: true }, null);
  assert.equal(r.status, 403, 'no Origin');
  assert.equal(playCalls, before, 'Google was never asked');
  assert.equal((await getDoc('users/play_auth')).isPlus, undefined, 'nothing granted');
});

t('play: an active Plus purchase for this account turns Plus on server-side, then acknowledges (after the write)', async () => {
  freshGuard();
  const uid = await makeUser('play_plus');
  const tok = token(); play[tok] = sub({ forUid: uid, owner: 'play_plus' });
  const r = await verify('play_plus', mint(uid), 'pixlynote_plus', tok);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.ok, r.body.applied, r.body.active, r.body.plan, r.body.acknowledged], [true, true, true, 'plus', true]);
  const u = await getDoc('users/play_plus');
  assert.deepEqual([u.isPlus, u.isVerified, u.subscriptionStatus], [true, true, 'active']);
  assert.ok(u.plusExpiresAt > Date.now());
  const ack = acks.filter((a) => a.token === tok);
  assert.equal(ack.length, 1, 'acknowledged once');
  assert.equal(ack[0].productId, 'pixlynote_plus');
  assert.equal(ack[0].userDocAtAck.isPlus, true, 'Plus was saved before the acknowledge call');
  const link = await getDoc('playPurchases/' + sha(tok));
  assert.deepEqual([link.username, link.uid, link.productId, link.plan], ['play_plus', uid, 'pixlynote_plus', 'plus']);
  // Same token again (restore): still fine, no second acknowledge.
  const again = await verify('play_plus', mint(uid), 'pixlynote_plus', tok);
  assert.equal(again.status, 200); assert.equal(again.body.active, true);
  assert.equal(acks.filter((a) => a.token === tok).length, 1, 'already acknowledged: not acknowledged again');
});

t('play: Business Plus purchase turns Business Plus on (not Plus)', async () => {
  freshGuard();
  const uid = await makeUser('play_biz', { accountType: 'business' });
  const tok = token(); play[tok] = sub({ forUid: uid, owner: 'play_biz', productId: 'pixlynote_business_plus', basePlanId: 'business-plus-monthly' });
  const r = await verify('play_biz', mint(uid), 'pixlynote_business_plus', tok);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.plan, 'business');
  const u = await getDoc('users/play_biz');
  assert.equal(u.isBusinessPlus, true);
  assert.equal(u.isPlus, undefined);
  assert.ok(u.businessPlusExpiresAt > Date.now());
});

t('play: wrong account, wrong product, wrong base plan, unknown token and Google errors grant nothing and never acknowledge', async () => {
  freshGuard();
  const uid = await makeUser('play_bad');
  const other = await makeUser('play_bad_other');
  const cases = [
    ['account_mismatch', 403, sub({ forUid: other, owner: 'play_bad' }), 'pixlynote_plus'],
    ['account_mismatch', 403, sub({ forUid: uid, owner: 'play_bad', noAccount: true }), 'pixlynote_plus'],
    ['product_mismatch', 422, sub({ forUid: uid, owner: 'play_bad', productId: 'pixlynote_business_plus', basePlanId: 'business-plus-monthly' }), 'pixlynote_plus'],
    ['base_plan_mismatch', 422, sub({ forUid: uid, owner: 'play_bad', basePlanId: 'plus-weekly-cheap' }), 'pixlynote_plus'],
    ['play_permission_denied', 503, { __status: 403 }, 'pixlynote_plus'],
    ['play_error', 502, { __status: 500 }, 'pixlynote_plus'],
  ];
  for (const [err, status, resource, productId] of cases) {
    const tok = token(); play[tok] = resource;
    const r = await verify('play_bad', mint(uid), productId, tok);
    assert.equal(r.status, status, err + ' ' + JSON.stringify(r.body));
    assert.equal(r.body.error, err);
    assert.equal(acks.filter((a) => a.token === tok).length, 0, err + ': not acknowledged');
  }
  const r = await verify('play_bad', mint(uid), 'pixlynote_plus', token());
  assert.equal(r.status, 404); assert.equal(r.body.error, 'invalid_purchase_token');
  const u = await getDoc('users/play_bad');
  assert.equal(u.isPlus, undefined, 'never granted');
});

t('play: a token already linked to one account cannot be claimed by another', async () => {
  freshGuard();
  const a = await makeUser('play_link_a');
  const b = await makeUser('play_link_b');
  const tok = token(); play[tok] = sub({ forUid: a, owner: 'play_link_a' });
  assert.equal((await verify('play_link_a', mint(a), 'pixlynote_plus', tok)).status, 200);
  play[tok].externalAccountIdentifiers = { obfuscatedExternalAccountId: sha(b) }; // even if Google said b
  const r = await verify('play_link_b', mint(b), 'pixlynote_plus', tok);
  assert.equal(r.status, 403); assert.equal(r.body.error, 'account_mismatch');
  assert.equal((await getDoc('users/play_link_b')).isPlus, undefined);
});

t('play: pending payment grants nothing yet; expired/on-hold token never turns off a Stripe membership', async () => {
  freshGuard();
  const uid = await makeUser('play_stripe', { isPlus: true, isVerified: true, subscriptionStatus: 'active', stripeSessionId: 'cs_test_STRIPEOWNED01' });
  const p = token(); play[p] = sub({ forUid: uid, owner: 'play_stripe', state: 'SUBSCRIPTION_STATE_PENDING' });
  let r = await verify('play_stripe', mint(uid), 'pixlynote_plus', p);
  assert.deepEqual([r.status, r.body.applied, r.body.pending], [200, false, true]);
  const e = token(); play[e] = sub({ forUid: uid, owner: 'play_stripe', state: 'SUBSCRIPTION_STATE_EXPIRED', expiresInMs: -86400000 });
  r = await verify('play_stripe', mint(uid), 'pixlynote_plus', e);
  assert.deepEqual([r.status, r.body.applied, r.body.active], [200, false, false]);
  const u = await getDoc('users/play_stripe');
  assert.deepEqual([u.isPlus, u.subscriptionStatus], [true, 'active'], 'Stripe Plus untouched');
  assert.equal(acks.filter((a) => a.token === p || a.token === e).length, 0);
});

t('play: canceled-but-paid keeps Plus until expiry; /play/recheck turns a Play-granted Plus off once Google says expired', async () => {
  freshGuard();
  const uid = await makeUser('play_cancel');
  const tok = token(); play[tok] = sub({ forUid: uid, owner: 'play_cancel', state: 'SUBSCRIPTION_STATE_CANCELED', autoRenew: false });
  let r = await verify('play_cancel', mint(uid), 'pixlynote_plus', tok);
  assert.equal(r.body.active, true);
  assert.equal((await getDoc('users/play_cancel')).subscriptionStatus, 'cancel_at_period_end');
  play[tok].subscriptionState = 'SUBSCRIPTION_STATE_EXPIRED';
  play[tok].lineItems[0].expiryTime = new Date(Date.now() - 1000).toISOString();
  // recheck: no token from the client, owner-only
  const other = await makeUser('play_cancel_other');
  r = await post('/play/recheck', { username: 'play_cancel', idToken: mint(other) });
  assert.equal(r.status, 403);
  r = await post('/play/recheck', { username: 'play_cancel', idToken: mint(uid) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.checked, 1);
  assert.equal(r.body.results[0].active, false);
  const u = await getDoc('users/play_cancel');
  assert.deepEqual([u.isPlus, u.isVerified, u.subscriptionStatus], [false, false, 'inactive']);
  // After that the entitlement no longer points at the token: nothing left to recheck.
  r = await post('/play/recheck', { username: 'play_cancel', idToken: mint(uid) });
  assert.equal(r.body.checked, 0);
});

t('play: if Google refuses the acknowledge, Plus is saved and the app is told acknowledged:false (it acknowledges as fallback)', async () => {
  freshGuard();
  const uid = await makeUser('play_ackfail');
  const tok = token(); play[tok] = sub({ forUid: uid, owner: 'play_ackfail' });
  ackStatus = 500;
  try {
    const r = await verify('play_ackfail', mint(uid), 'pixlynote_plus', tok);
    assert.deepEqual([r.status, r.body.applied, r.body.active, r.body.acknowledged], [200, true, true, false]);
  } finally { ackStatus = 200; }
});

t('stripe: the existing Stripe routes are unchanged by the Play patch', async () => {
  const live = fs.existsSync(LIVE) ? fs.readFileSync(LIVE, 'utf8') : '';
  if (!live) return;
  const built = path.join(os.tmpdir(), 'worker-play-cmp-' + process.pid + '.js');
  execFileSync('python3', [PATCH, LIVE, built]);
  const patched = fs.readFileSync(built, 'utf8');
  for (const fn of ['verifyStripeSession', 'handleSyncSubscription', 'handleCancelSubscription', 'handleStripeWebhook', 'plusFieldsFromSession']) {
    const grab = (s) => { const i = s.indexOf('function ' + fn + '('); assert.ok(i > 0, fn); return s.slice(i, s.indexOf('\n}\n', i)); };
    assert.equal(grab(patched), grab(live), fn + ' unchanged');
  }
  const removed = live.split('\n').filter((l) => !patched.includes(l));
  assert.deepEqual(removed.filter((l) => !/sync_subscription:/.test(l)), [], 'only the /health line changed');
});
