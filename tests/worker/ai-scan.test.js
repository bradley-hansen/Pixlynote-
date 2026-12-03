'use strict';
// AI-generated photo label (COS-86, option B). Two layers:
//  1. Pure unit tests of tools/ai-scan/ai_scan_module.js: metadata detection and the decision core, with in-memory fakes (success AND failure).
//  2. Integration: the module is spliced into a copy of the deployed Worker (tools/ai-scan/patch_worker.py), then driven through
//     POST /ai/scan-post and the scheduled catch-up against the Firestore + Auth emulators and a local mock of the Gemini API. Never production.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const M = require('../../tools/ai-scan/ai_scan_module.js');

const REPO = path.resolve(__dirname, '..', '..');
const FIX = path.join(REPO, 'tests', 'fixtures', 'ai-scan');
const clean = fs.readFileSync(path.join(FIX, 'clean.jpg'));
const marked = fs.readFileSync(path.join(FIX, 'ai-marked.jpg'));
const u8 = (b) => new Uint8Array(b);
const dataUrl = (b, mime) => 'data:' + (mime || 'image/jpeg') + ';base64,' + Buffer.from(b).toString('base64');

// ---------- builders for other containers ----------
function jpegWith(segMarker, payload, base) {
  const b = base || clean; const p = Buffer.from(payload, 'latin1');
  return Buffer.concat([b.subarray(0, 2), Buffer.from([0xff, segMarker, (p.length + 2) >> 8, (p.length + 2) & 255]), p, b.subarray(2)]);
}
const xmpJpeg = (xml) => jpegWith(0xe1, 'http://ns.adobe.com/xap/1.0/\0' + xml);
function crc32(buf) { let c, crc = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function pngChunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, c]); }
function png(extraChunks) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), ...extraChunks, pngChunk('IDAT', Buffer.from([0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0, 0, 0, 4, 0, 1])), pngChunk('IEND', Buffer.alloc(0))]);
}
const text = (k, v) => pngChunk('tEXt', Buffer.from(k + '\0' + v, 'latin1'));
function webp(chunks) {
  const body = Buffer.concat(chunks.map(([t, d]) => { const h = Buffer.alloc(8); h.write(t, 0, 'latin1'); h.writeUInt32LE(d.length, 4); return Buffer.concat([h, d, d.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]); }));
  const h = Buffer.alloc(12); h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(4 + body.length, 4); h.write('WEBP', 8, 'latin1'); return Buffer.concat([h, body]);
}

// ---------- 1. metadata detection ----------
test('metadata: a clean photo has no AI marker', () => {
  const r = M.aiMetaDetect(u8(clean)); assert.equal(r.hit, false); assert.equal(r.label, ''); assert.deepEqual(r.reasons, []);
});
test('metadata: IPTC/XMP DigitalSourceType trainedAlgorithmicMedia (the fixture) is a hit', () => {
  const r = M.aiMetaDetect(u8(marked)); assert.equal(r.hit, true); assert.equal(r.label, 'ai'); assert.ok(r.reasons.some((x) => /^iptc:trainedAlgorithmicMedia/i.test(x)), r.reasons.join());
});
test('metadata: compositeWithTrainedAlgorithmicMedia (AI edit of a real photo) is a hit', () => {
  const r = M.aiMetaDetect(u8(xmpJpeg('<x:xmpmeta><rdf:Description Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia"/></x:xmpmeta>')));
  assert.equal(r.hit, true);
});
test('metadata: ordinary camera / editor metadata is not a hit (digitalCapture, Photoshop, camera Exif)', () => {
  assert.equal(M.aiMetaDetect(u8(xmpJpeg('<x:xmpmeta><rdf:Description Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/digitalCapture" xmp:CreatorTool="Adobe Photoshop 26.0"/></x:xmpmeta>'))).hit, false);
  assert.equal(M.aiMetaDetect(u8(jpegWith(0xe1, 'Exif\0\0MM\0*Canon EOS R5\0Software: Lightroom'))).hit, false);
});
test('metadata: a known AI tool in XMP CreatorTool is a hit', () => {
  const r = M.aiMetaDetect(u8(xmpJpeg('<x:xmpmeta><rdf:Description xmp:CreatorTool="Midjourney"/></x:xmpmeta>')));
  assert.equal(r.hit, true); assert.ok(r.reasons.includes('tool:midjourney'));
});
test('metadata: C2PA/JUMBF manifest that names an AI action or AI generator is a hit; a camera C2PA manifest is not', () => {
  const ai = M.aiMetaDetect(u8(jpegWith(0xeb, 'JP\0\0jumb\0\0c2pa c2pa.actions {"action":"c2pa.created","digitalSourceType":"http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"}')));
  assert.equal(ai.hit, true); assert.equal(ai.c2pa, true);
  const gen = M.aiMetaDetect(u8(jpegWith(0xeb, 'JP\0\0jumb\0\0c2pa claim_generator "OpenAI GPT-image-1"')));
  assert.equal(gen.hit, true);
  const cam = M.aiMetaDetect(u8(jpegWith(0xeb, 'JP\0\0jumb\0\0c2pa c2pa.actions {"action":"c2pa.created","digitalSourceType":"http://cv.iptc.org/newscodes/digitalsourcetype/digitalCapture"} claim_generator "Leica M11-P"')));
  assert.equal(cam.hit, false, 'a signed camera photo is not AI'); assert.equal(cam.c2pa, true);
});
test('metadata: PNG from Stable Diffusion (parameters chunk) and ComfyUI (prompt chunk) are hits; a plain PNG with a Software tag is not', () => {
  assert.equal(M.aiMetaDetect(u8(png([text('parameters', 'a cat\nNegative prompt: x\nSteps: 20, Sampler: Euler a, CFG scale: 7, Seed: 1')]))).hit, true);
  assert.equal(M.aiMetaDetect(u8(png([text('prompt', '{"3":{"class_type":"KSampler","inputs":{}}}')]))).hit, true);
  assert.equal(M.aiMetaDetect(u8(png([text('Software', 'GIMP 2.10'), text('parameters', 'just a note')]))).hit, false);
});
test('metadata: PNG caBX (C2PA) with trainedAlgorithmicMedia, and WebP XMP / C2PA chunks, are hits', () => {
  assert.equal(M.aiMetaDetect(u8(png([pngChunk('caBX', Buffer.from('jumb c2pa trainedAlgorithmicMedia'))]))).hit, true);
  assert.equal(M.aiMetaDetect(u8(webp([['XMP ', Buffer.from('<x:xmpmeta>DigitalSourceType trainedAlgorithmicMedia</x:xmpmeta>')]]))).hit, true);
  assert.equal(M.aiMetaDetect(u8(webp([['C2PA', Buffer.from('jumb c2pa OpenAI')]]))).hit, true);
  assert.equal(M.aiMetaDetect(u8(webp([['XMP ', Buffer.from('<x:xmpmeta>nothing</x:xmpmeta>')]]))).hit, false);
});
test('metadata: garbage, empty, truncated and null input never throw and are never a hit', () => {
  for (const x of [null, undefined, new Uint8Array(0), new Uint8Array([0xff, 0xd8, 0xff]), u8(clean.subarray(0, 200)), u8(Buffer.from('not an image at all')), u8(marked.subarray(0, 40))]) {
    const r = M.aiMetaDetect(x); assert.equal(r.hit, false);
  }
});
test('vision parser: accepts only a JSON probability between 0 and 1', () => {
  assert.equal(M.aiVisionParse('{"ai_probability": 0.93, "reasons": ["x"]}').score, 0.93);
  assert.equal(M.aiVisionParse('```json\n{"ai_probability":0}\n```').score, 0);
  for (const bad of ['', 'cannot tell', '{"ai_probability": 1.4}', '{"ai_probability": "high"}', '{"other": 1}', '{broken']) assert.equal(M.aiVisionParse(bad), null, bad);
});

// ---------- 2. decision core with fakes ----------
function world(opts) {
  opts = opts || {};
  const w = { posts: { 101: Object.assign({ author: 'alice', image: dataUrl(clean), aiScannedAt: 0, aiLabel: '', aiLabelSource: '', aiScanTries: 0 }, opts.post || {}) }, patches: [], visionCalls: 0, logs: [] };
  w.deps = {
    now: () => 1795000000000, threshold: opts.threshold, maxTries: opts.maxTries, log: (e) => w.logs.push(e),
    getPost: async (id) => { if (opts.failGet) throw new Error('down'); return w.posts[id] ? JSON.parse(JSON.stringify(w.posts[id])) : null; },
    mayScan: async (author, uid) => { if (opts.failOwner) throw new Error('down'); return author === 'alice' && uid === 'uid-alice'; },
    patchPost: async (id, f) => { if (opts.failPatch) throw new Error('PERMISSION_DENIED'); if (opts.deleted) return false; w.patches.push({ id, f }); Object.assign(w.posts[id], f); return true; },
    vision: async () => { w.visionCalls++; if (opts.visionThrows) throw new Error('boom'); return opts.vision || { ok: true, score: 0.1 }; },
  };
  w.run = (input) => M.aiScanCore(w.deps, Object.assign({ uid: 'uid-alice', postId: '101', head: null, system: false }, input || {}));
  return w;
}
test('core: clean photo + low score => scanned once, NO label, only scan markers written', async () => {
  const w = world({ vision: { ok: true, score: 0.12 } }); const r = await w.run();
  assert.equal(r.status, 200); assert.equal(r.body.label, null); assert.equal(r.body.scanned, true);
  assert.deepEqual(Object.keys(w.patches[0].f).sort(), ['aiScanScore', 'aiScannedAt']); assert.equal(w.visionCalls, 1);
});
test('core: clean photo + high score => "likely" label from the scan', async () => {
  const w = world({ vision: { ok: true, score: 0.93 } }); const r = await w.run();
  assert.equal(r.body.label, 'likely'); assert.equal(r.body.source, 'scan'); assert.equal(w.patches[0].f.aiLabel, 'likely'); assert.equal(w.patches[0].f.aiLabelSource, 'scan');
});
test('core: a score just under the threshold is not labeled; at the threshold it is; the threshold is tunable', async () => {
  assert.equal((await world({ vision: { ok: true, score: 0.79 } }).run()).body.label, null);
  assert.equal((await world({ vision: { ok: true, score: 0.8 } }).run()).body.label, 'likely');
  assert.equal((await world({ threshold: 0.95, vision: { ok: true, score: 0.9 } }).run()).body.label, null);
});
test('core: metadata in the stored photo => "ai" label and the vision scan is SKIPPED', async () => {
  const w = world({ post: { image: dataUrl(marked) } }); const r = await w.run();
  assert.equal(r.body.label, 'ai'); assert.equal(r.body.source, 'metadata'); assert.equal(w.visionCalls, 0, 'no model call when metadata already says AI');
});
test('core: metadata only in the original upload header the app sent => "ai", vision skipped', async () => {
  const w = world(); const r = await w.run({ head: u8(marked) });
  assert.equal(r.body.label, 'ai'); assert.equal(w.visionCalls, 0);
});
test('core: scanned once only: a second call returns the stored result and never re-scans or rewrites', async () => {
  const w = world({ vision: { ok: true, score: 0.95 } }); await w.run(); await w.run(); await w.run({ head: u8(clean) });
  assert.equal(w.visionCalls, 1); assert.equal(w.patches.length, 1);
  const r = await w.run(); assert.equal(r.body.already, true); assert.equal(r.body.label, 'likely');
});
test('core: a poster cannot clear a label by re-sending a clean header: the stored result wins', async () => {
  const w = world({ post: { image: dataUrl(marked) } }); await w.run(); const r = await w.run({ head: u8(clean) });
  assert.equal(r.body.label, 'ai'); assert.equal(w.patches.length, 1);
});
test('core FAILURE: vision error => post untouched except a try counter, response is OK with no label (never a false label)', async () => {
  const w = world({ vision: { ok: false, reason: 'upstream' } }); const r = await w.run();
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.label, null); assert.equal(r.body.pending, true);
  assert.deepEqual(w.patches[0].f, { aiScanTries: 1 }); assert.equal(w.posts[101].aiLabel, '');
});
test('core FAILURE: vision throws => same quiet outcome', async () => {
  const w = world({ visionThrows: true }); const r = await w.run();
  assert.equal(r.status, 200); assert.equal(r.body.label, null); assert.equal(w.posts[101].aiLabel, '');
});
test('core FAILURE: after the max number of failed scans it gives up quietly (marked scanned, still no label)', async () => {
  const w = world({ vision: { ok: false, reason: 'upstream' }, maxTries: 3 });
  await w.run(); await w.run(); const r = await w.run();
  assert.equal(r.body.scanned, true); assert.equal(r.body.label, null); assert.equal(w.posts[101].aiScanTries, 3); assert.ok(w.posts[101].aiScannedAt); assert.equal(w.posts[101].aiLabel, '');
  await w.run(); assert.equal(w.visionCalls, 3, 'no more attempts after giving up');
});
test('core FAILURE: no Gemini key or daily cap => pending with NO write at all (the catch-up retries later)', async () => {
  for (const reason of ['no_key', 'cap']) { const w = world({ vision: { ok: false, reason } }); const r = await w.run(); assert.equal(r.body.pending, true); assert.equal(w.patches.length, 0); }
});
test('core FAILURE: metadata still labels when the vision service is down', async () => {
  const w = world({ post: { image: dataUrl(marked) }, vision: { ok: false, reason: 'upstream' } }); const r = await w.run(); assert.equal(r.body.label, 'ai');
});
test('core FAILURE: the label write fails => 502 write_failed and nothing is claimed', async () => {
  const w = world({ failPatch: true, vision: { ok: true, score: 0.99 } }); const r = await w.run();
  assert.equal(r.status, 502); assert.equal(r.body.error, 'write_failed'); assert.equal(r.body.label, undefined);
});
test('core FAILURE: post deleted mid-scan => 404, nothing re-created', async () => {
  const w = world({ deleted: true, vision: { ok: true, score: 0.99 } }); const r = await w.run(); assert.equal(r.status, 404);
});
test('core: only the post owner (or a delegate) may start a scan; others get 403 and no model call', async () => {
  const w = world(); const r = await w.run({ uid: 'uid-mallory' }); assert.equal(r.status, 403); assert.equal(w.visionCalls, 0); assert.equal(w.patches.length, 0);
  assert.equal((await world({ failOwner: true }).run()).status, 502);
});
test('core: bad / missing input: invalid post id 400, missing post 404, lookup failure 502', async () => {
  assert.equal((await world().run({ postId: 'abc' })).status, 400);
  assert.equal((await world().run({ postId: '999' })).status, 404);
  assert.equal((await world({ failGet: true }).run()).status, 502);
});
test('core: a preset picture (not an uploaded data URL) and an oversize photo are marked scanned with no label and no model call', async () => {
  const w = world({ post: { image: 'assets/showcase/x/post-01.jpg' } }); const r = await w.run();
  assert.equal(r.body.label, null); assert.equal(w.visionCalls, 0); assert.ok(w.posts[101].aiScannedAt);
  const big = world({ post: { image: dataUrl(Buffer.concat([clean, Buffer.alloc(950000)])) } }); await big.run(); assert.equal(big.visionCalls, 0);
});
test('core: the system catch-up (no uid) scans a post without an owner check', async () => {
  const w = world({ vision: { ok: true, score: 0.9 } }); const r = await w.run({ uid: '', system: true }); assert.equal(r.body.label, 'likely');
});
test('sweep: scans only unscanned posts, within the batch size, and counts failures without throwing', async () => {
  const scanned = [];
  const deps = { batch: 2, listRecent: async () => [{ id: '1', aiScannedAt: 5 }, { id: '2', aiScannedAt: 0 }, { id: '3', aiScannedAt: 0 }, { id: '4', aiScannedAt: 0 }],
    scan: async (id) => { scanned.push(id); if (id === '2') throw new Error('x'); return { status: 200, body: { ok: true, scanned: true, label: 'likely' } }; } };
  const r = await M.aiScanSweepCore(deps, 1795000000000);
  assert.deepEqual(scanned, ['2', '3']); assert.equal(r.errors, 1); assert.equal(r.scanned, 1); assert.equal(r.labeled, 1);
  const bad = await M.aiScanSweepCore({ listRecent: async () => { throw new Error('query down'); }, scan: async () => ({}) }, 1); assert.equal(bad.errors, 1);
});

// ---------- 3. integration against the emulators with the patched Worker ----------
const BASES = [process.env.AI_SCAN_BASE, path.resolve(REPO, '..', 'twofa-session-fix-deploy', 'worker.stripe-live-twofa-session.js'), path.resolve(REPO, '..', 'worker', 'worker.live-10d06241.js')].filter(Boolean);
const BASE = BASES.find((p) => fs.existsSync(p)) || '';
const PROJECT = 'demo-pixlynote-rules';
const FS = 'http://' + (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085');
const AUTH = 'http://' + (process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099');
const ORIGIN = 'https://bradley-hansen.github.io';
const realFetch = globalThis.fetch;
let mod, env, OUT, gem, gemServer, gemCalls, gemMode;
const skip = BASE ? false : 'no deployed Worker source on this machine (set AI_SCAN_BASE)';

function freshGuard() {
  const db = new DatabaseSync(':memory:');
  const sql = { exec(q, ...args) { const st = db.prepare(q); const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []); return { toArray: () => rows }; } };
  const g = new mod.Guard({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
  env.GUARD = { idFromName: () => 'global', get: () => g };
}
const toFs = (v) => typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : Array.isArray(v) ? { arrayValue: { values: v.map(toFs) } } : (v && v.__ts) ? { timestampValue: v.__ts } : { stringValue: String(v) };
async function put(p, fields) {
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, toFs(v)])) }) });
  assert.ok(r.ok, 'seed ' + p + ' ' + r.status);
}
async function getPost(id) {
  const r = await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/posts/${id}`, { headers: { Authorization: 'Bearer owner' } });
  if (r.status === 404) return null;
  const f = (await r.json()).fields || {}; const o = {};
  for (const [k, v] of Object.entries(f)) o[k] = v.stringValue !== undefined ? v.stringValue : v.integerValue !== undefined ? Number(v.integerValue) : v.doubleValue !== undefined ? v.doubleValue : v.booleanValue !== undefined ? v.booleanValue : v.timestampValue !== undefined ? v.timestampValue : v;
  return o;
}
const authPost = (p, body) => realFetch(AUTH + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, j: await r.json() }));
async function makeUser(name, extra) {
  const email = name + '.0123456789ab@users.pixlynote.app', pw = 'pixlynote_v1:pw-' + name;
  const su = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake', { email, password: pw });
  const uid = su.j.localId; assert.ok(uid);
  await put('users/' + name, Object.assign({ username: name, uid, isPrivate: false }, extra || {}));
  await put('uidIndex/' + uid, { username: name });
  const si = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake', { email, password: pw, returnSecureToken: true });
  return { name, uid, token: si.j.idToken };
}
const seeded = new Set();
async function clearPosts() { for (const id of seeded) await realFetch(`${FS}/v1/projects/${PROJECT}/databases/(default)/documents/posts/${id}`, { method: 'DELETE', headers: { Authorization: 'Bearer owner' } }); seeded.clear(); }
const seedPost = (id, author, image, extra) => (seeded.add(id), put('posts/' + id, Object.assign({ id: Number(id), author, authorPrivate: false, image: dataUrl(image), caption: 'c' + id, createdAt: { __ts: new Date().toISOString() } }, extra || {})));
async function scan(user, postId, extra, origin) {
  const body = Object.assign({ postId, idToken: user && user.token }, extra || {});
  const res = await mod.default.fetch(new Request('https://worker.test/ai/scan-post', { method: 'POST', headers: { Origin: origin || ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' }, body: JSON.stringify(body) }), env);
  return { status: res.status, body: await res.json() };
}
let alice, mallory, deb, n = 5000;

before(async () => {
  if (skip) return;
  OUT = path.join(os.tmpdir(), 'worker-ai-scan-' + process.pid + '.mjs');
  execFileSync('python3', [path.join(REPO, 'tools', 'ai-scan', 'patch_worker.py'), BASE, OUT]);
  fs.writeFileSync(OUT, fs.readFileSync(OUT, 'utf8').replace(/import\s*\{\s*DurableObject\s*\}\s*from\s*["']cloudflare:workers["'];?/, 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }'));
  mod = await import('file://' + OUT);
  gemServer = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      gemCalls.push({ url: req.url, key: req.headers['x-goog-api-key'], body: b });
      const reply = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const cand = (t) => ({ candidates: [{ content: { parts: [{ text: t }] } }] });
      if (gemMode === 'error') return reply(500, { error: { status: 'INTERNAL' } });
      if (gemMode === 'garbage') return reply(200, cand('I am not able to tell.'));
      if (gemMode === 'ai') return reply(200, cand('{"ai_probability":0.94,"reasons":["skin too smooth"]}'));
      return reply(200, cand('{"ai_probability":0.04,"reasons":[]}'));
    });
  });
  await new Promise((r) => gemServer.listen(0, '127.0.0.1', r));
  gem = 'http://127.0.0.1:' + gemServer.address().port;
  await realFetch(`${FS}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await realFetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  env = { FIRESTORE_BASE: FS, FIREBASE_PROJECT_ID: PROJECT, FIREBASE_API_KEY: 'fake', AUTH_EMULATOR_BASE: AUTH, GEMINI_SECRET_KEY: 'test-key-not-real', GEMINI_BASE: gem };
  freshGuard();
  alice = await makeUser('alice');
  mallory = await makeUser('mallory');
  deb = await makeUser('deb');
  await put('users/alice', { username: 'alice', uid: alice.uid, isPrivate: false, delegateUids: [deb.uid] });
});
after(async () => { if (gemServer) gemServer.close(); });
const fresh = () => { gemCalls = []; gemMode = 'clean'; freshGuard(); env.GEMINI_SECRET_KEY = 'test-key-not-real'; return ++n; };

test('worker: the patch adds the route, keeps the old ones, adds no secret and no Node-only export', { skip }, () => {
  const src = fs.readFileSync(OUT, 'utf8'), base = fs.readFileSync(BASE, 'utf8');
  assert.ok(src.includes('"/ai/scan-post"')); assert.ok(!src.includes('module.exports'));
  for (const r of ['/ai/caption', '/ai/chat', '/promote/checkout', '/email', '/sync-subscription']) assert.ok(src.includes('"' + r + '"'), r);
  assert.equal((src.match(/refunds/g) || []).length, (base.match(/refunds/g) || []).length);
  const added = src.slice(src.indexOf('// ---------- AI-generated photo label'), src.indexOf('export default {'));
  assert.deepEqual([...new Set((added.match(/env\.[A-Z_]{4,}/g) || []))].sort(), ['env.AI_SCAN_DAILY', 'env.AI_SCAN_MAX_TRIES', 'env.AI_SCAN_SWEEP_BATCH', 'env.AI_SCAN_THRESHOLD', 'env.AUTH_EMULATOR_BASE', 'env.FIREBASE_PROJECT_ID', 'env.FIREBASE_SA_JSON', 'env.GEMINI_API_KEY', 'env.GEMINI_BASE', 'env.GEMINI_SECRET_KEY', 'env.GUARD'].sort());
});
test('worker e2e: a clean upload is scanned once by the vision model, gets NO label, and a second call does not scan again', { skip }, async () => {
  const id = fresh(); await seedPost(id, 'alice', clean);
  const r = await scan(alice, String(id), { head: clean.toString('base64') });
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.label, null); assert.equal(r.body.scanned, true);
  const p = await getPost(id); assert.equal(p.aiLabel, undefined); assert.ok(p.aiScannedAt > 0); assert.equal(p.caption, 'c' + id, 'post otherwise untouched'); assert.ok(p.image.startsWith('data:image/jpeg'));
  assert.equal(gemCalls.length, 1); assert.equal(gemCalls[0].key, 'test-key-not-real');
  assert.ok(JSON.parse(gemCalls[0].body).contents[0].parts[0].inline_data.data.length > 1000, 'the stored photo was sent');
  const again = await scan(alice, String(id)); assert.equal(again.body.already, true); assert.equal(gemCalls.length, 1);
});
test('worker e2e: the vision model says AI => "likely" label written by the Worker', { skip }, async () => {
  const id = fresh(); gemMode = 'ai'; await seedPost(id, 'alice', clean);
  const r = await scan(alice, String(id)); assert.equal(r.body.label, 'likely');
  const p = await getPost(id); assert.equal(p.aiLabel, 'likely'); assert.equal(p.aiLabelSource, 'scan'); assert.equal(p.aiScanScore, 0.94);
});
test('worker e2e: a metadata-marked photo is labeled "ai" with NO model call', { skip }, async () => {
  const id = fresh(); gemMode = 'ai'; await seedPost(id, 'alice', marked);
  const r = await scan(alice, String(id)); assert.equal(r.body.label, 'ai'); assert.equal(r.body.source, 'metadata'); assert.equal(gemCalls.length, 0);
  const p = await getPost(id); assert.equal(p.aiLabel, 'ai'); assert.equal(p.aiLabelSource, 'metadata');
});
test('worker e2e: markers only in the original file header sent by the app (stored copy was re-encoded clean) => "ai", no model call', { skip }, async () => {
  const id = fresh(); await seedPost(id, 'alice', clean);
  const r = await scan(alice, String(id), { head: marked.toString('base64') }); assert.equal(r.body.label, 'ai'); assert.equal(gemCalls.length, 0);
});
test('worker e2e FAILURE: the vision service errors => the post stays, no label, response OK; three failures give up quietly', { skip }, async () => {
  const id = fresh(); gemMode = 'error'; await seedPost(id, 'alice', clean);
  for (let i = 1; i <= 3; i++) {
    const r = await scan(alice, String(id)); assert.equal(r.status, 200); assert.equal(r.body.label, null);
    const p = await getPost(id); assert.equal(p.aiLabel, undefined); assert.equal(p.aiScanTries, i); assert.equal(p.caption, 'c' + id);
    assert.equal(!!p.aiScannedAt, i === 3);
  }
});
test('worker e2e FAILURE: the model returns unreadable text => no label, counted as a failed try', { skip }, async () => {
  const id = fresh(); gemMode = 'garbage'; await seedPost(id, 'alice', clean);
  const r = await scan(alice, String(id)); assert.equal(r.body.label, null); assert.equal((await getPost(id)).aiScanTries, 1);
});
test('worker e2e FAILURE: no Gemini key configured => nothing written, still no label, metadata still works', { skip }, async () => {
  const id = fresh(); delete env.GEMINI_SECRET_KEY; await seedPost(id, 'alice', clean);
  const r = await scan(alice, String(id)); assert.equal(r.body.pending, true); const p = await getPost(id); assert.equal(p.aiScannedAt, undefined); assert.equal(p.aiScanTries, undefined);
  const id2 = ++n; await seedPost(id2, 'alice', marked); assert.equal((await scan(alice, String(id2))).body.label, 'ai');
});
test('worker e2e: access control: no token 401, another account 403 (nothing written, no model call), bad origin 403, unknown post 404', { skip }, async () => {
  const id = fresh(); await seedPost(id, 'alice', clean);
  assert.equal((await scan(null, String(id))).status, 401);
  const m = await scan(mallory, String(id)); assert.equal(m.status, 403); assert.equal((await getPost(id)).aiScannedAt, undefined); assert.equal(gemCalls.length, 0);
  assert.equal((await scan(alice, String(id), {}, 'https://evil.example')).status, 403);
  assert.equal((await scan(alice, '99999999')).status, 404);
  assert.equal((await scan(alice, 'not-a-number')).status, 400);
  assert.equal((await scan(alice, String(id), { head: '***' })).status, 400);
});
test('worker e2e: a Privileged Access delegate of the owner may trigger the scan', { skip }, async () => {
  const id = fresh(); gemMode = 'ai'; await seedPost(id, 'alice', clean, { delegatedBy: 'deb' });
  const r = await scan(deb, String(id)); assert.equal(r.status, 200); assert.equal(r.body.label, 'likely');
});
test('worker e2e: catch-up sweep labels posts whose app never called the route, leaves scanned and old posts alone, runs on every cron tick', { skip }, async () => {
  await clearPosts(); // earlier tests left unscanned posts in the window; the sweep would (rightly) pick them up too
  const a = fresh(), b = ++n, c = ++n, old = ++n; gemMode = 'ai';
  await seedPost(a, 'alice', clean);             // unscanned -> scanned
  await seedPost(b, 'alice', marked);            // unscanned, metadata -> ai
  await seedPost(c, 'alice', clean, { aiScannedAt: 123 }); // already decided -> untouched
  await seedPost(old, 'alice', clean, { createdAt: { __ts: new Date(Date.now() - 10 * 86400000).toISOString() } }); // outside the window
  const pending = []; await mod.default.scheduled({ cron: '*/10 * * * *' }, env, { waitUntil: (p) => pending.push(p) }); await Promise.all(pending);
  assert.equal((await getPost(a)).aiLabel, 'likely'); assert.equal((await getPost(b)).aiLabel, 'ai');
  const pc = await getPost(c); assert.equal(pc.aiScannedAt, 123); assert.equal(pc.aiLabel, undefined);
  assert.equal((await getPost(old)).aiScannedAt, undefined); assert.equal(gemCalls.length, 1, 'only the clean unscanned post cost a model call');
});
test('worker e2e FAILURE: the catch-up sweep with the vision service down labels nothing and does not throw', { skip }, async () => {
  await clearPosts();
  const a = fresh(); gemMode = 'error'; await seedPost(a, 'alice', clean);
  const pending = []; await mod.default.scheduled({ cron: '0 8 * * *' }, env, { waitUntil: (p) => pending.push(p) }); await Promise.all(pending);
  const p = await getPost(a); assert.equal(p.aiLabel, undefined); assert.equal(p.aiScanTries, 1);
});
