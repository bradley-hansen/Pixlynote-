'use strict';
// Bug Nov 30 (2FA view stuck on "log out and log in again" right after a fresh password login, every account):
// the Worker checked the ID token with accounts:lookup?key=<public web key>, but that key only accepts requests from the
// site's own pages, so Google answered 403 API_KEY_HTTP_REFERRER_BLOCKED to the Worker and every caller looked logged out.
// The Worker now checks Firebase ID tokens itself (Google securetoken keys, aud/iss/exp/iat/auth_time/sub) and reads the
// account with the service account. This file runs the production path (no AUTH_EMULATOR_BASE) against the local
// Firestore emulator only: Google's key list, the OAuth token and the admin account lookup are local fakes, and the keyed
// lookup answers exactly what production answers (403 referrer blocked). Nothing here touches production.
const { test, before } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const REPO = path.resolve(__dirname, '..', '..');
const WDIR = path.resolve(REPO, '..', 'worker');
const BASE = process.env.TWOFA_BASE || [path.join(WDIR, 'worker.live-10d06241.js'), path.resolve(REPO, '..', 'bizver-sync-deploy', 'worker.decision-sync.js')].find((p) => fs.existsSync(p)) || '';
const BUILT = process.env.TWOFA_SESSION_BUILT || ''; // optional: test an already built Worker (the deploy payload)
const PROJECT = 'demo-pixlynote-rules';
const FS = 'http://' + (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085');
const ORIGIN = 'https://pixlynote.com';
const JWKS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let mod, env;
const realFetch = globalThis.fetch;
const sa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const signers = {}; // kid -> private key
const published = new Set(); // kids in Google's key list right now
const accounts = {}; // uid -> admin lookup record
const calls = { jwks: 0, keyed: 0, admin: 0, stripe: 0 };
let jwksDown = false, adminDown = false;
function addKey(kid, publish) {
  const k = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  signers[kid] = k; if (publish !== false) published.add(kid);
}
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u === JWKS) {
    calls.jwks++;
    if (jwksDown) return new Response('{"error":"down"}', { status: 503 });
    const keys = [...published].map((kid) => ({ ...signers[kid].publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' }));
    return new Response(JSON.stringify({ keys }), { status: 200, headers: { 'Cache-Control': 'public, max-age=18000' } });
  }
  if (u === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'owner', expires_in: 3600 }), { status: 200 });
  if (u.startsWith('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=')) {
    calls.keyed++; // what production answers to a server-side call with the site's web key
    return new Response(JSON.stringify({ error: { code: 403, message: 'Requests from referer <empty> are blocked.', status: 'PERMISSION_DENIED', details: [{ reason: 'API_KEY_HTTP_REFERRER_BLOCKED' }] } }), { status: 403 });
  }
  if (u === `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`) {
    calls.admin++;
    if (adminDown) return new Response('{"error":"down"}', { status: 503 });
    const ids = JSON.parse(opts.body).localId || [];
    const users = ids.map((id) => accounts[id]).filter(Boolean);
    return new Response(JSON.stringify(users.length ? { users } : {}), { status: 200 });
  }
  if (u.startsWith('https://api.stripe.com/')) {
    calls.stripe++;
    return new Response(JSON.stringify({ id: 'cs_test_sess', url: 'https://checkout.stripe.com/c/pay/cs_test_sess', livemode: false }), { status: 200 });
  }
  if (u.startsWith('https://')) throw new Error('unexpected network call in test: ' + u.split('?')[0]);
  return realFetch(url, opts);
};

const now = () => Math.floor(Date.now() / 1000);
function mint(uid, o) {
  o = o || {};
  const kid = o.kid || 'k1';
  const t = now();
  const head = { alg: o.alg || 'RS256', kid, typ: 'JWT' };
  const body = Object.assign({ iss: 'https://securetoken.google.com/' + PROJECT, aud: PROJECT, auth_time: t, user_id: uid, sub: uid, iat: t, exp: t + 3600, firebase: { identities: {}, sign_in_provider: 'password' } }, o.claims || {});
  for (const k of o.drop || []) delete body[k];
  const enc = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
  const signing = enc(head) + '.' + enc(body);
  if (o.alg === 'none') return signing + '.';
  let sig = crypto.sign('sha256', Buffer.from(signing), (o.signWith || signers[kid]).privateKey);
  if (o.badSig) { sig = Buffer.from(sig); sig[sig.length - 1] ^= 1; }
  return signing + '.' + sig.toString('base64url');
}
function freshGuard() {
  const db = new DatabaseSync(':memory:');
  const sql = { exec(q, ...args) { const st = db.prepare(q); const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []); return { toArray: () => rows }; } };
  const g = new mod.Guard({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
  env.GUARD = { idFromName: () => 'global', get: () => g };
}
async function call(p, body) {
  const req = new Request('https://worker.test' + p, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' }, body: JSON.stringify(body || {}) });
  const res = await mod.default.fetch(req, env);
  return { status: res.status, body: await res.json() };
}
async function fsPut(p, fields) {
  const body = { fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === 'boolean' ? { booleanValue: v } : { stringValue: String(v) }])) };
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(r.ok, 'seed ' + p);
}
async function makeUser(name, extra) {
  const uid = 'uid-' + name;
  accounts[uid] = Object.assign({ localId: uid, email: name + '@users.pixlynote.app', validSince: String(now() - 86400 * 30) }, extra || {});
  await fsPut('users/' + name, { username: name, uid, isPrivate: false });
  await fsPut('uidIndex/' + uid, { username: name });
  return uid;
}
const isStatusOk = (r) => r.status === 200 && r.body.ok === true && typeof r.body.totp === 'boolean' && Array.isArray(r.body.passkeys);

before(async () => {
  let out = BUILT;
  if (!out) {
    assert.ok(BASE, 'deployed Worker source available');
    out = path.join(os.tmpdir(), 'worker-twofa-session-src-' + process.pid + '.mjs');
    execFileSync('python3', [path.join(REPO, 'tools', 'twofa', 'patch_worker.py'), BASE, out]);
  }
  const OUT = path.join(os.tmpdir(), 'worker-twofa-session-' + process.pid + '.mjs');
  fs.writeFileSync(OUT, fs.readFileSync(out, 'utf8').replace(/import\s*\{\s*DurableObject\s*\}\s*from\s*["']cloudflare:workers["'];?/, 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }'));
  mod = await import('file://' + OUT);
  await realFetch(`${FS}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  const saJson = JSON.stringify({ client_email: 'worker@pixlynote.test', private_key: sa.privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  // Production shape: no AUTH_EMULATOR_BASE. The web key is set (as in production) and must not be what decides.
  env = { FIRESTORE_BASE: FS, FIREBASE_PROJECT_ID: PROJECT, FIREBASE_API_KEY: 'AIza-test-web-key-referrer-restricted', FIREBASE_SA_JSON: saJson, PASSKEY_RP_ID: 'pixlynote.com', PASSKEY_ORIGINS: 'https://pixlynote.com,https://www.pixlynote.com' };
  addKey('k1');
  freshGuard();
});

test('2FA session (production path): a fresh password login gets its real status, without the referrer-restricted web key', async () => {
  const uid = await makeUser('sess_fresh');
  const before = calls.keyed;
  const r = await call('/2fa/status', { idToken: mint(uid) });
  assert.ok(isStatusOk(r), 'fresh login: status ok ' + JSON.stringify(r));
  assert.equal(r.body.totp, false); assert.deepEqual(r.body.passkeys, []); assert.equal(r.body.sessionVerified, false);
  assert.equal(calls.keyed, before, 'the 2FA routes no longer depend on accounts:lookup?key= (403 from a server)');
  // Turn on can start (setup) with the same fresh login.
  const s = await call('/2fa/setup', { idToken: mint(uid) });
  assert.equal(s.status, 200, JSON.stringify(s.body)); assert.ok(s.body.ok && s.body.secret && s.body.otpauth, 'setup returns a secret');
});

test('2FA session: an older login that is still signed in works too (no recent-login requirement; the ID token just has to be valid)', async () => {
  const uid = await makeUser('sess_old');
  const t = now();
  const r = await call('/2fa/status', { idToken: mint(uid, { claims: { auth_time: t - 86400 * 20, iat: t - 3000, exp: t + 600 } }) });
  assert.ok(isStatusOk(r), 'persisted session: ok ' + JSON.stringify(r));
});

test('2FA session: a verified two-factor session keeps its pxmfa/pxtfa claims', async () => {
  const uid = await makeUser('sess_mfa');
  const r = await call('/2fa/status', { idToken: mint(uid, { claims: { pxmfa: true, pxtfa: true } }) });
  assert.ok(isStatusOk(r)); assert.equal(r.body.sessionVerified, true);
});

test('2FA session: expired, forged, wrong-project, unsigned, malformed or anonymous tokens get 401 (the clear "log in again" message), never ok', async () => {
  const uid = await makeUser('sess_bad');
  const t = now();
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const cases = {
    expired: mint(uid, { claims: { iat: t - 7200, exp: t - 3600 } }),
    'expired by 1s': mint(uid, { claims: { iat: t - 3601, exp: t - 1 } }),
    'bad signature': mint(uid, { badSig: true }),
    'signed by another key': mint(uid, { signWith: other }),
    'unknown key id': mint(uid, { kid: 'nope', signWith: other }),
    'alg none': mint(uid, { alg: 'none' }),
    'wrong audience': mint(uid, { claims: { aud: 'some-other-project' } }),
    'wrong issuer': mint(uid, { claims: { iss: 'https://securetoken.google.com/some-other-project' } }),
    'no sub': mint(uid, { drop: ['sub'] }),
    'no auth_time': mint(uid, { drop: ['auth_time'] }),
    'issued in the future': mint(uid, { claims: { iat: t + 3600, exp: t + 7200 } }),
    'auth_time in the future': mint(uid, { claims: { auth_time: t + 3600 } }),
    'unknown account': mint('uid-nobody'),
    anonymous: mint(uid, { claims: { firebase: { sign_in_provider: 'anonymous', identities: {} } } }),
    garbage: 'not-a-token-at-all-xxxxxxxxxxxxxxxx',
    empty: ''
  };
  for (const [label, idToken] of Object.entries(cases)) {
    for (const p of ['/2fa/status', '/2fa/setup', '/passkey/register/options']) {
      const r = await call(p, { idToken });
      assert.equal(r.status, 401, label + ' ' + p + ': 401 ' + JSON.stringify(r.body));
      assert.equal(r.body.ok, false); assert.equal(r.body.error, 'unauthorized');
    }
  }
});

test('2FA session: a disabled account or a token from before a revoke (password reset) is refused', async () => {
  const d = await makeUser('sess_disabled', { disabled: true });
  assert.equal((await call('/2fa/status', { idToken: mint(d) })).status, 401, 'disabled account');
  const t = now();
  const v = await makeUser('sess_revoked', { validSince: String(t - 60) });
  assert.equal((await call('/2fa/status', { idToken: mint(v, { claims: { auth_time: t - 3000, iat: t - 120 } }) })).status, 401, 'login from before the revoke');
  assert.ok(isStatusOk(await call('/2fa/status', { idToken: mint(v, { claims: { auth_time: t - 10, iat: t - 10 } }) })), 'a new login after the revoke works');
});

test('2FA session: Google rotates its keys -> a token with the new key id still works (key list fetched again), the list is cached otherwise', async () => {
  const uid = await makeUser('sess_rotate');
  const n0 = calls.jwks;
  assert.ok(isStatusOk(await call('/2fa/status', { idToken: mint(uid) })));
  assert.equal(calls.jwks, n0, 'cached key list reused');
  addKey('k2');
  assert.ok(isStatusOk(await call('/2fa/status', { idToken: mint(uid, { kid: 'k2' }) })), 'new key id works');
  assert.equal(calls.jwks, n0 + 1, 'fetched once for the new key id');
});

test('2FA session fails safely: Google keys or the account lookup unreachable -> 503 "not available right now" (not ok, not "log in again"), nothing changes', async () => {
  const uid = await makeUser('sess_down');
  addKey('k3'); // not cached yet, so the Worker must fetch the key list
  jwksDown = true;
  try {
    for (const p of ['/2fa/status', '/2fa/setup']) {
      const r = await call(p, { idToken: mint(uid, { kid: 'k3' }) });
      assert.equal(r.status, 503, p + " key list down: 503 " + JSON.stringify(r.body)); assert.equal(r.body.error, "two_factor_unavailable");
      assert.notEqual(r.body.ok, true); assert.notEqual(r.body.error, 'unauthorized');
    }
  } finally { jwksDown = false; }
  adminDown = true;
  try {
    const r = await call('/2fa/setup', { idToken: mint(uid) });
    assert.equal(r.status, 503, "account lookup down: 503"); assert.equal(r.body.error, "two_factor_unavailable"); assert.notEqual(r.body.ok, true);
  } finally { adminDown = false; }
  const af = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/authFactors/${uid}`, { headers: { Authorization: 'Bearer owner' } });
  assert.equal(af.status, 404, 'no authFactors written while it was down');
  assert.ok(isStatusOk(await call('/2fa/status', { idToken: mint(uid, { kid: 'k3' }) })), 'works again once Google answers');
});

// Promote checkout used the same broken check (sign_in_required for everyone); it now uses the same token check.
async function promoteSeed(name) {
  const uid = await makeUser(name);
  await fsPut('posts/pp_' + name, { id: 'pp_' + name, author: name, authorPrivate: false, caption: 'mine' });
  return uid;
}
const promoEnv = () => Object.assign({}, env, { STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: 'whsec_test_fake' });
async function checkout(name, idToken, e) {
  const req = new Request('https://worker.test/promote/checkout', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.8' }, body: JSON.stringify({ username: name, kind: 'post', id: 'pp_' + name, amount: 5, idToken }) });
  const res = await mod.default.fetch(req, e || promoEnv());
  return { status: res.status, body: await res.json() };
}

test('Promote checkout (production path): a fresh login gets a Stripe Checkout URL without the referrer-restricted web key', async () => {
  freshGuard();
  const uid = await promoteSeed('promo_fresh');
  const k = calls.keyed, st = calls.stripe;
  const r = await checkout('promo_fresh', mint(uid));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.url, /^https:\/\/checkout\.stripe\.com\//);
  assert.equal(calls.stripe, st + 1, 'one checkout session');
  assert.equal(calls.keyed, k, 'no accounts:lookup?key= call');
});

test('Promote checkout: bad, expired, forged or another account\'s tokens never create a checkout (401 sign_in_required / 403 not_owner)', async () => {
  freshGuard();
  const uid = await promoteSeed('promo_bad');
  const other = await makeUser('promo_other');
  const t = now();
  const st = calls.stripe;
  for (const [label, tok] of Object.entries({ expired: mint(uid, { claims: { iat: t - 7200, exp: t - 3600 } }), 'bad signature': mint(uid, { badSig: true }), 'wrong audience': mint(uid, { claims: { aud: 'x' } }), 'alg none': mint(uid, { alg: 'none' }), garbage: 'x'.repeat(40), empty: '' })) {
    const r = await checkout('promo_bad', tok);
    assert.equal(r.status, 401, label + ' ' + JSON.stringify(r.body)); assert.equal(r.body.error, 'sign_in_required'); assert.ok(!r.body.url);
  }
  const r = await checkout('promo_bad', mint(other));
  assert.equal(r.status, 403, 'another account'); assert.equal(r.body.error, 'not_owner');
  assert.equal(calls.stripe, st, 'no checkout session created');
});

test('Promote checkout fails safely: Google keys or the account lookup unreachable -> 503, no checkout, no URL', async () => {
  freshGuard();
  const uid = await promoteSeed('promo_down');
  addKey('k4');
  const st = calls.stripe;
  jwksDown = true;
  try {
    const r = await checkout('promo_down', mint(uid, { kid: 'k4' }));
    assert.equal(r.status, 503, JSON.stringify(r.body)); assert.equal(r.body.error, 'auth_unavailable'); assert.ok(!r.body.url);
  } finally { jwksDown = false; }
  adminDown = true;
  try {
    const r = await checkout('promo_down', mint(uid));
    assert.equal(r.status, 503); assert.ok(!r.body.url);
  } finally { adminDown = false; }
  assert.equal(calls.stripe, st, 'no checkout session created while down');
  const ok = await checkout('promo_down', mint(uid, { kid: 'k4' }));
  assert.equal(ok.status, 200, 'works again once Google answers ' + JSON.stringify(ok.body));
});

// ---- Regression Dec 1 (trusted-device ship made every 2FA route answer 401 "log in again to change this" in production):
// the shipped Worker was built from a module older than production's session fix, so it went back to accounts:lookup?key=.
// This runs the whole password + 2FA login and a Google sign-in through the production path (no emulator shortcuts).
function b32dec(x) { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0; const out = []; for (const ch of x) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); }
function totp(secret, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', b32dec(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1000000)).padStart(6, '0');
}
const claimsOf = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
test('2FA on (production path): password login -> 2FA code -> verified session; Two-factor and passkeys stay available at every step; a trusted device lets Google skip the code', async () => {
  const uid = await makeUser('sess_full', { providerUserInfo: [{ providerId: 'google.com' }, { providerId: 'password' }] });
  const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  await fsPut('authFactors/' + uid, { totpSecret: secret, backup: '[]', username: 'sess_full' });
  const GOOGLE = { firebase: { identities: {}, sign_in_provider: 'google.com' }, pxtfa: true };
  const pw = () => mint(uid, { claims: { pxtfa: true } });
  const kBefore = calls.keyed;
  // 1) Password login with 2FA on, before the code: the Account Center can read its status (not "Unavailable").
  const st = await call('/2fa/status', { idToken: pw() });
  assert.ok(isStatusOk(st), 'status ok before the code ' + JSON.stringify(st)); assert.equal(st.body.totp, true); assert.equal(st.body.sessionVerified, false);
  // changing passkeys needs the code first (verify_first, which the app says plainly), but is NOT "unauthorized"
  const pre = await call('/passkey/register/options', { idToken: pw() });
  assert.equal(pre.status, 403); assert.equal(pre.body.error, 'verify_first');
  // 2) The 2FA prompt: a wrong code is wrong_code (never unauthorized); the right code, with a device token, verifies.
  const dev = crypto.randomBytes(32).toString('base64url');
  const step = Math.floor(Date.now() / 30000);
  const wrong = await call('/2fa/verify', { idToken: pw(), code: totp(secret, step) === '000000' ? '111111' : '000000', deviceToken: dev });
  assert.equal(wrong.body.error, 'wrong_code', JSON.stringify(wrong));
  const v = await call('/2fa/verify', { idToken: pw(), code: totp(secret, step), deviceToken: dev });
  assert.equal(v.status, 200, JSON.stringify(v.body)); assert.ok(v.body.ok && v.body.customToken); assert.equal(v.body.deviceTrusted, true);
  assert.equal(claimsOf(v.body.customToken).claims.pxmfa, true, 'the custom token carries pxmfa');
  // 3) The verified session (pxmfa) can use Two-factor and passkeys.
  const mfa = () => mint(uid, { claims: { pxtfa: true, pxmfa: true } });
  const st2 = await call('/2fa/status', { idToken: mfa() });
  assert.ok(isStatusOk(st2)); assert.equal(st2.body.sessionVerified, true);
  const reg = await call('/passkey/register/options', { idToken: mfa() });
  assert.equal(reg.status, 200, JSON.stringify(reg.body)); assert.ok(reg.body.ok && reg.body.options);
  // 4) Google sign-in on that device: no code needed, pxmfa minted; its own pre-verify session still reads status.
  assert.ok(isStatusOk(await call('/2fa/status', { idToken: mint(uid, { claims: GOOGLE }) })), 'google session: status ok, not Unavailable');
  const g = await call('/google/login', { idToken: mint(uid, { claims: GOOGLE }), deviceToken: dev });
  assert.equal(g.status, 200, JSON.stringify(g.body)); assert.ok(g.body.ok && g.body.trusted && g.body.customToken); assert.equal(claimsOf(g.body.customToken).claims.pxmfa, true);
  // a new device (no token, or a token never verified) must pass 2FA first
  for (const body of [{}, { deviceToken: crypto.randomBytes(32).toString('base64url') }]) {
    const n = await call('/google/login', Object.assign({ idToken: mint(uid, { claims: GOOGLE }) }, body));
    assert.equal(n.status, 401); assert.equal(n.body.error, 'verify_first'); assert.ok(!n.body.customToken);
  }
  // a password session cannot use /google/login
  const notG = await call('/google/login', { idToken: pw(), deviceToken: dev });
  assert.equal(notG.body.error, 'not_google');
  // 5) Google keys unreachable -> "not available right now" (503), never a pxmfa token
  addKey('k5'); jwksDown = true;
  try {
    const d = await call('/google/login', { idToken: mint(uid, { kid: 'k5', claims: GOOGLE }), deviceToken: dev });
    assert.equal(d.status, 503); assert.ok(!d.body.customToken);
  } finally { jwksDown = false; }
  assert.equal(calls.keyed, kBefore, 'no step used accounts:lookup?key= (403 from a server)');
});
