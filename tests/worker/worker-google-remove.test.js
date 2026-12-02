'use strict';
// Google sign-in remove (Account Info > Google sign-in > Remove / Change): Worker route /google/remove, production path
// (no AUTH_EMULATOR_BASE) against the local Firestore emulator. Google's keys, the OAuth token and the admin account
// lookup/update are local fakes. Nothing here touches production.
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
const calls = { jwks: 0, keyed: 0, admin: 0, update: 0, stripe: 0 };
let jwksDown = false, adminDown = false, updateDown = false;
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
  if (u === `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:update`) {
    calls.update++;
    if (updateDown) return new Response('{"error":"down"}', { status: 500 });
    const b = JSON.parse(opts.body); const a = accounts[b.localId];
    if (!a) return new Response('{"error":{"message":"USER_NOT_FOUND"}}', { status: 400 });
    if (Array.isArray(b.deleteProvider)) a.providerUserInfo = (a.providerUserInfo || []).filter((p) => b.deleteProvider.indexOf(p.providerId) < 0);
    return new Response(JSON.stringify({ localId: b.localId }), { status: 200 });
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

function b32dec(x) { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0; const out = []; for (const ch of x) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); }
function totp(secret, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', b32dec(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1000000)).padStart(6, '0');
}
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const GOOGLE_CLAIMS = { firebase: { identities: {}, sign_in_provider: 'google.com' } };
const PROVIDERS = (email) => [{ providerId: 'password', email: 'x@users.pixlynote.app' }, { providerId: 'google.com', email }];
const hashOf = (uid, tok) => crypto.createHash('sha256').update('pxtd1:' + uid + ':' + tok).digest('hex');
const backupHash = (uid, c) => crypto.createHash('sha256').update('pxbk1:' + uid + ':' + c.toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');
async function readFactors(uid) {
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/authFactors/${uid}`, { headers: { Authorization: 'Bearer owner' } });
  if (r.status === 404) return null;
  const d = await r.json(); const f = {};
  for (const [k, v] of Object.entries(d.fields || {})) f[k] = v.stringValue !== undefined ? v.stringValue : v.integerValue !== undefined ? Number(v.integerValue) : v.booleanValue;
  return f;
}
async function twoFactorUser(name, google) {
  const uid = await makeUser(name, { providerUserInfo: PROVIDERS(google || 'parent@gmail.com') });
  const dev = crypto.randomBytes(32).toString('base64url');
  await fsPut('authFactors/' + uid, { totpSecret: SECRET, backup: JSON.stringify([backupHash(uid, 'ABCD2345'), backupHash(uid, 'WXYZ6789')]), trustedGoogle: JSON.stringify([{ h: hashOf(uid, dev), createdAt: 1, lastUsedAt: 1 }]), username: name });
  return { uid, dev };
}
const hasGoogle = (uid) => (accounts[uid].providerUserInfo || []).some((p) => p.providerId === 'google.com');
const mfaTok = (uid, extra) => mint(uid, { claims: Object.assign({ pxtfa: true, pxmfa: true }, extra || {}) });

test('Google remove, 2FA on: a verified session plus a current code unlinks Google, clears every trusted device and reports the old email', async () => {
  freshGuard();
  const { uid } = await twoFactorUser('gr_tfa');
  const step = Math.floor(Date.now() / 30000);
  const u0 = calls.update;
  const r = await call('/google/remove', { idToken: mfaTok(uid), code: totp(SECRET, step) });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.ok(r.body.ok && r.body.removed); assert.equal(r.body.email, 'parent@gmail.com');
  assert.equal(hasGoogle(uid), false, 'google.com is gone from the Auth user'); assert.ok(accounts[uid].providerUserInfo.some((p) => p.providerId === 'password'), 'password stays');
  assert.equal(calls.update, u0 + 1);
  const f = await readFactors(uid);
  assert.ok(!('trustedGoogle' in f), 'trusted device hashes cleared'); assert.equal(f.totpSecret, SECRET, '2FA itself is untouched'); assert.equal(f.totpLastStep, step, 'the code is used up');
  // the same code cannot be used again
  accounts[uid].providerUserInfo = PROVIDERS('parent@gmail.com');
  const again = await call('/google/remove', { idToken: mfaTok(uid), code: totp(SECRET, step) });
  assert.equal(again.body.error, 'wrong_code'); assert.equal(hasGoogle(uid), true, 'a reused code changes nothing');
});

test('Google remove, 2FA on: no code, a wrong code, a password-only session, or a Google session change nothing', async () => {
  freshGuard();
  const { uid } = await twoFactorUser('gr_tfa_fail');
  const step = Math.floor(Date.now() / 30000);
  const before = JSON.stringify(await readFactors(uid)), u0 = calls.update;
  const no = await call('/google/remove', { idToken: mfaTok(uid) });
  assert.equal(no.status, 403); assert.equal(no.body.error, 'code_required');
  const wrongCode = totp(SECRET, step) === '000000' ? '111111' : '000000';
  const wrong = await call('/google/remove', { idToken: mfaTok(uid), code: wrongCode });
  assert.equal(wrong.status, 400); assert.equal(wrong.body.error, 'wrong_code');
  const pwOnly = await call('/google/remove', { idToken: mint(uid, { claims: { pxtfa: true } }), code: totp(SECRET, step) });
  assert.equal(pwOnly.status, 403); assert.equal(pwOnly.body.error, 'verify_first');
  const viaGoogle = await call('/google/remove', { idToken: mint(uid, { claims: Object.assign({ pxtfa: true }, GOOGLE_CLAIMS) }), code: totp(SECRET, step) });
  assert.equal(viaGoogle.body.error, 'verify_first', 'a Google session that has not passed 2FA cannot remove Google');
  assert.equal(hasGoogle(uid), true); assert.equal(calls.update, u0, 'the Auth user was never touched');
  assert.equal(JSON.stringify(await readFactors(uid)), before, 'trusted devices and codes unchanged');
});

test('Google remove, 2FA on: an unused backup code works once', async () => {
  freshGuard();
  const { uid } = await twoFactorUser('gr_tfa_backup');
  const r = await call('/google/remove', { idToken: mfaTok(uid), backupCode: 'abcd-2345' });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(hasGoogle(uid), false);
  const f = await readFactors(uid); assert.equal(JSON.parse(f.backup).length, 1, 'one backup code used up'); assert.ok(!('trustedGoogle' in f));
  accounts[uid].providerUserInfo = PROVIDERS('parent@gmail.com');
  const reuse = await call('/google/remove', { idToken: mfaTok(uid), backupCode: 'abcd-2345' });
  assert.equal(reuse.body.error, 'wrong_code'); assert.equal(hasGoogle(uid), true);
});

test('Google remove, 2FA off: a password login from the last 5 minutes works; an old login, a Google session or a custom-token session is refused', async () => {
  freshGuard();
  const uid = await makeUser('gr_plain', { providerUserInfo: PROVIDERS('kid@gmail.com') });
  const t = now(), u0 = calls.update;
  for (const [label, o] of [['older than 5 minutes', { claims: { auth_time: t - 600, iat: t - 300, exp: t + 3000 } }],
                            ['google session', { claims: Object.assign({ auth_time: t }, GOOGLE_CLAIMS) }],
                            ['custom token session', { claims: { auth_time: t, firebase: { identities: {}, sign_in_provider: 'custom' } } }]]) {
    const r = await call('/google/remove', { idToken: mint(uid, o) });
    assert.equal(r.status, 403, label); assert.equal(r.body.error, 'recent_login', label);
  }
  assert.equal(hasGoogle(uid), true); assert.equal(calls.update, u0);
  const ok = await call('/google/remove', { idToken: mint(uid, { claims: { auth_time: t - 120 } }) });
  assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.email, 'kid@gmail.com'); assert.equal(hasGoogle(uid), false);
  assert.equal(await readFactors(uid), null, 'no authFactors doc is created for an account without 2FA');
});

test('Google remove: signed out, nothing linked, no Pixlynote account, and outages never claim success', async () => {
  freshGuard();
  const anon = await call('/google/remove', { idToken: 'garbage.garbage.garbage' });
  assert.equal(anon.status, 401); assert.equal(anon.body.error, 'unauthorized');
  const nolink = await makeUser('gr_nolink', { providerUserInfo: [{ providerId: 'password', email: 'x@users.pixlynote.app' }] });
  const n = await call('/google/remove', { idToken: mint(nolink, { claims: { auth_time: now() } }) });
  assert.equal(n.status, 409); assert.equal(n.body.error, 'not_linked');
  accounts['uid-gr_orphan'] = { localId: 'uid-gr_orphan', email: 'o@users.pixlynote.app', providerUserInfo: PROVIDERS('o@gmail.com'), validSince: String(now() - 86400) };
  const orphan = await call('/google/remove', { idToken: mint('uid-gr_orphan', { claims: { auth_time: now() } }) });
  assert.equal(orphan.status, 404); assert.equal(orphan.body.error, 'no_account');
  // key list down / account lookup down: 503 and nothing changes
  const { uid } = await twoFactorUser('gr_down');
  addKey('k6'); jwksDown = true;
  const t6 = mint(uid, { kid: 'k6', claims: { pxtfa: true, pxmfa: true } });
  try { const r = await call('/google/remove', { idToken: t6, code: totp(SECRET, Math.floor(Date.now() / 30000)) }); assert.equal(r.status, 503, JSON.stringify(r.body)); assert.equal(r.body.error, 'two_factor_unavailable'); } finally { jwksDown = false; }
  assert.equal(hasGoogle(uid), true);
  adminDown = true;
  try { const r = await call('/google/remove', { idToken: mfaTok(uid), code: totp(SECRET, Math.floor(Date.now() / 30000)) }); assert.notEqual(r.body.ok, true); assert.ok([503, 502].includes(r.status), String(r.status)); } finally { adminDown = false; }
  assert.equal(hasGoogle(uid), true, 'lookup down: still linked');
});

test('Google remove: if the Auth unlink itself fails the answer is an error (save_failed), Google stays linked, and a retry works', async () => {
  freshGuard();
  const { uid } = await twoFactorUser('gr_updfail');
  const s1 = Math.floor(Date.now() / 30000);
  updateDown = true;
  try {
    const r = await call('/google/remove', { idToken: mfaTok(uid), code: totp(SECRET, s1) });
    assert.equal(r.status, 502); assert.equal(r.body.error, 'save_failed'); assert.notEqual(r.body.ok, true);
  } finally { updateDown = false; }
  assert.equal(hasGoogle(uid), true, 'still linked after the failed unlink');
  const f = await readFactors(uid); assert.ok(!('trustedGoogle' in f), 'devices were cleared first (they just pass 2FA once more)');
  // that code was used up; the next step's code works
  const r2 = await call('/google/remove', { idToken: mfaTok(uid), code: totp(SECRET, s1 + 1) });
  assert.equal(r2.status, 200, JSON.stringify(r2.body)); assert.equal(hasGoogle(uid), false);
});

test('Google remove then /google/login: with Google gone the old trusted device can no longer sign in with Google (not_google), and a new link needs 2FA once', async () => {
  freshGuard();
  const { uid, dev } = await twoFactorUser('gr_relink');
  const ok = await call('/google/login', { idToken: mint(uid, { claims: Object.assign({ pxtfa: true }, GOOGLE_CLAIMS) }), deviceToken: dev });
  assert.equal(ok.status, 200, 'before: trusted device signs in with Google');
  const rm = await call('/google/remove', { idToken: mfaTok(uid), code: totp(SECRET, Math.floor(Date.now() / 30000) + 1) });
  assert.equal(rm.status, 200, JSON.stringify(rm.body));
  // a later link of any Google account: the old device token is no longer known -> verify_first
  accounts[uid].providerUserInfo = PROVIDERS('new@gmail.com');
  const after = await call('/google/login', { idToken: mint(uid, { claims: Object.assign({ pxtfa: true }, GOOGLE_CLAIMS) }), deviceToken: dev });
  assert.equal(after.status, 401); assert.equal(after.body.error, 'verify_first', 'old trusted device is forgotten');
});

test('Google remove: too many tries in 15 minutes get 429 (rate limit), wrong codes included', async () => {
  freshGuard();
  const { uid } = await twoFactorUser('gr_rate');
  const bad = totp(SECRET, Math.floor(Date.now() / 30000)) === '000000' ? '111111' : '000000';
  let last = null;
  for (let i = 0; i < 11; i++) last = await call('/google/remove', { idToken: mfaTok(uid), code: bad });
  assert.equal(last.status, 429); assert.equal(last.body.error, 'rate_limited'); assert.equal(hasGoogle(uid), true);
});
