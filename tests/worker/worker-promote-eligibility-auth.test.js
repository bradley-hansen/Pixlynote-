'use strict';

/**
 * Regression (Dec 7, 2026, live): a signed-in Plus account opened the Promote modal and
 * POST /promote/eligibility answered 401 sign_in_required, so free-list accounts never saw the free wording.
 * Cause: handlePromoteFreeStatus checked the Firebase ID token with verifyFirebaseIdToken, which calls
 * identitytoolkit accounts:lookup?key=<web key>. The site's web key is referrer-restricted, so Google refuses
 * that server-side call and every valid token was rejected. /promote/checkout verifies the token with
 * tfaVerifyIdToken (Google's public signing keys + service-account account lookup) and works.
 *
 * Production path: no AUTH_EMULATOR_BASE. The keyed accounts:lookup is mocked to answer 403 like production.
 * Tokens are real RS256 JWTs signed by a test key that the mocked Google key list publishes.
 * Set WORKER_ELIG_FILE to test a specific Worker file (defaults to the promote patch built from the repo).
 */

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
const PATCHP = path.join(REPO, 'tools', 'promote', 'patch_worker.py');
const PHASE2 = path.join(WDIR, 'worker.phase2.js');
const PROJECT = 'demo-pixlynote-rules';
const FS = 'http://' + (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085');
const ORIGIN = 'https://pixlynote.com';
const JWKS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let mod, env;
const realFetch = globalThis.fetch;
const sa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const signers = {};
const published = new Set();
const accounts = {};
const calls = { jwks: 0, keyed: 0, admin: 0 };
let jwksDown = false;
function addKey(kid) { signers[kid] = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }); published.add(kid); }

globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u === JWKS) {
    calls.jwks++;
    if (jwksDown) return new Response('{"error":"down"}', { status: 503 });
    const keys = [...published].map((kid) => ({ ...signers[kid].publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' }));
    return new Response(JSON.stringify({ keys }), { status: 200 });
  }
  if (u === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'owner', expires_in: 3600 }), { status: 200 });
  if (u.startsWith('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=')) {
    calls.keyed++; // production answer to a server-side call with the referrer-restricted web key
    return new Response(JSON.stringify({ error: { code: 403, message: 'Requests from referer <empty> are blocked.', status: 'PERMISSION_DENIED', details: [{ reason: 'API_KEY_HTTP_REFERRER_BLOCKED' }] } }), { status: 403 });
  }
  if (u === `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`) {
    calls.admin++;
    const ids = JSON.parse(opts.body).localId || [];
    const users = ids.map((id) => accounts[id]).filter(Boolean);
    return new Response(JSON.stringify(users.length ? { users } : {}), { status: 200 });
  }
  if (u.startsWith('https://')) throw new Error('unexpected network call in test: ' + u.split('?')[0]);
  return realFetch(url, opts);
};

const now = () => Math.floor(Date.now() / 1000);
function mint(uid, o) {
  o = o || {};
  const kid = o.kid || 'k1';
  const t = now();
  const enc = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
  const head = { alg: 'RS256', kid, typ: 'JWT' };
  const body = Object.assign({ iss: 'https://securetoken.google.com/' + PROJECT, aud: PROJECT, auth_time: t, user_id: uid, sub: uid, iat: t, exp: t + 3600 }, o.claims || {});
  const signing = enc(head) + '.' + enc(body);
  const sig = crypto.sign('sha256', Buffer.from(signing), signers[kid].privateKey);
  return signing + '.' + sig.toString('base64url');
}
const toVal = (v) => Array.isArray(v) ? { arrayValue: { values: v.map(toVal) } }
  : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : { stringValue: String(v) };
async function fsPut(p, fields) {
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, toVal(v)])) }) });
  assert.ok(r.ok, 'seed ' + p);
}
async function makeUser(name) {
  const uid = 'uid-elig-' + name;
  accounts[uid] = { localId: uid, email: name + '@users.pixlynote.app', validSince: String(now() - 86400 * 30) };
  await fsPut('users/' + name, { username: name, uid, isPrivate: false });
  await fsPut('uidIndex/' + uid, { username: name });
  return uid;
}
function freshGuard() {
  const db = new DatabaseSync(':memory:');
  const sql = { exec(q, ...args) { const st = db.prepare(q); const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []); return { toArray: () => rows }; } };
  const g = new mod.Guard({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
  env.GUARD = { idFromName: () => 'global', get: () => g };
}
async function post(p, body) {
  const req = new Request('https://worker.test' + p, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' }, body: JSON.stringify(body) });
  const res = await mod.default.fetch(req, env);
  return { status: res.status, body: await res.json() };
}
const eligibility = (username, idToken) => post('/promote/eligibility', { username, idToken });

before(async () => {
  // The patch is a one-shot text replacement: run it on the live Worker copy (which has tfaVerifyIdToken), never on phase2.
  const src = process.env.WORKER_ELIG_FILE || '';
  assert.ok(src && fs.existsSync(src), 'set WORKER_ELIG_FILE to the Worker file to test (e.g. the live Worker copy)');
  const out = path.join(os.tmpdir(), 'worker-elig-auth-' + process.pid + '.mjs');
  fs.writeFileSync(out, fs.readFileSync(src, 'utf8').replace(/import\s*\{\s*DurableObject\s*\}\s*from\s*["']cloudflare:workers["'];?/, 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }'));
  mod = await import('file://' + out);
  const saJson = JSON.stringify({ client_email: 'worker@pixlynote.test', private_key: sa.privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  // Production shape: no AUTH_EMULATOR_BASE; a web key is set but must not decide the answer.
  env = { FIRESTORE_BASE: FS, FIREBASE_PROJECT_ID: PROJECT, FIREBASE_API_KEY: 'AIza-test-web-key-referrer-restricted', FIREBASE_SA_JSON: saJson };
  addKey('k1');
  freshGuard();
  await fsPut('promoteSettings/exempt', { usernames: ['elig_free'] });
});
after(() => { globalThis.fetch = realFetch; });

test('eligibility (production path): a signed-in free-list account gets {free:true} although the keyed web-key lookup is refused', async () => {
  freshGuard();
  const uid = await makeUser('elig_free');
  const k = calls.keyed;
  const r = await eligibility('elig_free', mint(uid));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.ok, r.body.free], [true, true]);
  assert.equal(calls.keyed, k, 'does not depend on accounts:lookup?key=');
});

test('eligibility (production path): a signed-in paid account gets {free:false}', async () => {
  freshGuard();
  const uid = await makeUser('elig_paid');
  const r = await eligibility('elig_paid', mint(uid));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.ok, r.body.free], [true, false]);
});

test('eligibility: missing, garbage, expired, forged or wrong-project tokens are still 401 sign_in_required; another account is 403 not_owner', async () => {
  freshGuard();
  const uid = await makeUser('elig_bad');
  const other = await makeUser('elig_other');
  const t = now();
  for (const [label, tok] of Object.entries({ empty: '', garbage: 'x'.repeat(40), expired: mint(uid, { claims: { iat: t - 7200, exp: t - 3600 } }), wrongAud: mint(uid, { claims: { aud: 'someone-else' } }) })) {
    const r = await eligibility('elig_bad', tok);
    assert.equal(r.status, 401, label + ' ' + JSON.stringify(r.body));
    assert.equal(r.body.error, 'sign_in_required', label);
  }
  const r = await eligibility('elig_bad', mint(other));
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(r.body.error, 'not_owner');
});

test('eligibility fails safely: Google key list unreachable -> 503 auth_unavailable, not 401', async () => {
  freshGuard();
  const uid = await makeUser('elig_down');
  addKey('k_down');
  jwksDown = true;
  try {
    const r = await eligibility('elig_down', mint(uid, { kid: 'k_down' }));
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.equal(r.body.error, 'auth_unavailable');
  } finally { jwksDown = false; }
});
