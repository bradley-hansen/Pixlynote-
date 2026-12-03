'use strict';
// Text message (SMS) two-factor (preview): /2fa/sms/send, /2fa/sms/enable, and texted codes in /2fa/verify and /2fa/disable,
// against the local Firestore + Auth emulators only. SMS_MODE=test keeps hashed codes in the Guard and returns debug_code;
// every request to Twilio is intercepted here (a fake), so no real text is ever sent and real Twilio is never called.
const { test, before, after } = require('node:test');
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
const BUILT = process.env.TWOFA_SESSION_BUILT || ''; // optional: test an already built Worker (the preview payload)
const PROJECT = 'demo-pixlynote-rules';
const FS = 'http://' + (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085');
const AUTH = 'http://' + (process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099');
const ORIGIN = 'https://pixlynote.com';

let mod, env, OUT;
const realFetch = globalThis.fetch;
const realNow = Date.now;
let clockOffset = 0;
Date.now = () => realNow() + clockOffset;
const twilio = { calls: [], next: null };
let failPhoneReads = false;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.startsWith('https://verify.twilio.com/')) {
    twilio.calls.push({ url: u, body: String((opts && opts.body) || '') });
    const r = twilio.next ? twilio.next(u, opts) : { status: 500, body: { code: 99999 } };
    return new Response(JSON.stringify(r.body), { status: r.status });
  }
  if (u.startsWith('https://')) throw new Error('unexpected network call in test: ' + u.split('?')[0]);
  if (failPhoneReads && u.includes('/private/account')) return new Response('{"error":"down"}', { status: 503 });
  return realFetch(url, opts);
};

function freshGuard() {
  const db = new DatabaseSync(':memory:');
  const sql = { exec(q, ...args) { const st = db.prepare(q); const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []); return { toArray: () => rows }; } };
  const g = new mod.Guard({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
  env.GUARD = { idFromName: () => 'global', get: () => g };
  clockOffset = 0;
}
let ipN = 10;
async function call(p, body, o) {
  o = o || {};
  const req = new Request('https://worker.test' + p, { method: 'POST', headers: { Origin: o.origin || ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': o.ip || '203.0.113.' + ipN }, body: JSON.stringify(body || {}) });
  const res = await mod.default.fetch(req, o.env || env);
  return { status: res.status, body: await res.json() };
}
const authPost = (p, body, h) => realFetch(AUTH + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(h || {}) }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, j: await r.json() }));
const claimsOf = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
async function fsPut(p, fields) {
  const body = { fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === 'boolean' ? { booleanValue: v } : { stringValue: String(v) }])) };
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(r.ok, 'seed ' + p);
}
async function setPhone(name, phone) {
  // Edit Info writes the number to the private account doc; '' means the number was removed.
  await fsPut(`users/${name}/private/account`, { phone: phone || '' });
}
async function afDoc(uid) {
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/authFactors/${uid}`, { headers: { Authorization: 'Bearer owner' } });
  return r.status === 404 ? null : (await r.json()).fields || {};
}
async function makeUser(name, phone) {
  const email = name + '.0123456789ab@users.pixlynote.app', pw = 'pixlynote_v1:pw-' + name;
  const su = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake', { email, password: pw });
  const uid = su.j.localId; assert.ok(uid);
  await fsPut('users/' + name, { username: name, uid, authEmail: email, isPrivate: false });
  await fsPut('uidIndex/' + uid, { username: name });
  if (phone !== undefined) await setPhone(name, phone);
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
function b32dec(s) { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0; const out = []; for (const ch of s) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); }
function totp(secret, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', b32dec(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1000000)).padStart(6, '0');
}
const nowStep = () => Math.floor(Date.now() / 30000);
const wrongOf = (c) => (c === '000000' ? '111111' : '000000');
const skip = (s) => { clockOffset += s * 1000; }; // the resend cooldown is 30 seconds

// SMS-only 2FA for a fresh user; returns { u, backup, mfaToken }.
async function enableSms(name, phone) {
  const u = await makeUser(name, phone);
  const t = await passwordToken(u);
  const s = await call('/2fa/sms/send', { idToken: t });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const on = await call('/2fa/sms/enable', { idToken: t, code: s.body.debug_code });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  skip(31);
  return { u, backup: on.body.backupCodes, mfaToken: await customSignIn(on.body.customToken) };
}
async function addApp(u, mfaToken) {
  const s = await call('/2fa/setup', { idToken: mfaToken });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const on = await call('/2fa/enable', { idToken: mfaToken, code: totp(s.body.secret, nowStep()) });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  return { secret: s.body.secret, on: on.body };
}

before(async () => {
  let out = BUILT;
  if (!out) {
    assert.ok(BASE, 'deployed Worker source available');
    out = path.join(os.tmpdir(), 'worker-sms2fa-src-' + process.pid + '.js');
    execFileSync('python3', [path.join(REPO, 'tools', 'twofa', 'patch_worker.py'), BASE, out]);
  }
  OUT = path.join(os.tmpdir(), 'worker-sms2fa-' + process.pid + '.mjs');
  fs.writeFileSync(OUT, fs.readFileSync(out, 'utf8').replace(/import\s*\{\s*DurableObject\s*\}\s*from\s*["']cloudflare:workers["'];?/, 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }'));
  mod = await import('file://' + OUT);
  await realFetch(`${FS}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await realFetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  env = { FIRESTORE_BASE: FS, FIREBASE_PROJECT_ID: PROJECT, FIREBASE_API_KEY: 'fake', AUTH_EMULATOR_BASE: AUTH, SMS_MODE: 'test' };
  freshGuard();
});
after(() => { Date.now = realNow; });

test('SMS 2FA: new routes refuse without a valid ID token, from a foreign origin, and for an anonymous session', async () => {
  for (const p of ['/2fa/sms/send', '/2fa/sms/enable']) {
    const r = await call(p, { idToken: 'not-a-token-at-all-xxxxxxxx', code: '123456' });
    assert.equal(r.status, 401, p + ' unauthorized');
    assert.equal((await call(p, {})).status, 401, p + ' no token');
    assert.equal((await call(p, { idToken: 'x' }, { origin: 'https://evil.example' })).status, 403, p + ' foreign origin');
  }
  const anon = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake', { returnSecureToken: true });
  assert.equal((await call('/2fa/sms/send', { idToken: anon.j.idToken })).status, 401, 'anonymous session refused');
  assert.equal(twilio.calls.length, 0, 'Twilio never called');
});

test('SMS 2FA: no phone number (or a non-US one) means SMS is not available and nothing is sent', async () => {
  freshGuard();
  const u = await makeUser('sms_nophone');
  const t = await passwordToken(u);
  const st = await call('/2fa/status', { idToken: t });
  assert.equal(st.status, 200);
  assert.deepEqual([st.body.sms.available, st.body.sms.enabled, st.body.twoFactorOn], [false, false, false]);
  assert.deepEqual([(await call('/2fa/sms/send', { idToken: t })).body.error, (await call('/2fa/sms/enable', { idToken: t, code: '123456' })).body.error], ['no_phone', 'no_phone']);
  // A number supplied by the page is ignored: only the profile number counts.
  assert.equal((await call('/2fa/sms/send', { idToken: t, phone: '+12025550123' })).body.error, 'no_phone', 'request phone ignored');
  await setPhone('sms_nophone', '+44 7700 900123');
  const uk = await call('/2fa/status', { idToken: t });
  assert.deepEqual([uk.body.sms.available, uk.body.sms.usOnly], [false, true]);
  assert.equal((await call('/2fa/sms/send', { idToken: t })).body.error, 'us_only');
  assert.equal(twilio.calls.length, 0);
});

test('SMS 2FA enable: wrong code changes nothing; the right texted code turns it on, sets pxtfa, returns backup codes and a verified session', async () => {
  freshGuard();
  const u = await makeUser('sms_alice', '(202) 555-0147');
  const t0 = await passwordToken(u);
  let st = await call('/2fa/status', { idToken: t0 });
  assert.deepEqual([st.body.sms.available, st.body.sms.enabled, st.body.sms.phone], [true, false, '(•••) •••-0147']);
  const s = await call('/2fa/sms/send', { idToken: t0, phone: '+13105550000' });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.deepEqual([s.body.phone, s.body.purpose, s.body.resendAfter, s.body.test], ['(•••) •••-0147', 'enroll', 30, true], 'texts the profile number, not the one in the request');
  assert.match(s.body.debug_code, /^\d{6}$/);
  const cool = await call('/2fa/sms/send', { idToken: t0 });
  assert.equal(cool.status, 429, 'resend cooldown');
  assert.ok(cool.body.retryAfter > 0 && cool.body.retryAfter <= 30, 'retryAfter ' + cool.body.retryAfter);
  const wrong = await call('/2fa/sms/enable', { idToken: t0, code: wrongOf(s.body.debug_code) });
  assert.deepEqual([wrong.status, wrong.body.error], [400, 'wrong_code']);
  assert.equal((await call('/2fa/sms/enable', { idToken: t0, code: 'abc' })).body.error, 'wrong_code');
  st = await call('/2fa/status', { idToken: t0 });
  assert.equal(st.body.sms.enabled, false, 'still off after a wrong code');
  assert.equal((await accountAttrs(u.uid)).pxtfa, undefined, 'no claim after a wrong code');
  const on = await call('/2fa/sms/enable', { idToken: t0, code: s.body.debug_code });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(on.body.backupCodes.length, 10, 'backup codes created (2FA was off)');
  assert.equal((await accountAttrs(u.uid)).pxtfa, true, 'pxtfa set');
  const t1 = await customSignIn(on.body.customToken);
  assert.deepEqual([claimsOf(t1).pxtfa, claimsOf(t1).pxmfa], [true, true], 'this session stays verified');
  st = await call('/2fa/status', { idToken: t1 });
  assert.deepEqual([st.body.sms.enabled, st.body.totp, st.body.twoFactorOn, st.body.backupCodesLeft], [true, false, true, 10]);
  const af = await afDoc(u.uid);
  assert.ok(!JSON.stringify(af).includes('0147') || JSON.stringify(af).includes('•••-0147'), 'only the masked number is stored');
  assert.ok(!JSON.stringify(af).includes('2025550147'), 'full number not stored in authFactors');
  assert.equal((await call('/2fa/sms/enable', { idToken: t1, code: s.body.debug_code })).body.error, 'already_on');
  assert.equal(twilio.calls.length, 0, 'test mode never calls Twilio');
  module.exports.alice = { u, backup: on.body.backupCodes };
});

test('SMS 2FA login: a password-only session gets pxmfa only with the right texted code; wrong, reused, expired and over-tried codes fail', async () => {
  skip(31);
  const { u } = module.exports.alice;
  const pw = await passwordToken(u);
  assert.deepEqual([claimsOf(pw).pxtfa, claimsOf(pw).pxmfa], [true, undefined]);
  const st = await call('/2fa/status', { idToken: pw });
  assert.deepEqual([st.body.sms.enabled, st.body.sessionVerified], [true, false], 'login prompt can offer Text me a code');
  const s = await call('/2fa/sms/send', { idToken: pw });
  assert.deepEqual([s.status, s.body.purpose], [200, 'sign_in']);
  const bad = await call('/2fa/verify', { idToken: pw, smsCode: wrongOf(s.body.debug_code) });
  assert.deepEqual([bad.status, bad.body.error], [400, 'wrong_code']);
  assert.equal((await call('/2fa/verify', { idToken: pw, code: s.body.debug_code })).body.error, 'wrong_code', 'a texted code is not an authenticator code');
  const ok = await call('/2fa/verify', { idToken: pw, smsCode: s.body.debug_code });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.usedSms, true);
  assert.equal(claimsOf(await customSignIn(ok.body.customToken)).pxmfa, true);
  assert.equal((await call('/2fa/verify', { idToken: pw, smsCode: s.body.debug_code })).body.error, 'code_expired', 'a code works once');
  // Expired code.
  env.TFA_SMS_TTL_MS = '60';
  skip(31);
  const s2 = await call('/2fa/sms/send', { idToken: pw });
  assert.equal(s2.status, 200);
  await new Promise((r) => setTimeout(r, 120));
  const exp = await call('/2fa/verify', { idToken: pw, smsCode: s2.body.debug_code });
  assert.deepEqual([exp.status, exp.body.error], [400, 'code_expired']);
  delete env.TFA_SMS_TTL_MS;
  // Too many wrong tries burn the code.
  freshGuard();
  const s3 = await call('/2fa/sms/send', { idToken: pw });
  for (let i = 0; i < 5; i++) assert.equal((await call('/2fa/verify', { idToken: pw, smsCode: wrongOf(s3.body.debug_code) })).body.error, 'wrong_code');
  const locked = await call('/2fa/verify', { idToken: pw, smsCode: s3.body.debug_code });
  assert.equal(locked.body.error, 'too_many_attempts', 'right code refused after 5 wrong tries');
});

test('SMS 2FA rate limits: one send per 30 seconds, then 3 per hour per account and phone, per-IP caps across accounts', async () => {
  freshGuard();
  const { u } = module.exports.alice;
  const pw = await passwordToken(u);
  ipN = 50;
  const codes = [];
  for (let i = 0; i < 3; i++) { const r = await call('/2fa/sms/send', { idToken: pw }); assert.equal(r.status, 200, 'send ' + i + ' ' + JSON.stringify(r.body)); codes.push(r.body.debug_code); skip(31); }
  const fourth = await call('/2fa/sms/send', { idToken: pw });
  assert.deepEqual([fourth.status, fourth.body.error], [429, 'rate_limited'], 'hourly cap per account/phone');
  ipN = 51;
  assert.equal((await call('/2fa/sms/send', { idToken: pw })).status, 429, 'a new IP does not reset the per-account cap');
  // Per-IP: five accounts from one IP, the sixth is refused.
  freshGuard();
  ipN = 60;
  for (let i = 0; i < 5; i++) {
    const v = await makeUser('sms_ip' + i, '202555' + String(1000 + i));
    const r = await call('/2fa/sms/send', { idToken: await passwordToken(v) });
    assert.equal(r.status, 200, 'ip send ' + i);
  }
  const v6 = await makeUser('sms_ip5', '2025551999');
  assert.equal((await call('/2fa/sms/send', { idToken: await passwordToken(v6) })).status, 429, 'per-IP hourly cap');
  ipN = 70;
  freshGuard();
});

test('SMS 2FA: another account cannot use or trigger codes for this account', async () => {
  freshGuard();
  const { u } = module.exports.alice;
  const pwA = await passwordToken(u);
  skip(31);
  const sA = await call('/2fa/sms/send', { idToken: pwA });
  assert.equal(sA.status, 200);
  const b = await makeUser('sms_bob', '2025550188');
  const pwB = await passwordToken(b);
  const asB = await call('/2fa/verify', { idToken: pwB, smsCode: sA.body.debug_code, uid: u.uid, username: u.name });
  assert.equal(asB.body.error, 'not_on', "Bob can't use Alice's code (his own account has no 2FA)");
  const sB = await call('/2fa/sms/send', { idToken: pwB, uid: u.uid, username: u.name });
  assert.equal(sB.body.phone, '(•••) •••-0188', "Bob's send texts only Bob's own number");
  assert.equal((await call('/2fa/sms/enable', { idToken: pwB, code: sA.body.debug_code })).body.error, 'wrong_code', "Alice's code does not enroll Bob");
  assert.equal((await accountAttrs(b.uid)).pxtfa, undefined);
  assert.equal((await call('/2fa/verify', { idToken: pwA, smsCode: sA.body.debug_code })).status, 200, "Alice's code still works for Alice");
});

test('SMS + authenticator app: adding the app needs a verified session, keeps the backup codes; TOTP and backup codes still log in', async () => {
  freshGuard();
  const { u, backup } = module.exports.alice;
  const pw = await passwordToken(u);
  assert.equal((await call('/2fa/setup', { idToken: pw })).body.error, 'verify_first', 'a password-only session cannot add a factor');
  skip(31);
  const s = await call('/2fa/sms/send', { idToken: pw });
  const v = await call('/2fa/verify', { idToken: pw, smsCode: s.body.debug_code });
  const mfa = await customSignIn(v.body.customToken);
  const app = await addApp(u, mfa);
  assert.deepEqual([app.on.keptBackupCodes, app.on.backupCodes.length, app.on.backupCodesLeft], [true, 0, 10], 'existing backup codes kept');
  const st = await call('/2fa/status', { idToken: mfa });
  assert.deepEqual([st.body.totp, st.body.sms.enabled, st.body.backupCodesLeft], [true, true, 10]);
  const pw2 = await passwordToken(u);
  const viaApp = await call('/2fa/verify', { idToken: pw2, code: totp(app.secret, nowStep() + 1) });
  assert.equal(viaApp.status, 200, 'TOTP still works ' + JSON.stringify(viaApp.body));
  const viaBackup = await call('/2fa/verify', { idToken: pw2, code: backup[0] });
  assert.deepEqual([viaBackup.status, viaBackup.body.usedBackupCode, viaBackup.body.backupCodesLeft], [200, true, 9], 'backup code still works');
  module.exports.alice.secret = app.secret; module.exports.alice.usedBackup = 1;
});

test('SMS 2FA turn off with a texted code (method sms): the app, backup codes and pxtfa stay', async () => {
  freshGuard();
  const { u, backup } = module.exports.alice;
  const pw = await passwordToken(u);
  skip(31);
  const s = await call('/2fa/sms/send', { idToken: pw });
  const wrong = await call('/2fa/disable', { idToken: pw, method: 'sms', smsCode: wrongOf(s.body.debug_code) });
  assert.deepEqual([wrong.status, wrong.body.error], [400, 'wrong_code']);
  const off = await call('/2fa/disable', { idToken: pw, method: 'sms', smsCode: s.body.debug_code });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.deepEqual([off.body.twoFactorOn, off.body.totp, off.body.smsOn], [true, true, false]);
  assert.equal((await accountAttrs(u.uid)).pxtfa, true, '2FA stays on with the app');
  const st = await call('/2fa/status', { idToken: pw });
  assert.deepEqual([st.body.sms.enabled, st.body.totp, st.body.backupCodesLeft], [false, true, 9]);
  assert.equal((await call('/2fa/sms/send', { idToken: pw })).status, 403, 'a password-only session cannot re-enroll SMS (verify_first)');
  assert.equal((await call('/2fa/verify', { idToken: pw, code: backup[1] })).status, 200, 'backup code still works');
});

test('Phone removed while SMS is the only method: SMS and 2FA turn off safely (nobody locked out) and the user is told', async () => {
  freshGuard();
  const { u } = await enableSms('sms_carol', '2025550111');
  assert.equal((await accountAttrs(u.uid)).pxtfa, true);
  await setPhone('sms_carol', '');
  const pw = await passwordToken(u);
  const st = await call('/2fa/status', { idToken: pw });
  assert.deepEqual([st.body.smsTurnedOff, st.body.twoFactorOn, st.body.sms.enabled, st.body.sms.offReason, st.body.backupCodesLeft], ['phone_removed', false, false, 'phone_removed', 0]);
  assert.equal((await accountAttrs(u.uid)).pxtfa, undefined, 'pxtfa cleared, so the next login needs no code');
  assert.equal(claimsOf(await passwordToken(u)).pxtfa, undefined);
  const again = await call('/2fa/status', { idToken: pw });
  assert.deepEqual([again.body.smsTurnedOff, again.body.sms.offReason], ['', 'phone_removed'], 'reason kept for the notice; not re-applied');
});

test('Phone changed while SMS and the app are on: SMS turns off, the app and backup codes keep working, the new number is never texted for sign-in', async () => {
  freshGuard();
  const { u, backup, mfaToken } = await enableSms('sms_dave', '2025550122');
  const app = await addApp(u, mfaToken);
  await setPhone('sms_dave', '2025550999');
  const pw = await passwordToken(u);
  const send = await call('/2fa/sms/send', { idToken: pw });
  assert.deepEqual([send.status, send.body.error, send.body.reason, send.body.twoFactorOn], [409, 'sms_off', 'phone_changed', true]);
  assert.equal((await accountAttrs(u.uid)).pxtfa, true, '2FA stays on (authenticator app)');
  assert.equal((await call('/2fa/verify', { idToken: pw, smsCode: '123456' })).body.error, 'wrong_code', 'texted codes no longer accepted');
  assert.equal((await call('/2fa/verify', { idToken: pw, code: totp(app.secret, nowStep() + 1) })).status, 200, 'TOTP works');
  assert.equal((await call('/2fa/verify', { idToken: pw, code: backup[0] })).status, 200, 'backup code works');
  const st = await call('/2fa/status', { idToken: pw });
  assert.deepEqual([st.body.sms.enabled, st.body.sms.offReason, st.body.sms.available, st.body.totp], [false, 'phone_changed', true, true]);
});

test('Phone changed between sending and checking a sign-in code: the code is refused and SMS turns off', async () => {
  freshGuard();
  const { u, backup } = await enableSms('sms_erin', '2025550133');
  const pw = await passwordToken(u);
  const s = await call('/2fa/sms/send', { idToken: pw });
  await setPhone('sms_erin', '2025550134');
  const v = await call('/2fa/verify', { idToken: pw, smsCode: s.body.debug_code });
  assert.deepEqual([v.status, v.body.error, v.body.reason, v.body.twoFactorOn], [409, 'sms_off', 'phone_changed', false]);
  assert.equal((await accountAttrs(u.uid)).pxtfa, undefined, 'SMS was the only method: 2FA off, not locked out');
  assert.equal((await call('/2fa/verify', { idToken: pw, code: backup[0] })).body.error, 'not_on');
});

test('SMS-only: turning everything off with a texted code clears pxtfa; a backup code also works to turn it off', async () => {
  freshGuard();
  const { u } = await enableSms('sms_fay', '2025550144');
  const pw = await passwordToken(u);
  const s = await call('/2fa/sms/send', { idToken: pw });
  const off = await call('/2fa/disable', { idToken: pw, smsCode: s.body.debug_code });
  assert.deepEqual([off.status, off.body.twoFactorOn], [200, false], JSON.stringify(off.body));
  assert.equal((await accountAttrs(u.uid)).pxtfa, undefined);
  freshGuard();
  const g = await enableSms('sms_gus', '2025550155');
  const pwg = await passwordToken(g.u);
  const offB = await call('/2fa/disable', { idToken: pwg, method: 'sms', code: g.backup[3] });
  assert.deepEqual([offB.status, offB.body.twoFactorOn], [200, false], 'backup code turns SMS (the only method) off');
  const af = await afDoc(g.u.uid);
  assert.ok(!af.smsOn && !af.backup, 'SMS fields and backup codes removed');
});

test('A Firestore read problem never turns SMS off', async () => {
  freshGuard();
  const { u } = await enableSms('sms_hal', '2025550166');
  const pw = await passwordToken(u);
  failPhoneReads = true;
  try {
    const st = await call('/2fa/status', { idToken: pw });
    assert.equal(st.status, 200);
    assert.deepEqual([st.body.sms.error, st.body.sms.enabled, st.body.twoFactorOn], [true, true, true]);
    assert.equal((await call('/2fa/sms/send', { idToken: pw })).status, 503);
  } finally { failPhoneReads = false; }
  assert.equal((await afDoc(u.uid)).smsOn.booleanValue, true, 'still on');
  assert.equal((await accountAttrs(u.uid)).pxtfa, true);
});

test('Production path (fake Twilio, no real call): Verify start/check use the profile number; unconfigured and Fraud Guard blocks are honest', async () => {
  freshGuard();
  const prod = { ...env, TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tok', TWILIO_VERIFY_SERVICE_SID: 'VAtest' };
  delete prod.SMS_MODE;
  const u = await makeUser('sms_ivy', '2025550177');
  const pw = await passwordToken(u);
  const none = { ...env }; delete none.SMS_MODE;
  const un = await call('/2fa/sms/send', { idToken: pw }, { env: none });
  assert.deepEqual([un.status, un.body.error], [503, 'sms_unavailable'], 'no Twilio secrets: honest, nothing sent');
  freshGuard();
  prod.GUARD = env.GUARD; // prod was copied before the reset; use the fresh limiter too
  twilio.calls.length = 0;
  twilio.next = (url) => url.endsWith('/Verifications') ? { status: 201, body: { status: 'pending' } } : { status: 200, body: { status: 'approved' } };
  const s = await call('/2fa/sms/send', { idToken: pw }, { env: prod });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.debug_code, undefined, 'no debug code outside test mode');
  assert.ok(twilio.calls[0].url.endsWith('/v2/Services/VAtest/Verifications'));
  assert.deepEqual(Object.fromEntries(new URLSearchParams(twilio.calls[0].body)), { To: '+12025550177', Channel: 'sms', CustomFriendlyName: 'Pixlynote' });
  const on = await call('/2fa/sms/enable', { idToken: pw, code: '424242' }, { env: prod });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.deepEqual(Object.fromEntries(new URLSearchParams(twilio.calls[1].body)), { To: '+12025550177', Code: '424242' }, 'check is unchanged (no friendly name)');
  // Sign-up SMS uses the same twilioVerifyStart helper.
  twilio.calls.length = 0;
  const signup = await call('/sms/send', { phone: '+1 (202) 555-0188' }, { env: prod, ip: '203.0.113.88' });
  assert.equal(signup.status, 200, 'signup send ' + JSON.stringify(signup.body));
  assert.equal(signup.body.debug_code, undefined, 'signup: no debug code outside test mode');
  assert.ok(twilio.calls[0].url.endsWith('/v2/Services/VAtest/Verifications'));
  assert.deepEqual(Object.fromEntries(new URLSearchParams(twilio.calls[0].body)), { To: '+12025550188', Channel: 'sms', CustomFriendlyName: 'Pixlynote' });
  twilio.next = () => ({ status: 403, body: { code: 60410 } });
  skip(31);
  const pw2 = await passwordToken(u);
  const blocked = await call('/2fa/sms/send', { idToken: pw2 }, { env: prod });
  assert.deepEqual([blocked.status, blocked.body.error], [403, 'sms_blocked']);
  twilio.next = () => ({ status: 200, body: { status: 'pending' } });
  assert.equal((await call('/2fa/verify', { idToken: pw2, smsCode: '111111' }, { env: prod })).body.error, 'wrong_code');
  twilio.next = null;
});
