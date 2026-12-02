'use strict';
// To-do #3: two-factor sign-in (authenticator app + backup codes) and passkeys, against the local Firestore + Auth
// emulators only (never production). The Worker is built from the deployed source with tools/twofa/patch_worker.py.
// Passkeys use a software authenticator (node crypto) that produces real WebAuthn attestation and assertions.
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
const BASE_SHA = 'd42ba10e7a83d2e31b2603f3735d5f3237e900cf501fc50b2056c0595c50d118';
const PROJECT = 'demo-pixlynote-rules';
const FS = 'http://' + (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085');
const AUTH = 'http://' + (process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099');
const ORIGIN = 'https://bradley-hansen.github.io';
const RP = 'pixlynote.com', SITE = 'https://pixlynote.com';

let mod, env, OUT;
const realFetch = globalThis.fetch;
let failClaimWrites = false;
globalThis.fetch = async (url, opts) => {
  if (failClaimWrites && String(url).includes('accounts:update')) return new Response('{"error":"down"}', { status: 503 });
  return realFetch(url, opts);
};

function freshGuard() {
  const db = new DatabaseSync(':memory:');
  const sql = { exec(q, ...args) { const st = db.prepare(q); const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []); return { toArray: () => rows }; } };
  const g = new mod.Guard({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
  env.GUARD = { idFromName: () => 'global', get: () => g };
}
async function call(p, body, origin) {
  const req = new Request('https://worker.test' + p, { method: 'POST', headers: { Origin: origin || ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' }, body: JSON.stringify(body || {}) });
  const res = await mod.default.fetch(req, env);
  return { status: res.status, body: await res.json() };
}
const authPost = (p, body, h) => realFetch(AUTH + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(h || {}) }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, j: await r.json() }));
const claimsOf = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
async function fsPut(p, fields) {
  const body = { fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === 'boolean' ? { booleanValue: v } : { stringValue: String(v) }])) };
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(r.ok, 'seed ' + p);
}
async function afDoc(uid) {
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/authFactors/${uid}`, { headers: { Authorization: 'Bearer owner' } });
  return r.status === 404 ? null : (await r.json()).fields || {};
}
async function makeUser(name) {
  const email = name + '.0123456789ab@users.pixlynote.app', pw = 'pixlynote_v1:pw-' + name;
  const su = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake', { email, password: pw });
  const uid = su.j.localId; assert.ok(uid);
  await fsPut('users/' + name, { username: name, uid, authEmail: email, isPrivate: false });
  await fsPut('uidIndex/' + uid, { username: name });
  return { name, uid, email, pw };
}
async function passwordToken(u) {
  const r = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake', { email: u.email, password: u.pw, returnSecureToken: true });
  assert.ok(r.j.idToken, 'password sign-in'); return r.j.idToken;
}
async function customSignIn(token) {
  const r = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake', { token, returnSecureToken: true });
  assert.ok(r.j.idToken, 'custom token sign-in ' + JSON.stringify(r.j.error || '')); return r.j.idToken;
}
async function accountAttrs(uid) {
  const r = await authPost(`/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`, { localId: [uid] }, { Authorization: 'Bearer owner' });
  return JSON.parse((r.j.users && r.j.users[0].customAttributes) || '{}');
}
// RFC 6238 in node (independent of the Worker's implementation).
function b32dec(s) { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0; const out = []; for (const ch of s) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); }
function totp(secret, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', b32dec(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1000000)).padStart(6, '0');
}
const nowStep = () => Math.floor(Date.now() / 30000);
async function awayFromStepEdge() { const into = (Date.now() / 1000) % 30; if (into > 24) await new Promise((r) => setTimeout(r, (31 - into) * 1000)); }

// ---- software WebAuthn authenticator ----
function cborEnc(v) {
  const head = (mt, n) => n < 24 ? Buffer.from([(mt << 5) | n]) : n < 256 ? Buffer.from([(mt << 5) | 24, n]) : Buffer.from([(mt << 5) | 25, n >> 8, n & 255]);
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cborEnc(k), cborEnc(x)])]);
  throw new Error('cbor ' + typeof v);
}
const sha = (b) => crypto.createHash('sha256').update(b).digest();
function newAuthenticator() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  return { privateKey, x: Buffer.from(jwk.x, 'base64url'), y: Buffer.from(jwk.y, 'base64url'), credId: crypto.randomBytes(16), count: 0 };
}
function attest(a, challenge, o) {
  o = o || {};
  const cose = cborEnc(new Map([[1, 2], [3, -7], [-1, 1], [-2, a.x], [-3, a.y]]));
  const cnt = Buffer.alloc(4);
  const len = Buffer.from([a.credId.length >> 8, a.credId.length & 255]);
  const authData = Buffer.concat([sha(o.rpId || RP), Buffer.from([o.flags === undefined ? 0x45 : o.flags]), cnt, Buffer.alloc(16), len, a.credId, cose]);
  const cdj = Buffer.from(JSON.stringify({ type: o.type || 'webauthn.create', challenge, origin: o.origin || SITE }));
  return { id: a.credId.toString('base64url'), clientDataJSON: cdj.toString('base64url'), attestationObject: cborEnc(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]])).toString('base64url'), transports: ['internal'] };
}
function assertion(a, challenge, uid, o) {
  o = o || {};
  a.count += 1;
  const cnt = Buffer.alloc(4); cnt.writeUInt32BE(o.count === undefined ? a.count : o.count);
  const authData = Buffer.concat([sha(o.rpId || RP), Buffer.from([o.flags === undefined ? 0x05 : o.flags]), cnt]);
  const cdj = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: o.origin || SITE }));
  let sig = crypto.sign('sha256', Buffer.concat([authData, sha(cdj)]), a.privateKey);
  if (o.badSig) { sig = Buffer.from(sig); sig[sig.length - 1] ^= 1; }
  return { id: a.credId.toString('base64url'), clientDataJSON: cdj.toString('base64url'), authenticatorData: authData.toString('base64url'), signature: sig.toString('base64url'), userHandle: Buffer.from(uid).toString('base64url') };
}

before(async () => {
  assert.ok(BASE, 'deployed Worker source available');
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(BASE)).digest('hex'), BASE_SHA, 'patch input is the deployed Worker 10d06241');
  OUT = path.join(os.tmpdir(), 'worker-twofa-' + process.pid + '.mjs');
  execFileSync('python3', [path.join(REPO, 'tools', 'twofa', 'patch_worker.py'), BASE, OUT]);
  fs.writeFileSync(OUT, fs.readFileSync(OUT, 'utf8').replace(/import\s*\{\s*DurableObject\s*\}\s*from\s*["']cloudflare:workers["'];?/, 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }'));
  mod = await import('file://' + OUT);
  await realFetch(`${FS}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await realFetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  env = { FIRESTORE_BASE: FS, FIREBASE_PROJECT_ID: PROJECT, FIREBASE_API_KEY: 'fake', AUTH_EMULATOR_BASE: AUTH, PASSKEY_RP_ID: RP, PASSKEY_ORIGINS: SITE + ',https://www.pixlynote.com' };
  freshGuard();
});

test('2FA: /health reports two_factor and passkeys; the patch adds no refund/charge code and keeps every old route', async () => {
  const req = new Request('https://worker.test/health', { headers: { Origin: ORIGIN } });
  const h = await (await mod.default.fetch(req, env)).json();
  assert.equal(h.two_factor, true); assert.equal(h.passkeys, true);
  const src = fs.readFileSync(OUT, 'utf8'), base = fs.readFileSync(BASE, 'utf8');
  for (const r of ['/auth/reset-password', '/email/signup-verify', '/promote/checkout', '/sync-subscription', '/google/login']) assert.ok(src.includes('"' + r + '"'), r + ' kept');
  assert.equal((src.match(/refunds/g) || []).length, (base.match(/refunds/g) || []).length, 'no new refund code');
  const noSa = { ...env }; delete noSa.AUTH_EMULATOR_BASE;
  const r = await mod.default.fetch(new Request('https://worker.test/2fa/status', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: '{}' }), noSa);
  assert.equal(r.status, 503, 'without the service account it says unavailable instead of pretending');
});

test('2FA: every endpoint refuses without a valid ID token, from a foreign origin, or for an anonymous session', async () => {
  for (const p of ['/2fa/status', '/2fa/setup', '/2fa/enable', '/2fa/verify', '/2fa/disable', '/passkey/register/options', '/passkey/register/verify', '/passkey/remove', '/google/login']) {
    const r = await call(p, { idToken: 'not-a-token-at-all-xxxxxxxx', code: '123456' });
    assert.equal(r.status, 401, p + ' unauthorized');
  }
  const evil = await call('/2fa/status', {}, 'https://evil.example');
  assert.equal(evil.status, 403);
  const anon = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake', { returnSecureToken: true });
  assert.equal((await call('/2fa/setup', { idToken: anon.j.idToken })).status, 401, 'anonymous session refused');
});

test('2FA enable: wrong code and expired setup change nothing; the right code turns it on, sets pxtfa, returns 10 backup codes and a verified-session token', async () => {
  freshGuard();
  const u = await makeUser('tfa_alice');
  const t0 = await passwordToken(u);
  let st = await call('/2fa/status', { idToken: t0 });
  assert.deepEqual([st.status, st.body.totp, st.body.passkeys.length], [200, false, 0], 'starts off');
  const setup = await call('/2fa/setup', { idToken: t0 });
  assert.equal(setup.status, 200);
  assert.match(setup.body.secret, /^[A-Z2-7]{32}$/, '160-bit base32 secret');
  assert.ok(setup.body.otpauth.startsWith('otpauth://totp/Pixlynote%3Atfa_alice?secret=' + setup.body.secret + '&issuer=Pixlynote'), setup.body.otpauth);
  const wrong = await call('/2fa/enable', { idToken: t0, code: '000000' === totp(setup.body.secret, nowStep()) ? '111111' : '000000' });
  assert.deepEqual([wrong.status, wrong.body.error], [400, 'wrong_code']);
  assert.equal((await call('/2fa/enable', { idToken: t0, code: 'abc' })).body.error, 'wrong_code', 'non-numeric refused');
  st = await call('/2fa/status', { idToken: t0 });
  assert.equal(st.body.totp, false, 'still off after a wrong code');
  assert.equal((await accountAttrs(u.uid)).pxtfa, undefined, 'no claim after a wrong code');
  // Expired setup: refuses even a correct code.
  const af0 = await afDoc(u.uid);
  await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/authFactors/${u.uid}?updateMask.fieldPaths=totpPendingExp`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { totpPendingExp: { integerValue: '1' } } }) });
  assert.ok(af0);
  const exp = await call('/2fa/enable', { idToken: t0, code: totp(setup.body.secret, nowStep()) });
  assert.deepEqual([exp.status, exp.body.error], [410, 'setup_expired']);
  // Fresh setup, right code.
  await awayFromStepEdge();
  const s2 = await call('/2fa/setup', { idToken: t0 });
  const on = await call('/2fa/enable', { idToken: t0, code: totp(s2.body.secret, nowStep() - 1) });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(on.body.backupCodes.length, 10);
  assert.ok(on.body.backupCodes.every((c) => /^[a-z2-9]{4}-[a-z2-9]{4}$/.test(c)), 'backup code format');
  assert.equal(new Set(on.body.backupCodes).size, 10, 'unique');
  assert.equal((await accountAttrs(u.uid)).pxtfa, true, 'account claim pxtfa set');
  const t1 = await customSignIn(on.body.customToken);
  const c1 = claimsOf(t1);
  assert.deepEqual([c1.pxtfa, c1.pxmfa, c1.user_id], [true, true, u.uid], 'this session stays verified');
  st = await call('/2fa/status', { idToken: t1 });
  assert.deepEqual([st.body.totp, st.body.backupCodesLeft, st.body.sessionVerified], [true, 10, true]);
  assert.ok(!JSON.stringify(st.body).includes(s2.body.secret), 'status never returns the secret');
  const af = await afDoc(u.uid);
  assert.ok(!JSON.stringify(af).includes(on.body.backupCodes[0]), 'backup codes are stored hashed only');
  assert.equal((await call('/2fa/setup', { idToken: t1 })).body.error, 'already_on', 'setup refused while on');
  const pw = claimsOf(await passwordToken(u));
  assert.deepEqual([pw.pxtfa, pw.pxmfa], [true, undefined], 'a password-only session is NOT verified');
  u.secret = s2.body.secret; u.backup = on.body.backupCodes; module.exports.alice = u;
});

test('2FA sign-in: wrong code refused; right code gives a verified session once (replay refused); backup code works once', async () => {
  freshGuard();
  const u = module.exports.alice; assert.ok(u, 'needs the enable test');
  await awayFromStepEdge();
  const p1 = await passwordToken(u);
  const bad = await call('/2fa/verify', { idToken: p1, code: '999999' === totp(u.secret, nowStep()) ? '888888' : '999999' });
  assert.deepEqual([bad.status, bad.body.error], [400, 'wrong_code']);
  assert.equal((await call('/2fa/verify', { idToken: p1, code: totp(u.secret, nowStep() - 1) })).body.error, 'wrong_code', 'the code already used to turn it on cannot be used again');
  const code = totp(u.secret, nowStep());
  const ok = await call('/2fa/verify', { idToken: p1, code });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(claimsOf(await customSignIn(ok.body.customToken)).pxmfa, true, 'verified session');
  assert.equal((await call('/2fa/verify', { idToken: p1, code })).body.error, 'wrong_code', 'same code twice refused (replay)');
  const bk = await call('/2fa/verify', { idToken: p1, code: u.backup[0].toUpperCase().replace('-', ' ') });
  assert.equal(bk.status, 200, 'backup code accepted (case and separator do not matter)');
  assert.deepEqual([bk.body.usedBackupCode, bk.body.backupCodesLeft], [true, 9]);
  assert.equal(claimsOf(await customSignIn(bk.body.customToken)).pxmfa, true);
  assert.equal((await call('/2fa/verify', { idToken: p1, code: u.backup[0] })).body.error, 'wrong_code', 'a backup code works once');
  assert.equal((await call('/2fa/verify', { idToken: p1, code: 'zzzz-zzzz' })).body.error, 'wrong_code', 'made-up backup code refused');
});

test('2FA: brute force is rate limited per account', async () => {
  freshGuard();
  const u = module.exports.alice;
  const p = await passwordToken(u);
  const seen = [];
  for (let i = 0; i < 11; i++) seen.push((await call('/2fa/verify', { idToken: p, code: String(100000 + i) })).status);
  assert.equal(seen[10], 429, 'the 11th try in 15 minutes is refused: ' + seen.join(','));
  freshGuard();
});

test('2FA: a password-only session on a 2FA account cannot add or remove passkeys (no way around the code)', async () => {
  freshGuard();
  const u = module.exports.alice;
  const p = await passwordToken(u);
  assert.deepEqual(Object.values(await call('/passkey/register/options', { idToken: p })).slice(0, 1), [403]);
  assert.equal((await call('/passkey/register/verify', { idToken: p, credential: {} })).body.error, 'verify_first');
  assert.equal((await call('/passkey/remove', { idToken: p, all: true })).body.error, 'verify_first');
});

test('2FA disable: wrong code keeps it on; a current code turns it off, clears the claim and deletes the secret and backup codes', async () => {
  freshGuard();
  const u = module.exports.alice;
  await awayFromStepEdge();
  const p = await passwordToken(u);
  const v = await call('/2fa/verify', { idToken: p, code: u.backup[1] });
  const t = await customSignIn(v.body.customToken);
  const wrong = await call('/2fa/disable', { idToken: t, code: '123456' === totp(u.secret, nowStep()) ? '654321' : '123456' });
  assert.deepEqual([wrong.status, wrong.body.error], [400, 'wrong_code']);
  assert.equal((await call('/2fa/disable', { idToken: t })).body.error, 'wrong_code', 'no code, no change');
  assert.equal((await call('/2fa/status', { idToken: t })).body.totp, true, 'still on');
  assert.equal((await accountAttrs(u.uid)).pxtfa, true, 'claim still set');
  const off = await call('/2fa/disable', { idToken: t, code: totp(u.secret, nowStep() + 1) });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal((await accountAttrs(u.uid)).pxtfa, undefined, 'claim cleared');
  const af = await afDoc(u.uid);
  assert.ok(!('totpSecret' in af) && !('backup' in af), 'secret and backup codes deleted: ' + Object.keys(af).join(','));
  assert.equal(claimsOf(await passwordToken(u)).pxtfa, undefined, 'password sign-in is back to exactly as before');
  assert.equal((await call('/2fa/verify', { idToken: p, code: u.backup[2] })).body.error, 'not_on', 'old backup codes are dead');
});

test('2FA: disable also works with a backup code (lost phone)', async () => {
  freshGuard();
  const u = await makeUser('tfa_bob');
  const t0 = await passwordToken(u);
  await awayFromStepEdge();
  const s = await call('/2fa/setup', { idToken: t0 });
  const on = await call('/2fa/enable', { idToken: t0, code: totp(s.body.secret, nowStep()) });
  const t1 = await customSignIn(on.body.customToken);
  const off = await call('/2fa/disable', { idToken: t1, code: on.body.backupCodes[3] });
  assert.equal(off.status, 200);
  assert.equal((await call('/2fa/status', { idToken: t1 })).body.totp, false);
});

test('2FA failed saves: if the account claim cannot be written, enable and disable report save_failed and nothing changes', async () => {
  freshGuard();
  const u = await makeUser('tfa_carol');
  const t0 = await passwordToken(u);
  await awayFromStepEdge();
  const s = await call('/2fa/setup', { idToken: t0 });
  failClaimWrites = true;
  let r;
  try { r = await call('/2fa/enable', { idToken: t0, code: totp(s.body.secret, nowStep()) }); } finally { failClaimWrites = false; }
  assert.deepEqual([r.status, r.body.error, r.body.customToken], [502, 'save_failed', undefined]);
  assert.equal((await call('/2fa/status', { idToken: t0 })).body.totp, false, 'not on');
  assert.equal((await accountAttrs(u.uid)).pxtfa, undefined, 'no claim');
  // Now on for real, then a failed disable leaves it on.
  const s2 = await call('/2fa/setup', { idToken: t0 });
  const on = await call('/2fa/enable', { idToken: t0, code: totp(s2.body.secret, nowStep() + 1) });
  assert.equal(on.status, 200);
  const t1 = await customSignIn(on.body.customToken);
  failClaimWrites = true;
  try { r = await call('/2fa/disable', { idToken: t1, code: on.body.backupCodes[0] }); } finally { failClaimWrites = false; }
  assert.deepEqual([r.status, r.body.error], [502, 'save_failed']);
  assert.equal((await call('/2fa/status', { idToken: t1 })).body.totp, true, 'still on after a failed disable');
  assert.equal((await accountAttrs(u.uid)).pxtfa, true, 'claim kept');
});

test('Passkeys: register (on), sign in with it, refuse forged or replayed assertions, remove one (off) and remove all', async () => {
  freshGuard();
  const u = await makeUser('pk_dave');
  const t = await passwordToken(u);
  const a = newAuthenticator();
  let o = await call('/passkey/register/options', { idToken: t });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  assert.deepEqual([o.body.options.rp.id, o.body.options.user.name, o.body.options.authenticatorSelection.userVerification], [RP, 'pk_dave', 'required']);
  assert.equal(Buffer.from(o.body.options.user.id, 'base64url').toString(), u.uid);
  // Failures first, each with a fresh challenge.
  const cases = [
    ['bad_origin', { origin: 'https://evil.example' }], ['bad_rp', { rpId: 'evil.example' }], ['user_not_verified', { flags: 0x41 }], ['bad_type', { type: 'webauthn.get' }],
  ];
  for (const [err, opt] of cases) {
    o = await call('/passkey/register/options', { idToken: t });
    const r = await call('/passkey/register/verify', { idToken: t, credential: attest(a, o.body.options.challenge, opt) });
    assert.equal(r.body.error, err, err);
  }
  freshGuard(); // the per-account limit (10 registration calls / 15 min) is tested for codes above; start a fresh window
  o = await call('/passkey/register/options', { idToken: t });
  assert.equal((await call('/passkey/register/verify', { idToken: t, credential: attest(a, 'not-the-challenge') })).body.error, 'bad_challenge');
  const okReg = await call('/passkey/register/verify', { idToken: t, credential: attest(a, o.body.options.challenge), name: 'Test phone' });
  assert.equal(okReg.status, 200, JSON.stringify(okReg.body));
  assert.deepEqual(okReg.body.passkeys.map((k) => k.name), ['Test phone']);
  assert.ok(!('jwk' in okReg.body.passkeys[0]), 'public key material is not echoed');
  assert.equal((await call('/passkey/register/verify', { idToken: t, credential: attest(a, o.body.options.challenge) })).body.error, 'challenge_expired', 'a registration challenge works once');
  // Sign in.
  let lo = await call('/passkey/login/options', { username: '@PK_Dave' });
  assert.equal(lo.status, 200);
  assert.deepEqual(lo.body.options.allowCredentials.map((c) => c.id), [a.credId.toString('base64url')]);
  const forged = await call('/passkey/login/verify', { username: 'pk_dave', credential: assertion(a, lo.body.options.challenge, u.uid, { badSig: true }) });
  assert.deepEqual([forged.status, forged.body.error], [400, 'passkey_failed']);
  const other = newAuthenticator(); other.credId = a.credId;
  assert.equal((await call('/passkey/login/verify', { username: 'pk_dave', credential: assertion(other, lo.body.options.challenge, u.uid) })).body.error, 'passkey_failed', 'a different key with the same id is refused');
  assert.equal((await call('/passkey/login/verify', { username: 'pk_dave', credential: assertion(a, lo.body.options.challenge, u.uid, { origin: 'https://evil.example' }) })).body.reason, 'bad_origin');
  assert.equal((await call('/passkey/login/verify', { username: 'pk_dave', credential: assertion(a, lo.body.options.challenge, u.uid, { flags: 0x01 }) })).body.reason, 'user_not_verified');
  const good = assertion(a, lo.body.options.challenge, u.uid);
  const li = await call('/passkey/login/verify', { username: 'pk_dave', credential: good });
  assert.equal(li.status, 200, JSON.stringify(li.body));
  const c = claimsOf(await customSignIn(li.body.customToken));
  assert.deepEqual([c.user_id, c.pxmfa], [u.uid, true], 'signed in as pk_dave with a verified session');
  assert.equal((await call('/passkey/login/verify', { username: 'pk_dave', credential: good })).body.error, 'challenge_expired', 'replayed assertion refused');
  lo = await call('/passkey/login/options', { username: 'pk_dave' });
  assert.equal((await call('/passkey/login/verify', { username: 'pk_dave', credential: assertion(a, lo.body.options.challenge, u.uid, { count: 1 }) })).body.reason, 'sign_count', 'a cloned authenticator (old counter) is refused');
  assert.equal((await call('/passkey/login/options', { username: 'nobody_here' })).body.error, 'no_passkeys');
  // Second passkey, remove one, then remove all (off).
  const b = newAuthenticator();
  o = await call('/passkey/register/options', { idToken: t });
  assert.deepEqual(o.body.options.excludeCredentials.map((x) => x.id), [a.credId.toString('base64url')], 'cannot register the same authenticator twice');
  assert.equal((await call('/passkey/register/verify', { idToken: t, credential: attest(b, o.body.options.challenge), name: 'Laptop' })).body.passkeys.length, 2);
  assert.equal((await call('/passkey/remove', { idToken: t, id: 'nope' })).body.error, 'not_found');
  const r1 = await call('/passkey/remove', { idToken: t, id: a.credId.toString('base64url') });
  assert.deepEqual(r1.body.passkeys.map((k) => k.name), ['Laptop']);
  lo = await call('/passkey/login/options', { username: 'pk_dave' });
  assert.equal((await call('/passkey/login/verify', { username: 'pk_dave', credential: assertion(a, lo.body.options.challenge, u.uid) })).body.error, 'passkey_failed', 'a removed passkey no longer signs in');
  const all = await call('/passkey/remove', { idToken: t, all: true });
  assert.deepEqual(all.body.passkeys, []);
  assert.equal((await call('/passkey/login/options', { username: 'pk_dave' })).body.error, 'no_passkeys', 'passkeys off: nothing stored');
  const af = await afDoc(u.uid);
  assert.equal(af.passkeys.stringValue, '[]', 'stored credentials removed');
});

test('Passkeys with 2FA on: a verified session can add one; signing in with it satisfies 2FA (pxmfa)', async () => {
  freshGuard();
  const u = await makeUser('pk_erin');
  const t0 = await passwordToken(u);
  await awayFromStepEdge();
  const s = await call('/2fa/setup', { idToken: t0 });
  const on = await call('/2fa/enable', { idToken: t0, code: totp(s.body.secret, nowStep()) });
  const t1 = await customSignIn(on.body.customToken);
  const a = newAuthenticator();
  const o = await call('/passkey/register/options', { idToken: t1 });
  assert.equal(o.status, 200);
  assert.equal((await call('/passkey/register/verify', { idToken: t1, credential: attest(a, o.body.options.challenge) })).status, 200);
  const lo = await call('/passkey/login/options', { username: 'pk_erin' });
  const li = await call('/passkey/login/verify', { username: 'pk_erin', credential: assertion(a, lo.body.options.challenge, u.uid) });
  const c = claimsOf(await customSignIn(li.body.customToken));
  assert.deepEqual([c.pxtfa, c.pxmfa], [true, true]);
});

async function googleToken(sub, email, linkTo) {
  const body = {
    requestUri: 'https://pixlynote.com',
    postBody: 'id_token=' + encodeURIComponent(JSON.stringify({ sub, email, email_verified: true })) + '&providerId=google.com',
    returnSecureToken: true
  };
  if (linkTo) body.idToken = linkTo;
  const r = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=fake', body);
  assert.ok(r.j.idToken, 'google sign-in ' + JSON.stringify(r.j.error || r.j));
  return { idToken: r.j.idToken, uid: r.j.localId };
}

test('Google login (2FA off): a linked Google session gets a pxmfa custom token; password and unlinked Google are refused', async () => {
  freshGuard();
  const u = await makeUser('glogin_ok');
  const pw = await passwordToken(u);
  assert.equal((await call('/google/login', { idToken: pw })).status, 401, 'a password session cannot skip 2FA through this route');
  assert.equal((await call('/google/login', { idToken: pw })).body.error, 'not_google');

  const g = await googleToken('gsub-' + u.uid, 'glogin.ok@gmail.com', pw);
  assert.equal(g.uid, u.uid, 'Google was linked to the existing account');
  const ok = await call('/google/login', { idToken: g.idToken });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.uid, u.uid);
  assert.equal(ok.body.username, 'glogin_ok');
  assert.ok(ok.body.customToken, 'minted a custom token');
  const t = await customSignIn(ok.body.customToken);
  assert.equal(claimsOf(t).pxmfa, true, 'the session has pxmfa, same as a passkey');

  const orphan = await googleToken('gsub-orphan', 'orphan.g@gmail.com');
  const no = await call('/google/login', { idToken: orphan.idToken });
  assert.equal(no.status, 404, 'unlinked Google-only user is refused');
  assert.equal(no.body.error, 'not_linked');
});

function deviceToken() { return crypto.randomBytes(32).toString('base64url'); }
function deviceHash(uid, token) { return crypto.createHash('sha256').update('pxtd1:' + uid + ':' + token).digest('hex'); }
function trustedList(fields) {
  const raw = fields && fields.trustedGoogle && fields.trustedGoogle.stringValue;
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}

test('Google login (trusted device): 2FA on returns verify_first until a correct code stores the device hash; wrong code never trusts; another uid is not trusted; disable clears it', async () => {
  freshGuard();
  const u = await makeUser('gtrust_a');
  const t0 = await passwordToken(u);
  await awayFromStepEdge();
  const setup = await call('/2fa/setup', { idToken: t0 });
  const on = await call('/2fa/enable', { idToken: t0, code: totp(setup.body.secret, nowStep() - 1) });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  const g = await googleToken('gsub-' + u.uid, 'gtrust.a@gmail.com', t0);
  assert.equal(g.uid, u.uid, 'Google was linked to the existing account');

  const none = await call('/google/login', { idToken: g.idToken });
  assert.deepEqual([none.status, none.body.error], [401, 'verify_first']);
  assert.ok(!none.body.customToken, 'no custom token until the device is trusted');

  const tok = deviceToken();
  assert.equal(tok.length, 43, '32-byte base64url token');
  assert.equal((await call('/google/login', { idToken: g.idToken, deviceToken: tok })).body.error, 'verify_first', 'an unknown token is not trusted');
  assert.equal((await call('/google/login', { idToken: g.idToken, deviceToken: 'short' })).body.error, 'verify_first', 'a malformed token is not trusted');

  const pw = await passwordToken(u);
  const wrongCode = '000000' === totp(setup.body.secret, nowStep()) ? '111111' : '000000';
  const wrong = await call('/2fa/verify', { idToken: pw, code: wrongCode, deviceToken: tok });
  assert.deepEqual([wrong.status, wrong.body.error], [400, 'wrong_code']);
  assert.deepEqual(trustedList(await afDoc(u.uid)), [], 'wrong code never stores a device hash');
  assert.equal((await call('/google/login', { idToken: g.idToken, deviceToken: tok })).body.error, 'verify_first');

  await awayFromStepEdge();
  const okv = await call('/2fa/verify', { idToken: pw, code: totp(setup.body.secret, nowStep()), deviceToken: tok });
  assert.equal(okv.status, 200, JSON.stringify(okv.body));
  assert.equal(okv.body.deviceTrusted, true);
  assert.equal(claimsOf(await customSignIn(okv.body.customToken)).pxmfa, true);
  const list = trustedList(await afDoc(u.uid));
  assert.equal(list.length, 1, 'one trusted device');
  assert.equal(list[0].h, deviceHash(u.uid, tok), 'stored value is sha256(pxtd1:uid:token), not the raw token');
  assert.ok(!JSON.stringify(list).includes(tok), 'raw token is not stored');

  const ok = await call('/google/login', { idToken: g.idToken, deviceToken: tok });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.trusted, true);
  assert.equal(ok.body.twoFactor, true);
  assert.equal(claimsOf(await customSignIn(ok.body.customToken)).pxmfa, true, 'trusted device gets pxmfa, same as a passkey');

  const b = await makeUser('gtrust_b');
  const tb = await passwordToken(b);
  await awayFromStepEdge();
  const sb = await call('/2fa/setup', { idToken: tb });
  const onb = await call('/2fa/enable', { idToken: tb, code: totp(sb.body.secret, nowStep()) });
  assert.equal(onb.status, 200, JSON.stringify(onb.body));
  const gb = await googleToken('gsub-' + b.uid, 'gtrust.b@gmail.com', tb);
  const cross = await call('/google/login', { idToken: gb.idToken, deviceToken: tok });
  assert.equal(cross.status, 401);
  assert.equal(cross.body.error, 'verify_first', 'a token trusted for another uid is refused');
  assert.ok(!cross.body.customToken);

  const p2 = await passwordToken(u);
  const off = await call('/2fa/disable', { idToken: p2, code: on.body.backupCodes[0] });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.deepEqual(trustedList(await afDoc(u.uid)), [], 'disabling 2FA clears trusted devices');

  const t3 = await passwordToken(u);
  await awayFromStepEdge();
  const s3 = await call('/2fa/setup', { idToken: t3 });
  const on3 = await call('/2fa/enable', { idToken: t3, code: totp(s3.body.secret, nowStep()) });
  assert.equal(on3.status, 200, JSON.stringify(on3.body));
  const again = await call('/google/login', { idToken: g.idToken, deviceToken: tok });
  assert.equal(again.body.error, 'verify_first', 'a previously trusted token is not kept after 2FA is turned off');
});
