'use strict';
// COS-86 follow-up: the Create post wizard PRE-check (POST /ai/check-image), FILE LABELS ONLY (no Gemini / no image model). Preview only, nothing deployed.
//  1. Pure unit tests of tools/ai-scan/ai_check_module.js against the scan module, including PARITY with the after-posting scan.
//  2. Integration: patch_check.py splices the pre-check into a copy of the LIVE Worker (AI_CHECK_BASE, default: the saved live e4e2a22d script),
//     and also REPLACES the old vision-based block in the currently deployed 4ca11eaf script; then drives POST /ai/check-image against the Auth
//     emulator with a mock Gemini server that must receive ZERO calls. Never production.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const REPO = path.resolve(__dirname, '..', '..');
const FIX = path.join(REPO, 'tests', 'fixtures', 'ai-scan');
const clean = fs.readFileSync(path.join(FIX, 'clean.jpg'));
const marked = fs.readFileSync(path.join(FIX, 'ai-marked.jpg'));
const dataUrl = (b, mime) => 'data:' + (mime || 'image/jpeg') + ';base64,' + Buffer.from(b).toString('base64');
const u8 = (b) => new Uint8Array(b);


// ---------- 1. unit: compose the two modules exactly as the patches do (test-export blocks removed) ----------
const strip = (s) => s.slice(0, s.indexOf('// <test-exports>')) + s.slice(s.indexOf('// </test-exports>') + '// </test-exports>'.length);
const scanSrc = strip(fs.readFileSync(path.join(REPO, 'tools', 'ai-scan', 'ai_scan_module.js'), 'utf8'));
const checkSrc = strip(fs.readFileSync(path.join(REPO, 'tools', 'ai-scan', 'ai_check_module.js'), 'utf8'));
const M = new Function('GEMINI_MODELS', 'DAY', 'HOUR', 'fsVal', 'fsGetDocAdmin', 'fsPatchExisting', 'fsAdminToken', 'fsBase', 'json', 'verifyFirebaseIdToken',
  scanSrc + '\n' + checkSrc + '\nreturn { aiScanCore, aiCheckCore, AI_CHECK_MAX_BODY, AI_SCAN_MAX_IMAGE };')(['m1', 'm2'], 86400, 3600, null, null, null, null, null, null, null);

function deps() { const d = { logs: [], log: (e) => d.logs.push(e) }; return d; }
const check = (d, image, head) => M.aiCheckCore(d, { image, head: head || null });

test('check: the module has no image-model code at all (no Gemini, no vision, no prompt, no key, no fetch)', () => {
  assert.ok(!/gemini|vision|generativelanguage|GEMINI_|AI_SCAN_PROMPT|aiScanGemini|fetch\(|threshold/i.test(checkSrc.replace(/\/\/[^\n]*/g, '')), 'no model code outside comments');
});
test('check: ordinary photo with no file labels => checked, no label', async () => {
  const d = deps(); const r = await check(d, dataUrl(clean));
  assert.equal(r.status, 200); assert.deepEqual(r.body, { ok: true, checked: true, label: null, source: null }); assert.deepEqual(d.logs, []);
});
test('check: file labels in the photo => "ai" via metadata', async () => {
  const d = deps(); const r = await check(d, dataUrl(marked));
  assert.deepEqual(r.body, { ok: true, checked: true, label: 'ai', source: 'metadata' }); assert.equal(d.logs[0].ai_check, 'metadata');
});
test('check: file labels only in the original header the app sent => "ai" via metadata', async () => {
  const d = deps(); const r = await check(d, dataUrl(clean), u8(marked));
  assert.equal(r.body.label, 'ai'); assert.equal(r.body.source, 'metadata');
});
test('check: it never answers "likely": only a file label can produce a label', async () => {
  for (const [img, head] of [[clean, null], [marked, null], [clean, marked], [Buffer.concat([clean, Buffer.alloc(950000)]), null]]) {
    const r = await check(deps(), dataUrl(img), head ? u8(head) : null); assert.ok(r.body.label === null || r.body.label === 'ai', String(r.body.label)); assert.equal(r.body.checked, true);
  }
});
test('check FAILURE: undecodable input => 400 invalid_image', async () => {
  for (const bad of [undefined, null, 42, '', 'not a data url', 'data:image/gif;base64,AAAA', 'data:image/jpeg;base64,', 'data:text/html;base64,PGI+', 'data:image/jpeg;base64,@@@@']) {
    const r = await check(deps(), bad); assert.equal(r.status, 400, String(bad)); assert.equal(r.body.error, 'invalid_image');
  }
  assert.equal((await check(deps(), 'data:image/jpeg;base64,a')).status, 400, 'invalid base64 length');
});
test('check: the log never holds the image', async () => {
  const d = deps(); const img = dataUrl(marked); await check(d, img, u8(marked));
  const b64 = img.split(',')[1]; assert.ok(!JSON.stringify(d.logs).includes(b64.slice(0, 64)), 'image bytes must not be logged');
});
test('PARITY: for every case the pre-check label equals what the after-posting file-label scan decides (the scan then also needs no model for these)', async () => {
  const cases = [['clean', clean, null], ['marked', marked, null], ['header marked', clean, marked]];
  for (const [name, img, head] of cases) {
    const c = await check(deps(), dataUrl(img), head ? u8(head) : null);
    const post = { author: 'alice', image: dataUrl(img), aiScannedAt: 0, aiScanTries: 0 }; let patch = null;
    const s = await M.aiScanCore({ now: () => 1, log() {}, getPost: async () => post, mayScan: async () => true, patchPost: async (id, f) => { patch = f; return true; }, vision: async () => ({ ok: false, reason: 'no_key' }) }, { uid: 'u', postId: '1', head: head ? u8(head) : null, system: false });
    if (c.body.label === 'ai') { assert.equal(s.body.label, 'ai', name); assert.equal(s.body.source, c.body.source, name); assert.equal(patch.aiLabelSource, 'metadata', name); }
    else assert.equal(s.body.label, null, name);
  }
});

// ---------- 2. integration with the patched LIVE Worker ----------
const BASES = [process.env.AI_CHECK_BASE, path.resolve(REPO, '..', 'ai-precheck-notes', 'live-worker-e4e2a22d.js'), path.resolve(REPO, '..', 'push-sender-notes', 'worker.passkey-android-origin-from-bdf0cd70.js')].filter(Boolean);
const BASE = BASES.find((p) => fs.existsSync(p)) || '';
const PROJECT = 'demo-pixlynote-rules';
const AUTH = 'http://' + (process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099');
const ORIGIN = 'https://bradley-hansen.github.io';
const realFetch = globalThis.fetch;
let mod, env, OUT, gemServer, gemCalls, gemMode, outbound;
const skip = BASE ? false : 'no live Worker source on this machine (set AI_CHECK_BASE)';

function freshGuard() {
  const db = new DatabaseSync(':memory:');
  const sql = { exec(q, ...args) { const st = db.prepare(q); const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []); return { toArray: () => rows }; } };
  const g = new mod.Guard({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
  env.GUARD = { idFromName: () => 'global', get: () => g };
}
const authPost = (p, body) => realFetch(AUTH + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, j: await r.json() }));
async function makeUser(name) {
  const email = name + '.0123456789ab@users.pixlynote.app', pw = 'pixlynote_v1:pw-' + name;
  const su = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake', { email, password: pw });
  assert.ok(su.j.localId);
  const si = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake', { email, password: pw, returnSecureToken: true });
  return { name, uid: su.j.localId, token: si.j.idToken };
}
async function call(user, body, o) {
  o = o || {};
  const raw = JSON.stringify(Object.assign({ idToken: user && user.token }, body));
  const res = await mod.default.fetch(new Request('https://worker.test' + (o.path || '/ai/check-image'), { method: o.method || 'POST', headers: Object.assign({ Origin: o.origin || ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': o.ip || '203.0.113.7' }, o.headers || {}), body: o.method === 'GET' ? undefined : raw }), env);
  let j = null; try { j = await res.json(); } catch (e) {}
  return { status: res.status, body: j };
}
let alice, bob, logs;
const origLog = console.log;

before(async () => {
  if (skip) return;
  OUT = path.join(os.tmpdir(), 'worker-ai-check-' + process.pid + '.mjs');
  execFileSync('python3', [path.join(REPO, 'tools', 'ai-scan', 'patch_check.py'), BASE, OUT]);
  fs.writeFileSync(OUT, fs.readFileSync(OUT, 'utf8').replace(/import\s*\{\s*DurableObject\s*\}\s*from\s*["']cloudflare:workers["'];?/, 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }'));
  mod = await import('file://' + OUT);
  gemServer = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      gemCalls.push({ url: req.url, key: req.headers['x-goog-api-key'], body: b });
      const reply = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const cand = (t) => ({ candidates: [{ content: { parts: [{ text: t }] } }] });
      // Like the real API: bytes that are not an image are refused
      try { const d = Buffer.from(JSON.parse(b).contents[0].parts[0].inline_data.data, 'base64'); if (!(d[0] === 0xff && d[1] === 0xd8)) return reply(400, { error: { status: 'INVALID_ARGUMENT', message: 'Unable to process input image' } }); } catch (e) { return reply(400, {}); }
      if (gemMode === 'error') return reply(500, { error: { status: 'INTERNAL' } });
      if (gemMode === 'garbage') return reply(200, cand('I am not able to tell.'));
      if (gemMode === 'ai') return reply(200, cand('{"ai_probability":0.94,"reasons":["skin too smooth"]}'));
      return reply(200, cand('{"ai_probability":0.04,"reasons":[]}'));
    });
  });
  await new Promise((r) => gemServer.listen(0, '127.0.0.1', r));
  const gem = 'http://127.0.0.1:' + gemServer.address().port;
  await realFetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  env = { FIREBASE_PROJECT_ID: PROJECT, FIREBASE_API_KEY: 'fake', AUTH_EMULATOR_BASE: AUTH, GEMINI_SECRET_KEY: 'test-key-not-real', GEMINI_BASE: gem };
  freshGuard();
  alice = await makeUser('alice'); bob = await makeUser('bob');
});
after(async () => { if (gemServer) gemServer.close(); console.log = origLog; globalThis.fetch = realFetch; if (OUT) fs.rmSync(OUT, { force: true }); });
function reset(mode) {
  gemCalls = []; gemMode = mode || 'clean'; logs = []; outbound = [];
  console.log = (...a) => { logs.push(a.join(' ')); };
  globalThis.fetch = (u, i) => { outbound.push(String(u && u.url || u)); return realFetch(u, i); };
}
const done = () => { console.log = origLog; globalThis.fetch = realFetch; };
const withB64 = (b) => dataUrl(b);

test('worker e2e: ordinary photo => checked, no label, and the ONLY outbound calls are the Auth lookup: zero Gemini, no Firestore', { skip }, async () => {
  freshGuard(); reset('clean'); const r = await call(alice, { image: withB64(clean), head: clean.toString('base64') }); done();
  assert.equal(r.status, 200); assert.deepEqual(r.body, { ok: true, checked: true, label: null, source: null }); assert.equal(gemCalls.length, 0, 'no Gemini call');
  assert.ok(outbound.length > 0 && outbound.every((u) => u.startsWith(AUTH + '/') && /accounts:lookup/.test(u)), 'only the Auth token lookup was touched: ' + outbound.join(' '));
});
test('worker e2e: file-label AI photo => label ai via metadata, no model call', { skip }, async () => {
  freshGuard(); reset('clean'); const r = await call(alice, { image: withB64(marked) }); done();
  assert.deepEqual(r.body, { ok: true, checked: true, label: 'ai', source: 'metadata' }); assert.equal(gemCalls.length, 0);
});
test('worker e2e: AI file labels only in the original header => label ai', { skip }, async () => {
  freshGuard(); reset('clean'); const r = await call(alice, { image: withB64(clean), head: marked.toString('base64') }); done();
  assert.equal(r.body.label, 'ai'); assert.equal(gemCalls.length, 0);
});
test('worker e2e: even when the mock Gemini would say "AI", an unlabeled photo gets NO label and Gemini is never called (no key needed either)', { skip }, async () => {
  freshGuard(); reset('ai'); const withKey = await call(alice, { image: withB64(clean) });
  const k = env.GEMINI_SECRET_KEY; delete env.GEMINI_SECRET_KEY; const noKey = await call(alice, { image: withB64(clean) }); env.GEMINI_SECRET_KEY = k; done();
  assert.deepEqual(withKey.body, { ok: true, checked: true, label: null, source: null }); assert.deepEqual(noKey.body, withKey.body); assert.equal(gemCalls.length, 0);
});
test('worker e2e FAILURE: an undecodable image / invalid data URL => 400 invalid_image, never a model call', { skip }, async () => {
  freshGuard(); reset('clean');
  const garbage = await call(alice, { image: 'data:image/jpeg;base64,' + Buffer.from('this is not a picture at all').toString('base64') });
  const bad = await call(alice, { image: 'hello' }); const none = await call(alice, {}); const gif = await call(alice, { image: 'data:image/gif;base64,AAAA' }); done();
  assert.equal(garbage.status, 200); assert.deepEqual(garbage.body, { ok: true, checked: true, label: null, source: null }, 'bytes with no file labels simply have none');
  assert.equal(bad.status, 400); assert.equal(bad.body.error, 'invalid_image'); assert.equal(none.status, 400); assert.equal(gif.status, 400); assert.equal(gemCalls.length, 0);
});

test('worker e2e: invalid head => 400, never touches the model', { skip }, async () => {
  freshGuard(); reset('clean'); const r = await call(alice, { image: withB64(clean), head: '***not base64***' }); done();
  assert.equal(r.status, 400); assert.equal(r.body.error, 'invalid_head'); assert.equal(gemCalls.length, 0);
});
test('worker e2e: sign-in is required (missing / garbage / expired-looking token => 401) and a wrong Origin is refused', { skip }, async () => {
  freshGuard(); reset('clean');
  const none = await call(null, { image: withB64(clean) }); const junk = await call({ token: 'x'.repeat(60) }, { image: withB64(clean) });
  const evil = await call(alice, { image: withB64(clean) }, { origin: 'https://evil.example' }); const get = await call(alice, {}, { method: 'GET' }); done();
  assert.equal(none.status, 401); assert.equal(junk.status, 401); assert.equal(evil.status, 403); assert.equal(get.status, 405); assert.equal(gemCalls.length, 0);
});
test('worker e2e: size limits: body over the limit => 413; a photo over the 900 KB ceiling => 400 (the app shows "couldn\'t check")', { skip }, async () => {
  freshGuard(); reset('clean');
  const huge = await call(alice, { image: 'data:image/jpeg;base64,' + 'A'.repeat(M.AI_CHECK_MAX_BODY + 10) });
  const big = await call(alice, { image: withB64(Buffer.concat([clean, Buffer.alloc(950000)])) }); done();
  assert.equal(huge.status, 413); assert.equal(big.status, 400); assert.equal(big.body.error, 'invalid_image'); assert.equal(gemCalls.length, 0);
});
test('worker e2e: other routes keep their old body limit (a 100 KB /ai/chat body is still refused)', { skip }, async () => {
  freshGuard(); reset('clean'); const r = await call(alice, { message: 'x'.repeat(100000) }, { path: '/ai/chat' }); done(); assert.equal(r.status, 413);
});
test('worker e2e: rate limits: per-user hourly cap (60) => 429; per-IP cap (90) => 429', { skip }, async () => {
  freshGuard(); reset('clean');
  let last; for (let i = 0; i < 61; i++) last = await call(bob, { image: withB64(marked) }, { ip: '198.51.100.' + (i % 50) });
  assert.equal(last.status, 429); assert.equal(last.body.error, 'rate_limited');
  freshGuard(); let ip; for (let i = 0; i < 91; i++) ip = await call(i % 2 ? alice : bob, { image: withB64(marked) }, { ip: '192.0.2.9' });
  done(); assert.equal(ip.status, 429); assert.equal(gemCalls.length, 0);
});
test('worker e2e: nothing about the photo is logged and the existing scan route is untouched', { skip }, async () => {
  freshGuard(); reset('ai'); const img = withB64(clean); const r = await call(alice, { image: img, head: clean.toString('base64') });
  const scan = await mod.default.fetch(new Request('https://worker.test/ai/scan-post', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ postId: '1', idToken: 'x'.repeat(40) }) }), env); done();
  assert.equal(r.body.label, null); assert.ok(!logs.join('\n').includes(img.split(',')[1].slice(0, 48)), 'no image bytes in logs');
  assert.equal(scan.status, 401);
});
test('worker e2e: the patch only adds (one old line, the body-limit ternary, is widened) and keeps every other route and the cron handlers', { skip }, async () => {
  const live = fs.readFileSync(BASE, 'utf8').split('\n'); const out = fs.readFileSync(OUT, 'utf8').split('\n'); const set = new Set(out);
  const removed = live.filter((l) => !set.has(l) && !/cloudflare:workers/.test(l)); assert.equal(removed.length, 1, removed.join('\n')); assert.match(removed[0], /const maxBody/);
  const src = fs.readFileSync(OUT, 'utf8');
  for (const k of ['/ai/scan-post', '/ai/caption', '/push/notify', 'aiScanScheduled', 'legacyTermsScheduled', 'android:apk-key-hash:oj5FRz', 'android:apk-key-hash:lKF34V', 'async scheduled(']) assert.ok(src.includes(k), k);
  assert.ok(!/CustomFriendlyName/.test(src));
});
// The Worker that is deployed now (4ca11eaf) has the earlier vision-based /ai/check-image. patch_check.py must be able to REPLACE just that block.
const DEPLOYED = [process.env.AI_CHECK_DEPLOYED, path.resolve(REPO, '..', 'ai-precheck-notes', 'worker.ai-precheck.js')].filter(Boolean).find((p) => fs.existsSync(p));
test('worker e2e: replace mode on the deployed 4ca11eaf script swaps only the pre-check block: no Gemini in it, nothing else changes', { skip: !DEPLOYED && 'deployed 4ca11eaf copy not on this machine' }, async () => {
  const out2 = path.join(os.tmpdir(), 'worker-ai-check-replace-' + process.pid + '.mjs');
  try {
    execFileSync('python3', [path.join(REPO, 'tools', 'ai-scan', 'patch_check.py'), DEPLOYED, out2]);
    const before = fs.readFileSync(DEPLOYED, 'utf8'), after = fs.readFileSync(out2, 'utf8');
    const blk = (s) => s.slice(s.indexOf('// ---------- AI-generated photo PRE-CHECK'), s.indexOf('\nexport default {\n'));
    assert.equal(before.replace(blk(before), '@@'), after.replace(blk(after), '@@'), 'everything outside the pre-check block is byte-identical');
    for (const k of ['async function handlePushNotify(', 'async function pushSendOne(', 'async function handleAiScanPost(']) assert.ok(after.includes(k), k);
    assert.ok(!/gemini|vision|GEMINI_|aiScanGemini/i.test(blk(after).replace(/\/\/[^\n]*/g, '')), 'no model code in the new block');
    assert.ok(/gemini/i.test(blk(before)), 'the old block did call Gemini');
    assert.ok(!/CustomFriendlyName/.test(after));
  } finally { fs.rmSync(out2, { force: true }); }
});
