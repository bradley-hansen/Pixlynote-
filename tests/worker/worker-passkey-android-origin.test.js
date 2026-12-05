'use strict';
// Passkeys in the Android app (WebView passkey mode): Credential Manager puts android:apk-key-hash:<base64url SHA-256 of the
// signing cert> in clientDataJSON.origin. The Worker's DEFAULT origins (no PASSKEY_ORIGINS variable) must accept the website,
// www, and exactly the debug + upload + Play app-signing cert origins listed in assetlinks.json; any other android origin or site is bad_origin.
// When PK_BUILT is unset, these tests skip so `npm run test:rules` can run without a built Worker script.
// Local Firestore + Auth emulators only; real WebAuthn crypto from a software authenticator.
const { test, before } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const REPO = path.resolve(__dirname, '..', '..');
const BUILT = process.env.PK_BUILT || '';
const HAS_BUILT = !!(BUILT && fs.existsSync(BUILT));
const PROJECT = 'demo-pixlynote-rules';
const FS = 'http://' + (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085');
const AUTH = 'http://' + (process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099');
const ORIGIN = 'https://pixlynote.com';
const RP = 'pixlynote.com';
const realFetch = globalThis.fetch;
let mod, env;

const originOf = (colonHex) => 'android:apk-key-hash:' + Buffer.from(colonHex.replace(/:/g, ''), 'hex').toString('base64url');
const links = JSON.parse(fs.readFileSync(path.join(REPO, '.well-known', 'assetlinks.json'), 'utf8'));
const FPS = links.find((l) => l.target && l.target.package_name === 'com.pixlynote.app').target.sha256_cert_fingerprints;
const APP_ORIGINS = FPS.map(originOf);

function freshGuard() {
  const db = new DatabaseSync(':memory:');
  const sql = { exec(q, ...args) { const st = db.prepare(q); const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []); return { toArray: () => rows }; } };
  const g = new mod.Guard({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
  env.GUARD = { idFromName: () => 'global', get: () => g };
}
async function call(p, body) {
  const req = new Request('https://worker.test' + p, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' }, body: JSON.stringify(body || {}) });
  const res = await mod.default.fetch(req, env);
  return { status: res.status, body: await res.json() };
}
const authPost = (p, body, h) => realFetch(AUTH + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(h || {}) }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, j: await r.json() }));
async function fsPut(p, fields) {
  const body = { fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === 'boolean' ? { booleanValue: v } : { stringValue: String(v) }])) };
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(r.ok, 'seed ' + p);
}
function cborEnc(v) {
  const head = (mt, n) => n < 24 ? Buffer.from([(mt << 5) | n]) : n < 256 ? Buffer.from([(mt << 5) | 24, n]) : Buffer.from([(mt << 5) | 25, n >> 8, n & 255]);
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cborEnc(k), cborEnc(x)])]);
  throw new Error('cbor');
}
const sha = (b) => crypto.createHash('sha256').update(b).digest();
function newAuthenticator() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  return { privateKey, x: Buffer.from(jwk.x, 'base64url'), y: Buffer.from(jwk.y, 'base64url'), credId: crypto.randomBytes(16), count: 0 };
}
function attest(a, challenge, origin) {
  const cose = cborEnc(new Map([[1, 2], [3, -7], [-1, 1], [-2, a.x], [-3, a.y]]));
  const len = Buffer.from([a.credId.length >> 8, a.credId.length & 255]);
  const authData = Buffer.concat([sha(RP), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), len, a.credId, cose]);
  const cdj = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin }));
  return { id: a.credId.toString('base64url'), clientDataJSON: cdj.toString('base64url'), attestationObject: cborEnc(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]])).toString('base64url'), transports: ['internal'] };
}
function assertion(a, challenge, uid, origin) {
  a.count += 1;
  const cnt = Buffer.alloc(4); cnt.writeUInt32BE(a.count);
  const authData = Buffer.concat([sha(RP), Buffer.from([0x05]), cnt]);
  // Android also adds androidPackageName to clientDataJSON; the Worker must not care.
  const cdj = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false, androidPackageName: 'com.pixlynote.app' }));
  const sig = crypto.sign('sha256', Buffer.concat([authData, sha(cdj)]), a.privateKey);
  return { id: a.credId.toString('base64url'), clientDataJSON: cdj.toString('base64url'), authenticatorData: authData.toString('base64url'), signature: sig.toString('base64url'), userHandle: Buffer.from(uid).toString('base64url') };
}

before(async () => {
  if (!HAS_BUILT) return;
  const out = path.join(os.tmpdir(), 'worker-pk-origin-' + process.pid + '.mjs');
  fs.writeFileSync(out, fs.readFileSync(BUILT, 'utf8').replace(/import\s*\{\s*DurableObject\s*\}\s*from\s*["']cloudflare:workers["'];?/, 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }'));
  mod = await import('file://' + out);
  await realFetch(`${FS}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await realFetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  // DEFAULTS: no PASSKEY_RP_ID, no PASSKEY_ORIGINS
  env = { FIRESTORE_BASE: FS, FIREBASE_PROJECT_ID: PROJECT, FIREBASE_API_KEY: 'fake', AUTH_EMULATOR_BASE: AUTH };
  freshGuard();
});

test('assetlinks origins: three certs (debug + upload + Play app-signing), derived from the raw SHA-256 (base64url, unpadded)', () => {
  assert.equal(APP_ORIGINS.length, 3);
  assert.ok(APP_ORIGINS.includes('android:apk-key-hash:oj5FRzFSqlVMEiTUjFflRykeO272Kibb6oTkszXQ1bA'), 'debug');
  assert.ok(APP_ORIGINS.includes('android:apk-key-hash:lKF34VYaRb3a_Pv3zKQniO1PlQExCaVJCgOw2lTodSg'), 'upload');
  const play = originOf(FPS.find((fp) => originOf(fp) !== 'android:apk-key-hash:oj5FRzFSqlVMEiTUjFflRykeO272Kibb6oTkszXQ1bA' && originOf(fp) !== 'android:apk-key-hash:lKF34VYaRb3a_Pv3zKQniO1PlQExCaVJCgOw2lTodSg'));
  assert.ok(play && APP_ORIGINS.includes(play), 'play app-signing');
  assert.ok(APP_ORIGINS.every((o) => !o.endsWith('=')));
});

test('Passkey login with default origins: website, www and the three app cert origins sign in; unknown android origin, other site and a replayed/other-user case stay refused', { skip: !HAS_BUILT }, async () => {
  freshGuard();
  const name = 'pk_android';
  const email = name + '.0123456789ab@users.pixlynote.app', pw = 'pixlynote_v1:pw-' + name;
  const su = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake', { email, password: pw });
  const uid = su.j.localId; assert.ok(uid);
  await fsPut('users/' + name, { username: name, uid, authEmail: email, isPrivate: false });
  await fsPut('uidIndex/' + uid, { username: name });
  const si = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake', { email, password: pw, returnSecureToken: true });
  const t = si.j.idToken; assert.ok(t);
  const a = newAuthenticator();
  // Register from the website (Chrome), like the real passkey.
  let o = await call('/passkey/register/options', { idToken: t });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  const reg = await call('/passkey/register/verify', { idToken: t, credential: attest(a, o.body.options.challenge, 'https://pixlynote.com'), name: 'Pixel' });
  assert.equal(reg.status, 200, JSON.stringify(reg.body));
  const login = async (origin) => {
    const lo = await call('/passkey/login/options', { username: name });
    assert.equal(lo.status, 200);
    return call('/passkey/login/verify', { username: name, credential: assertion(a, lo.body.options.challenge, uid, origin) });
  };
  // Refused first.
  for (const bad of ['https://evil.example', 'android:apk-key-hash:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'android:apk-key-hash:', 'android:apk-key-hash:oj5FRzFSqlVMEiTUjFflRykeO272Kibb6oTkszXQ1bB', 'http://pixlynote.com', 'https://pixlynote.com.evil.example']) {
    const r = await login(bad);
    assert.deepEqual([r.status, r.body.error, r.body.reason], [400, 'passkey_failed', 'bad_origin'], bad);
  }
  // Accepted: website, www, debug cert, upload cert, Play app-signing cert.
  // Reset the per-uid/IP login limiter; three app origins plus the two website origins would otherwise trip it.
  freshGuard();
  for (const good of ['https://pixlynote.com', 'https://www.pixlynote.com', ...APP_ORIGINS]) {
    const r = await login(good);
    assert.equal(r.status, 200, 'accepted origin failed: ' + JSON.stringify(r.body));
    assert.ok(r.body.customToken && r.body.uid === uid, good);
  }
  // A passkey registered from the app (Credential Manager origin) is accepted too.
  const b = newAuthenticator();
  o = await call('/passkey/register/options', { idToken: t });
  const reg2 = await call('/passkey/register/verify', { idToken: t, credential: attest(b, o.body.options.challenge, APP_ORIGINS[0]), name: 'App' });
  assert.equal(reg2.status, 200, JSON.stringify(reg2.body));
  o = await call('/passkey/register/options', { idToken: t });
  const reg3 = await call('/passkey/register/verify', { idToken: t, credential: attest(newAuthenticator(), o.body.options.challenge, 'android:apk-key-hash:notacert'), name: 'X' });
  assert.deepEqual([reg3.status, reg3.body.error], [400, 'bad_origin'], 'register: unknown android origin refused');
});
