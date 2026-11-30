'use strict';
// Stripe live-mode prep (to-do #2): tools/stripe-live/patch_worker.py applied to the deployed Worker source
// (version 10d06241). Firestore + Auth emulators only; Stripe is a fake in this file (no network, no real keys,
// every key below is a made-up string with the right prefix).
const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const WDIR = path.resolve(__dirname, '..', '..', '..', 'worker');
const BASE_SHA = 'd42ba10e7a83d2e31b2603f3735d5f3237e900cf501fc50b2056c0595c50d118'; // live misty-frog-0c99 10d06241
const BASE = [process.env.STRIPE_LIVE_BASE, path.join(WDIR, 'worker.live-10d06241.js'), path.resolve(WDIR, '..', 'bizver-sync-deploy', 'worker.decision-sync.js')]
  .find((p) => p && fs.existsSync(p)) || '';
const PATCH = path.resolve(__dirname, '..', '..', 'tools', 'stripe-live', 'patch_worker.py');
const INDEX = path.resolve(__dirname, '..', '..', 'index.html');
const OUT = path.join(os.tmpdir(), 'worker-stripe-live-' + process.pid + '.js');
const PROJECT = 'demo-pixlynote-rules';
const FS = 'http://' + (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085');
const AUTH = 'http://' + (process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099');
const ORIGIN = 'https://bradley-hansen.github.io';
const WHSEC = 'whsec_test_' + crypto.randomBytes(12).toString('hex');
const FAKE = {
  testKey: 'sk_test_FAKE' + crypto.randomBytes(6).toString('hex'),
  liveKey: 'sk_live_FAKE' + crypto.randomBytes(6).toString('hex'),
  livePk: 'pk_live_FAKEpublishable', livePlusBtn: 'buy_btn_LIVEplus', liveBizBtn: 'buy_btn_LIVEbiz',
  livePortal: 'https://billing.stripe.com/p/login/LIVEportal', livePlusPrice: 'price_LIVEplus', liveBizPrice: 'price_LIVEbiz'
};

function build() {
  if (!BASE || !fs.existsSync(PATCH)) return '';
  const sha = crypto.createHash('sha256').update(fs.readFileSync(BASE)).digest('hex');
  if (sha !== BASE_SHA) throw new Error('Base Worker source is not the deployed 10d06241 (sha ' + sha.slice(0, 16) + '); re-verify the patch');
  execFileSync('python3', [PATCH, BASE, OUT, INDEX], { encoding: 'utf8' });
  return OUT;
}
const FILE = build();
const PUB = (() => { // the test-mode public values index.html ships with
  const h = fs.readFileSync(INDEX, 'utf8');
  return { pk: h.match(/id="pixly-stripe-buy-btn"\s+buy-button-id="(buy_btn_\w+)"\s+publishable-key="(pk_test_\w+)"/)[2], plus: h.match(/id="pixly-stripe-buy-btn"\s+buy-button-id="(buy_btn_\w+)"/)[1],
    biz: h.match(/id="pixly-stripe-business-buy-btn"\s+buy-button-id="(buy_btn_\w+)"/)[1], portal: h.match(/(?:const|let) STRIPE_BILLING_PORTAL_URL = '([^']+)'/)[1],
    testPrice: fs.readFileSync(FILE || BASE || INDEX, 'utf8').match(/DEFAULT_PLUS_PRICES = "(price_\w+)"/)?.[1] || '' };
})();

let worker, guard, env, realFetch, stripeCalls, tokens, fakeStripe;

async function loadWorker() {
  const src = fs.readFileSync(FILE, 'utf8').replace(/import\s*\{\s*DurableObject\s*\}\s*from\s*["']cloudflare:workers["'];?/,
    'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }');
  const tmp = path.join(os.tmpdir(), 'worker-stripe-live-' + process.pid + '.mjs');
  fs.writeFileSync(tmp, src);
  return import('file://' + tmp + '?t=' + Date.now());
}
function makeGuard(GuardClass) {
  const db = new DatabaseSync(':memory:');
  const sql = { exec(q, ...args) { const st = db.prepare(q); const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []); return { toArray: () => rows }; } };
  return new GuardClass({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
}
const toVal = (v) => Array.isArray(v) ? { arrayValue: { values: v.map(toVal) } }
  : (v && typeof v === 'object') ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toVal(x)])) } }
  : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : { stringValue: String(v) };
async function fsPut(p, fields) {
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, toVal(v)])) }) });
  assert.ok(r.ok, 'seed ' + p + ' ' + r.status);
}
async function fsGet(p) {
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { headers: { Authorization: 'Bearer owner' } });
  if (r.status === 404) return null;
  const j = await r.json(); const out = {};
  for (const [k, v] of Object.entries(j.fields || {})) out[k] = 'booleanValue' in v ? v.booleanValue : ('stringValue' in v ? v.stringValue : ('integerValue' in v ? Number(v.integerValue) : v));
  return out;
}
async function signUp(email) {
  const r = await realFetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'pw-' + crypto.randomBytes(6).toString('hex'), returnSecureToken: true }) });
  const j = await r.json(); assert.ok(j.idToken, 'auth emulator signUp'); return { idToken: j.idToken, uid: j.localId };
}
async function call(method, p, body, ip) {
  const init = { method, headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': ip || ('203.0.113.' + (1 + Math.floor(Math.random() * 200))) } };
  if (body) init.body = JSON.stringify(body);
  const res = await worker.default.fetch(new Request('https://worker.test' + p, init), env);
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), text };
}
async function webhook(evtObj, type) {
  const raw = JSON.stringify({ id: 'evt_' + crypto.randomBytes(4).toString('hex'), type: type || 'checkout.session.completed', data: { object: evtObj } });
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', env.STRIPE_WEBHOOK_SECRET || WHSEC).update(t + '.' + raw).digest('hex');
  const res = await worker.default.fetch(new Request('https://worker.test/stripe/webhook', { method: 'POST', headers: { 'Stripe-Signature': `t=${t},v1=${sig}`, 'Content-Type': 'application/json' }, body: raw }), env);
  return { status: res.status, body: await res.json() };
}
function liveEnv(over) {
  return Object.assign(env, { STRIPE_MODE: 'live', STRIPE_SECRET_KEY: FAKE.liveKey, STRIPE_WEBHOOK_SECRET: 'whsec_' + crypto.randomBytes(8).toString('hex'),
    PLUS_PRICE_IDS: FAKE.livePlusPrice, BUSINESS_PRICE_IDS: FAKE.liveBizPrice, STRIPE_PUBLISHABLE_KEY: FAKE.livePk,
    STRIPE_PLUS_BUY_BUTTON_ID: FAKE.livePlusBtn, STRIPE_BUSINESS_BUY_BUTTON_ID: FAKE.liveBizBtn, STRIPE_PORTAL_URL: FAKE.livePortal }, over || {});
}
const checkoutBody = (o) => Object.assign({ username: 'alice', kind: 'post', id: 'p1', amount: 25, idToken: tokens.alice.idToken, expect: { durationHours: 72, targetImpressions: 1500 } }, o || {});
const sessionCreates = () => stripeCalls.filter((c) => c.method === 'POST' && c.url.endsWith('/v1/checkout/sessions'));

before(async () => {
  if (!FILE) return;
  realFetch = globalThis.fetch;
  await realFetch(`${FS}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await realFetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('https://api.stripe.com/')) {
      const method = (init && init.method) || 'GET';
      const auth = String((init && init.headers && init.headers.Authorization) || '');
      stripeCalls.push({ url: u.split('?')[0], method, keyMode: /Bearer (sk|rk)_live_/.test(auth) ? 'live' : (/Bearer (sk|rk)_test_/.test(auth) ? 'test' : 'other') });
      if (method === 'POST' && u.endsWith('/v1/checkout/sessions')) {
        const lm = fakeStripe.createLivemode != null ? fakeStripe.createLivemode : env.STRIPE_MODE === 'live';
        return new Response(JSON.stringify({ id: 'cs_' + (lm ? 'live' : 'test') + '_new', url: 'https://checkout.stripe.com/c/pay/cs_new', livemode: lm }), { status: 200 });
      }
      const m = u.match(/\/v1\/checkout\/sessions\/([^?]+)/);
      if (m && method === 'GET') { const s = fakeStripe.sessions[decodeURIComponent(m[1])]; return s ? new Response(JSON.stringify(s), { status: 200 }) : new Response('{}', { status: 404 }); }
      const sm = u.match(/\/v1\/subscriptions\/([^?]+)/);
      if (sm) {
        const sub = fakeStripe.subs[decodeURIComponent(sm[1])];
        if (!sub) return new Response('{}', { status: 404 });
        if (method === 'POST') return new Response(JSON.stringify(Object.assign({}, sub, { cancel_at_period_end: true })), { status: 200 });
        return new Response(JSON.stringify(sub), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }
    return realFetch(url, init);
  };
  worker = await loadWorker();
  tokens = { alice: await signUp('alice-sl@example.test') };
});
beforeEach(async () => {
  if (!FILE) return;
  stripeCalls = [];
  fakeStripe = { sessions: {}, subs: {}, createLivemode: null };
  guard = makeGuard(worker.Guard);
  env = {
    FIRESTORE_BASE: FS, FIREBASE_PROJECT_ID: PROJECT, FIREBASE_API_KEY: 'fake', AUTH_EMULATOR_BASE: AUTH,
    STRIPE_SECRET_KEY: FAKE.testKey, STRIPE_WEBHOOK_SECRET: WHSEC, BUSINESS_PRICE_IDS: 'price_TESTbiz', EMAIL_MODE: 'test', SMS_MODE: 'test',
    GUARD: { idFromName: () => 'global', get: () => guard },
  };
  await realFetch(`${FS}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await fsPut('users/alice', { username: 'alice', uid: tokens.alice.uid, isPrivate: false });
  await fsPut('posts/p1', { id: 'p1', author: 'alice', authorPrivate: false, caption: 'mine' });
});

const t = (name, fn) => test(name, { skip: FILE ? false : 'deployed Worker source not present' }, fn);
const notPromoted = async () => { const d = await fsGet('posts/p1'); assert.ok(!d || d.isPromoted !== true, 'p1 must not be promoted: ' + JSON.stringify(d)); };
const noSecrets = (text) => { for (const s of [FAKE.testKey, FAKE.liveKey, WHSEC, env.STRIPE_WEBHOOK_SECRET]) assert.ok(!s || !text.includes(s), 'a secret leaked into a response'); };

t('stripe-live: the patch input is the deployed Worker and the output keeps no-refunds and drops PROMOTE_ALLOW_LIVE', async () => {
  const src = fs.readFileSync(FILE, 'utf8');
  assert.ok(!/\/v1\/refunds|stripePost\(env, "refunds"|promoteRefund/.test(src), 'no refund path');
  assert.ok(!/PROMOTE_ALLOW_LIVE\s*[!=]==/.test(src), 'PROMOTE_ALLOW_LIVE is not honored any more');
  assert.ok(/promote_unavailable/.test(src), 'checkout guard (no checkout without the webhook secret) kept');
});

t('stripe-live: no STRIPE_MODE + test key = test mode, ready, same health as today; /stripe/config returns the test values index.html ships', async () => {
  const h = await call('GET', '/health');
  assert.strictEqual(h.status, 200);
  assert.strictEqual(h.body.promote, true); assert.strictEqual(h.body.promote_webhook, true);
  assert.strictEqual(h.body.stripe_mode, 'test'); assert.strictEqual(h.body.stripe_ready, true); assert.deepStrictEqual(h.body.stripe_problems, []);
  noSecrets(h.text);
  const c = await call('GET', '/stripe/config');
  assert.deepStrictEqual(c.body, { ok: true, mode: 'test', publishableKey: PUB.pk, plusBuyButtonId: PUB.plus, businessBuyButtonId: PUB.biz, portalUrl: PUB.portal });
  noSecrets(c.text);
});

t('stripe-live: STRIPE_MODE=live with every piece in place = live mode, ready; /stripe/config returns the live public values', async () => {
  liveEnv();
  const h = await call('GET', '/health');
  assert.strictEqual(h.body.stripe_mode, 'live'); assert.strictEqual(h.body.stripe_ready, true); assert.strictEqual(h.body.promote, true);
  noSecrets(h.text);
  const c = await call('GET', '/stripe/config');
  assert.deepStrictEqual(c.body, { ok: true, mode: 'live', publishableKey: FAKE.livePk, plusBuyButtonId: FAKE.livePlusBtn, businessBuyButtonId: FAKE.liveBizBtn, portalUrl: FAKE.livePortal });
});

t('stripe-live: every mismatch or missing piece makes the mode not ready, names the problem, and turns Promote off', async () => {
  const cases = [
    [{}, { STRIPE_SECRET_KEY: FAKE.liveKey }, 'secret_key_mode_mismatch'],                  // live key without the flag
    [{}, { STRIPE_SECRET_KEY: FAKE.liveKey, PROMOTE_ALLOW_LIVE: 'on' }, 'secret_key_mode_mismatch'], // old switch ignored
    [{}, { STRIPE_SECRET_KEY: 'mk_123' }, 'secret_key_unrecognized'],
    [{}, { STRIPE_PUBLISHABLE_KEY: FAKE.livePk }, 'publishable_key_mode_mismatch'],
    [{}, { STRIPE_MODE: 'Live' }, 'stripe_mode_invalid'],
    [{}, { STRIPE_MODE: 'production' }, 'stripe_mode_invalid'],
    [{ live: true }, { STRIPE_SECRET_KEY: FAKE.testKey }, 'secret_key_mode_mismatch'],
    [{ live: true }, { STRIPE_WEBHOOK_SECRET: '' }, 'webhook_secret_missing'],
    [{ live: true }, { PLUS_PRICE_IDS: '' }, 'plus_price_ids_missing'],
    [{ live: true }, { BUSINESS_PRICE_IDS: '' }, 'business_price_ids_missing'],
    [{ live: true }, { PLUS_PRICE_IDS: 'not-a-price' }, 'price_ids_invalid'],
    [{ live: true }, { PLUS_PRICE_IDS: PUB.testPrice }, 'price_ids_are_test'],
    [{ live: true }, { STRIPE_PUBLISHABLE_KEY: PUB.pk }, 'publishable_key_mode_mismatch'],
    [{ live: true }, { STRIPE_PUBLISHABLE_KEY: '' }, 'publishable_key_missing'],
    [{ live: true }, { STRIPE_PLUS_BUY_BUTTON_ID: '' }, 'plus_buy_button_missing'],
    [{ live: true }, { STRIPE_BUSINESS_BUY_BUTTON_ID: 'oops' }, 'business_buy_button_missing'],
    [{ live: true }, { STRIPE_PLUS_BUY_BUTTON_ID: PUB.plus }, 'buy_button_is_test'],
    [{ live: true }, { STRIPE_PORTAL_URL: PUB.portal }, 'portal_url_not_live'],
    [{ live: true }, { STRIPE_PORTAL_URL: '' }, 'portal_url_not_live'],
  ];
  for (const [kind, over, problem] of cases) {
    beforeEnv();
    if (kind.live) liveEnv(over); else Object.assign(env, over);
    const h = await call('GET', '/health');
    assert.strictEqual(h.body.stripe_ready, false, JSON.stringify(over));
    assert.ok(h.body.stripe_problems.includes(problem), problem + ' expected, got ' + JSON.stringify(h.body.stripe_problems));
    assert.strictEqual(h.body.promote, false, 'Promote off: ' + problem);
    noSecrets(h.text);
    const c = await call('GET', '/stripe/config');
    assert.strictEqual(c.body.ok, false); assert.strictEqual(c.body.error, 'stripe_misconfigured');
    assert.ok(!('publishableKey' in c.body) && !('plusBuyButtonId' in c.body), 'no buy buttons offered when misconfigured');
  }
  function beforeEnv() { for (const k of ['STRIPE_MODE', 'PROMOTE_ALLOW_LIVE', 'STRIPE_PUBLISHABLE_KEY', 'STRIPE_PLUS_BUY_BUTTON_ID', 'STRIPE_BUSINESS_BUY_BUTTON_ID', 'STRIPE_PORTAL_URL', 'PLUS_PRICE_IDS']) delete env[k]; env.STRIPE_SECRET_KEY = FAKE.testKey; env.STRIPE_WEBHOOK_SECRET = WHSEC; env.BUSINESS_PRICE_IDS = 'price_TESTbiz'; }
});

t('stripe-live: Promote checkout works in test mode (today) and in a complete live mode, using the matching key', async () => {
  let r = await call('POST', '/promote/checkout', checkoutBody());
  assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.strictEqual(r.body.ok, true); assert.strictEqual(r.body.livemode, false);
  assert.strictEqual(sessionCreates().length, 1); assert.strictEqual(sessionCreates()[0].keyMode, 'test');
  stripeCalls = []; liveEnv(); guard = makeGuard(worker.Guard);
  r = await call('POST', '/promote/checkout', checkoutBody());
  assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.strictEqual(r.body.livemode, true);
  assert.strictEqual(sessionCreates().length, 1); assert.strictEqual(sessionCreates()[0].keyMode, 'live');
});

t('stripe-live FAIL SAFE: a broken live config refuses Promote checkout before Stripe is called; nothing is charged or promoted', async () => {
  for (const over of [{ PLUS_PRICE_IDS: '' }, { STRIPE_SECRET_KEY: FAKE.testKey }, { STRIPE_PORTAL_URL: PUB.portal }, { STRIPE_WEBHOOK_SECRET: '' }]) {
    stripeCalls = []; liveEnv(over); guard = makeGuard(worker.Guard);
    const r = await call('POST', '/promote/checkout', checkoutBody());
    assert.strictEqual(r.status, 503, JSON.stringify(over)); assert.strictEqual(r.body.ok, false);
    assert.ok(['stripe_misconfigured', 'promote_unavailable'].includes(r.body.error), r.body.error);
    assert.ok(!r.body.url, 'no checkout URL'); assert.strictEqual(sessionCreates().length, 0, 'Stripe never called');
    await notPromoted();
  }
  stripeCalls = []; delete env.STRIPE_MODE; env.STRIPE_SECRET_KEY = ''; guard = makeGuard(worker.Guard);
  const r = await call('POST', '/promote/checkout', checkoutBody());
  assert.strictEqual(r.status, 503); assert.strictEqual(r.body.error, 'stripe_not_configured', 'missing key keeps today\'s error');
  assert.strictEqual(sessionCreates().length, 0);
});

t('stripe-live FAIL SAFE: the checkout guard still blocks Promote without the webhook secret in test mode', async () => {
  env.STRIPE_WEBHOOK_SECRET = '';
  const r = await call('POST', '/promote/checkout', checkoutBody());
  assert.strictEqual(r.status, 503); assert.strictEqual(r.body.error, 'promote_unavailable');
  assert.strictEqual(sessionCreates().length, 0);
});

t('stripe-live FAIL SAFE: if Stripe hands back a session from the other mode, the buyer never gets the checkout URL', async () => {
  fakeStripe.createLivemode = true; // test mode Worker, live session
  let r = await call('POST', '/promote/checkout', checkoutBody());
  assert.strictEqual(r.status, 502); assert.strictEqual(r.body.error, 'stripe_mode_mismatch'); assert.ok(!r.body.url);
  liveEnv(); fakeStripe.createLivemode = false; guard = makeGuard(worker.Guard);
  r = await call('POST', '/promote/checkout', checkoutBody());
  assert.strictEqual(r.status, 502); assert.strictEqual(r.body.error, 'stripe_mode_mismatch'); assert.ok(!r.body.url);
  await notPromoted();
});

t('stripe-live: /verify-stripe-session verifies a paid Plus session from the matching mode only; live mode has no test price default', async () => {
  const sess = (id, livemode, price) => ({ id, object: 'checkout.session', livemode, status: 'complete', payment_status: 'paid', mode: 'payment', client_reference_id: 'alice', line_items: { data: [{ price: { id: price } }] } });
  fakeStripe.sessions = { cs_test_okSession01: sess('cs_test_okSession01', false, PUB.testPrice), cs_live_xSession0001: sess('cs_live_xSession0001', true, PUB.testPrice) };
  let r = await call('GET', '/verify-stripe-session?session_id=cs_test_okSession01');
  assert.strictEqual(r.body.verified, true, 'test mode, test session, test Plus price: verified (as today)');
  r = await call('GET', '/verify-stripe-session?session_id=cs_live_xSession0001');
  assert.strictEqual(r.body.verified, false); assert.strictEqual(r.body.error, 'stripe_mode_mismatch');
  liveEnv();
  fakeStripe.sessions = { cs_live_okSession001: sess('cs_live_okSession001', true, FAKE.livePlusPrice), cs_live_testpriceSess01: sess('cs_live_testpriceSess01', true, PUB.testPrice), cs_test_okSession01: sess('cs_test_okSession01', false, FAKE.livePlusPrice) };
  r = await call('GET', '/verify-stripe-session?session_id=cs_live_okSession001');
  assert.strictEqual(r.body.verified, true); assert.strictEqual(r.body.livemode, true);
  r = await call('GET', '/verify-stripe-session?session_id=cs_live_testpriceSess01');
  assert.strictEqual(r.body.verified, false, 'the test Plus price never counts in live mode');
  r = await call('GET', '/verify-stripe-session?session_id=cs_test_okSession01');
  assert.strictEqual(r.body.verified, false); assert.strictEqual(r.body.error, 'stripe_mode_mismatch');
});

t('stripe-live FAIL SAFE: a broken config refuses verify and sync before Stripe is called and writes nothing', async () => {
  liveEnv({ BUSINESS_PRICE_IDS: '' });
  const v = await call('GET', '/verify-stripe-session?session_id=cs_live_abcSession001');
  assert.strictEqual(v.status, 503); assert.strictEqual(v.body.verified, false); assert.strictEqual(v.body.error, 'stripe_misconfigured');
  const s = await call('POST', '/sync-subscription', { username: 'alice', session_id: 'cs_live_abcSession001', action: 'activate' });
  assert.strictEqual(s.status, 503); assert.strictEqual(s.body.ok, false); assert.strictEqual(s.body.error, 'stripe_misconfigured');
  assert.strictEqual(stripeCalls.length, 0, 'Stripe never called');
  const u = await fsGet('users/alice');
  assert.ok(u.isPlus !== true && u.isBusinessPlus !== true, 'no membership written');
});

t('stripe-live: cancel at period end works for a matching-mode subscription and refuses the other mode without touching it', async () => {
  const sub = (id, livemode) => ({ id, object: 'subscription', livemode, status: 'active', metadata: { username: 'alice' }, current_period_end: 1900000000 });
  fakeStripe.subs = { sub_testA: sub('sub_testA', false), sub_liveA: sub('sub_liveA', true) };
  let r = await call('POST', '/cancel-subscription-at-period-end', { username: 'alice', subscription_id: 'sub_testA' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.strictEqual(r.body.cancel_at_period_end, true); assert.strictEqual(r.body.livemode, false);
  stripeCalls = [];
  r = await call('POST', '/cancel-subscription-at-period-end', { username: 'alice', subscription_id: 'sub_liveA' });
  assert.strictEqual(r.status, 403); assert.strictEqual(r.body.error, 'live_mode_forbidden', 'test mode keeps today\'s error');
  assert.ok(!stripeCalls.some((c) => c.method === 'POST'), 'the live subscription was not changed');
  liveEnv(); stripeCalls = [];
  r = await call('POST', '/cancel-subscription-at-period-end', { username: 'alice', subscription_id: 'sub_testA' });
  assert.strictEqual(r.status, 403); assert.strictEqual(r.body.error, 'test_mode_forbidden');
  assert.ok(!stripeCalls.some((c) => c.method === 'POST'));
  r = await call('POST', '/cancel-subscription-at-period-end', { username: 'alice', subscription_id: 'sub_liveA' });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.livemode, true);
  liveEnv({ PLUS_PRICE_IDS: '' }); stripeCalls = [];
  r = await call('POST', '/cancel-subscription-at-period-end', { username: 'alice', subscription_id: 'sub_liveA' });
  assert.strictEqual(r.status, 503); assert.strictEqual(r.body.error, 'stripe_misconfigured'); assert.strictEqual(stripeCalls.length, 0);
});

t('stripe-live: webhooks apply only same-mode events; a broken config answers 503 so Stripe retries later and nothing is written', async () => {
  const paid = (livemode) => ({ id: 'cs_' + (livemode ? 'live' : 'test') + '_' + crypto.randomBytes(3).toString('hex'), object: 'checkout.session', mode: 'payment', livemode,
    payment_status: 'paid', amount_total: 2500, currency: 'usd', client_reference_id: 'alice', payment_intent: 'pi_x',
    metadata: { purpose: 'promote', username: 'alice', kind: 'post', postId: 'p1', amount: '25', durationHours: '72', targetImpressions: '1500', tier: 'explore', ctaLabel: '', ctaUrl: '' } });
  let r = await webhook(paid(true)); // live event, test-mode Worker
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.ignored, 'livemode'); await notPromoted();
  liveEnv();
  r = await webhook(paid(false)); // test event, live-mode Worker
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.ignored, 'livemode'); await notPromoted();
  liveEnv({ PLUS_PRICE_IDS: '' });
  r = await webhook(paid(true));
  assert.strictEqual(r.status, 503); assert.strictEqual(r.body.error, 'stripe_misconfigured'); await notPromoted();
  liveEnv();
  r = await webhook(paid(true));
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const p = await fsGet('posts/p1');
  assert.strictEqual(p.isPromoted, true, 'a live paid event in a complete live mode promotes');
});

t('stripe-live: the Legacy Terms Day-30 cancel uses the same mode gate (source check; the cron is not run here)', async () => {
  const src = fs.readFileSync(FILE, 'utf8');
  const fn = src.slice(src.indexOf('async function ltCancelAtPeriodEnd'), src.indexOf('async function ltPurgeAccount'));
  assert.ok(/stripeMode\(env\)/.test(fn) && /stripeConfigError/.test(fn), 'refuses when the mode is not ready');
  assert.ok(/stripeObjectModeOk\(env, s\)/.test(fn) && /stripe_livemode_refused/.test(fn), 'refuses other-mode subscriptions; test mode keeps today\'s error');
  assert.ok(/cancel_at_period_end=true/.test(fn) && !/refund/i.test(fn), 'cancel at period end only, no refund');
});
