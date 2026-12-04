'use strict';
// AI-generated photo label (COS-86), FILE LABELS ONLY (the Gemini vision scan was removed). Two layers:
//  1. Pure unit tests of tools/ai-scan/ai_scan_module.js: metadata detection and the decision core, with in-memory fakes (success AND failure).
//  2. Integration: the module is spliced into a copy of the deployed Worker (tools/ai-scan/patch_worker.py), then driven through
//     POST /ai/scan-post and the scheduled catch-up against the Firestore + Auth emulators; a mock Gemini server is running and must receive ZERO calls. Never production.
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

// ---------- 2. decision core with fakes ----------
function world(opts) {
  opts = opts || {};
  const w = { posts: { 101: Object.assign({ author: 'alice', image: dataUrl(clean), aiScannedAt: 0, aiLabel: '', aiLabelSource: '' }, opts.post || {}) }, patches: [], logs: [] };
  w.deps = {
    now: () => 1795000000000, log: (e) => w.logs.push(e),
    getPost: async (id) => { if (opts.failGet) throw new Error('down'); return w.posts[id] ? JSON.parse(JSON.stringify(w.posts[id])) : null; },
    mayScan: async (author, uid) => { if (opts.failOwner) throw new Error('down'); return author === 'alice' && uid === 'uid-alice'; },
    patchPost: async (id, f) => { if (opts.failPatch) throw new Error('PERMISSION_DENIED'); if (opts.deleted) return false; w.patches.push({ id, f }); Object.assign(w.posts[id], f); return true; },
  };
  w.run = (input) => M.aiScanCore(w.deps, Object.assign({ uid: 'uid-alice', postId: '101', head: null, system: false }, input || {}));
  return w;
}
test('core: the module has no image-model code (no Gemini, no vision, no prompt, no key use, no fetch)', () => {
  const code = fs.readFileSync(path.join(REPO, 'tools', 'ai-scan', 'ai_scan_module.js'), 'utf8').replace(/\/\/[^\n]*/g, '');
  assert.ok(!/gemini|generativelanguage|GEMINI_|aiScanGemini|inline_data|x-goog|vision|AI_SCAN_PROMPT|threshold/i.test(code));
  assert.deepEqual(Object.keys(M).sort(), ['AI_SCAN_FIELDS', 'aiMetaDetect', 'aiParseDataUrl', 'aiScanCore', 'aiScanSweepCore']);
});
test('core: clean photo (no file labels) => scanned once, NO label, only the scanned marker written', async () => {
  const w = world(); const r = await w.run();
  assert.equal(r.status, 200); assert.equal(r.body.label, null); assert.equal(r.body.scanned, true);
  assert.deepEqual(Object.keys(w.patches[0].f), ['aiScannedAt']);
});
test('core: file labels in the stored photo => "ai" label from metadata', async () => {
  const w = world({ post: { image: dataUrl(marked) } }); const r = await w.run();
  assert.equal(r.body.label, 'ai'); assert.equal(r.body.source, 'metadata'); assert.deepEqual(w.patches[0].f, { aiLabel: 'ai', aiLabelSource: 'metadata', aiScannedAt: 1795000000000 });
});
test('core: file labels only in the original upload header the app sent => "ai"', async () => {
  const w = world(); const r = await w.run({ head: u8(marked) });
  assert.equal(r.body.label, 'ai'); assert.equal(r.body.source, 'metadata');
});
test('core: scanned once only: a second call returns the stored result and never rewrites', async () => {
  const w = world({ post: { image: dataUrl(marked) } }); await w.run(); await w.run(); await w.run({ head: u8(clean) });
  assert.equal(w.patches.length, 1);
  const r = await w.run(); assert.equal(r.body.already, true); assert.equal(r.body.label, 'ai');
});
test('core: a label written earlier by the removed Gemini scan ("likely") is still reported and never rewritten', async () => {
  const w = world({ post: { aiScannedAt: 5, aiLabel: 'likely', aiLabelSource: 'scan' } }); const r = await w.run();
  assert.equal(r.body.label, 'likely'); assert.equal(r.body.already, true); assert.equal(w.patches.length, 0);
});
test('core: a poster cannot clear a label by re-sending a clean header: the stored result wins', async () => {
  const w = world({ post: { image: dataUrl(marked) } }); await w.run(); const r = await w.run({ head: u8(clean) });
  assert.equal(r.body.label, 'ai'); assert.equal(w.patches.length, 1);
});
test('core FAILURE: the label write fails => 502 write_failed and nothing is claimed', async () => {
  const w = world({ failPatch: true, post: { image: dataUrl(marked) } }); const r = await w.run();
  assert.equal(r.status, 502); assert.equal(r.body.error, 'write_failed'); assert.equal(r.body.label, undefined);
});
test('core FAILURE: post deleted mid-scan => 404, nothing re-created', async () => {
  const w = world({ deleted: true, post: { image: dataUrl(marked) } }); const r = await w.run(); assert.equal(r.status, 404);
});
test('core: only the post owner (or a delegate) may start a scan; others get 403 and nothing is written', async () => {
  const w = world(); const r = await w.run({ uid: 'uid-mallory' }); assert.equal(r.status, 403); assert.equal(w.patches.length, 0);
  assert.equal((await world({ failOwner: true }).run()).status, 502);
});
test('core: bad / missing input: invalid post id 400, missing post 404, lookup failure 502', async () => {
  assert.equal((await world().run({ postId: 'abc' })).status, 400);
  assert.equal((await world().run({ postId: '999' })).status, 404);
  assert.equal((await world({ failGet: true }).run()).status, 502);
});
test('core: a preset picture (not an uploaded data URL) is marked scanned with no label', async () => {
  const w = world({ post: { image: 'assets/showcase/x/post-01.jpg' } }); const r = await w.run();
  assert.equal(r.body.label, null); assert.ok(w.posts[101].aiScannedAt);
});
test('core: the system catch-up (no uid) scans a post without an owner check', async () => {
  const w = world({ post: { image: dataUrl(marked) } }); const r = await w.run({ uid: '', system: true }); assert.equal(r.body.label, 'ai');
});
test('sweep: scans only unscanned posts, within the batch size, and counts failures without throwing', async () => {
  const scanned = [];
  const deps = { batch: 2, listRecent: async () => [{ id: '1', aiScannedAt: 5 }, { id: '2', aiScannedAt: 0 }, { id: '3', aiScannedAt: 0 }, { id: '4', aiScannedAt: 0 }],
    scan: async (id) => { scanned.push(id); if (id === '2') throw new Error('x'); return { status: 200, body: { ok: true, scanned: true, label: 'ai' } }; } };
  const r = await M.aiScanSweepCore(deps, 1795000000000);
  assert.deepEqual(scanned, ['2', '3']); assert.equal(r.errors, 1); assert.equal(r.scanned, 1); assert.equal(r.labeled, 1);
  const bad = await M.aiScanSweepCore({ listRecent: async () => { throw new Error('query down'); }, scan: async () => ({}) }, 1); assert.equal(bad.errors, 1);
});

// ---------- 3. integration against the emulators with the patched Worker ----------
// Base for the ADD-the-scan patch: a Worker that does not have the scan yet. (The deployed Worker already has the old Gemini-based scan; that case is the replace test below.)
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


test('worker: the patch adds the route, keeps the old ones, adds no secret and no Node-only export; its env use is only the Firebase/Auth ones', { skip }, () => {
  const src = fs.readFileSync(OUT, 'utf8'), base = fs.readFileSync(BASE, 'utf8');
  assert.ok(src.includes('"/ai/scan-post"')); assert.ok(!src.includes('module.exports'));
  for (const r of ['/ai/caption', '/ai/chat', '/promote/checkout', '/email', '/sync-subscription']) assert.ok(src.includes('"' + r + '"'), r);
  assert.equal((src.match(/refunds/g) || []).length, (base.match(/refunds/g) || []).length);
  const added = src.slice(src.indexOf('// ---------- AI-generated photo label'), src.indexOf('export default {'));
  assert.deepEqual([...new Set((added.match(/env\.[A-Z_]{4,}/g) || []))].sort(), ['env.AI_SCAN_SWEEP_BATCH', 'env.AUTH_EMULATOR_BASE', 'env.FIREBASE_PROJECT_ID', 'env.FIREBASE_SA_JSON', 'env.GUARD']);
  assert.ok(!/gemini|GEMINI_|generativelanguage/i.test(added.replace(/\/\/[^\n]*/g, '')), 'no model code in the added block');
});
test('worker e2e: a clean upload gets NO label, is marked scanned once, and Gemini is never called (even with a key and a mock that would say AI)', { skip }, async () => {
  const id = fresh(); gemMode = 'ai'; await seedPost(id, 'alice', clean);
  const r = await scan(alice, String(id), { head: clean.toString('base64') });
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.label, null); assert.equal(r.body.scanned, true);
  const p = await getPost(id); assert.equal(p.aiLabel, undefined); assert.ok(p.aiScannedAt > 0); assert.equal(p.aiScanScore, undefined); assert.equal(p.aiScanTries, undefined);
  assert.equal(p.caption, 'c' + id, 'post otherwise untouched'); assert.ok(p.image.startsWith('data:image/jpeg'));
  assert.equal(gemCalls.length, 0, 'no Gemini call');
  const again = await scan(alice, String(id)); assert.equal(again.body.already, true); assert.equal(gemCalls.length, 0);
});
test('worker e2e: a photo with file labels is labeled "ai" (metadata) by the Worker, no model call', { skip }, async () => {
  const id = fresh(); gemMode = 'ai'; await seedPost(id, 'alice', marked);
  const r = await scan(alice, String(id)); assert.equal(r.body.label, 'ai'); assert.equal(r.body.source, 'metadata'); assert.equal(gemCalls.length, 0);
  const p = await getPost(id); assert.equal(p.aiLabel, 'ai'); assert.equal(p.aiLabelSource, 'metadata');
});
test('worker e2e: labels only in the original file header sent by the app (stored copy was re-encoded clean) => "ai", no model call', { skip }, async () => {
  const id = fresh(); await seedPost(id, 'alice', clean);
  const r = await scan(alice, String(id), { head: marked.toString('base64') }); assert.equal(r.body.label, 'ai'); assert.equal(gemCalls.length, 0);
});
test('worker e2e: no Gemini key configured changes nothing (it is not used)', { skip }, async () => {
  const id = fresh(); delete env.GEMINI_SECRET_KEY; await seedPost(id, 'alice', clean);
  const r = await scan(alice, String(id)); assert.equal(r.body.label, null); assert.equal(r.body.scanned, true);
  const id2 = ++n; await seedPost(id2, 'alice', marked); assert.equal((await scan(alice, String(id2))).body.label, 'ai');
});
test('worker e2e: access control: no token 401, another account 403 (nothing written), bad origin 403, unknown post 404', { skip }, async () => {
  const id = fresh(); await seedPost(id, 'alice', clean);
  assert.equal((await scan(null, String(id))).status, 401);
  const m = await scan(mallory, String(id)); assert.equal(m.status, 403); assert.equal((await getPost(id)).aiScannedAt, undefined); assert.equal(gemCalls.length, 0);
  assert.equal((await scan(alice, String(id), {}, 'https://evil.example')).status, 403);
  assert.equal((await scan(alice, '99999999')).status, 404);
  assert.equal((await scan(alice, 'not-a-number')).status, 400);
  assert.equal((await scan(alice, String(id), { head: '***' })).status, 400);
});
test('worker e2e: a Privileged Access delegate of the owner may trigger the scan', { skip }, async () => {
  const id = fresh(); await seedPost(id, 'alice', marked, { delegatedBy: 'deb' });
  const r = await scan(deb, String(id)); assert.equal(r.status, 200); assert.equal(r.body.label, 'ai');
});
test('worker e2e: catch-up sweep labels posts whose app never called the route, leaves scanned and old posts alone, runs on every cron tick, no Gemini', { skip }, async () => {
  await clearPosts(); // earlier tests left unscanned posts in the window; the sweep would (rightly) pick them up too
  const a = fresh(), b = ++n, c = ++n, old = ++n; gemMode = 'ai';
  await seedPost(a, 'alice', clean);             // unscanned, no labels -> marked scanned, no label
  await seedPost(b, 'alice', marked);            // unscanned, file labels -> ai
  await seedPost(c, 'alice', clean, { aiScannedAt: 123, aiLabel: 'likely', aiLabelSource: 'scan' }); // already decided (older Gemini label) -> untouched
  await seedPost(old, 'alice', clean, { createdAt: { __ts: new Date(Date.now() - 10 * 86400000).toISOString() } }); // outside the window
  const pending = []; await mod.default.scheduled({ cron: '*/10 * * * *' }, env, { waitUntil: (p) => pending.push(p) }); await Promise.all(pending);
  const pa = await getPost(a); assert.equal(pa.aiLabel, undefined); assert.ok(pa.aiScannedAt > 0); assert.equal((await getPost(b)).aiLabel, 'ai');
  const pc = await getPost(c); assert.equal(pc.aiScannedAt, 123); assert.equal(pc.aiLabel, 'likely');
  assert.equal((await getPost(old)).aiScannedAt, undefined); assert.equal(gemCalls.length, 0, 'the sweep never calls Gemini');
});
// The deployed Worker (4ca11eaf) has the Gemini-based scan and pre-check. patch_metadata_only.py must swap just those two blocks.
const DEPLOYED = [process.env.AI_CHECK_DEPLOYED, path.resolve(REPO, '..', 'ai-precheck-notes', 'worker.ai-precheck.js')].filter(Boolean).find((p) => fs.existsSync(p));
test('worker e2e: patch_metadata_only.py on the deployed 4ca11eaf script removes the Gemini scan and nothing else; routes, bindings text and cron wiring stay', { skip: !DEPLOYED && 'deployed 4ca11eaf copy not on this machine' }, async () => {
  const out2 = path.join(os.tmpdir(), 'worker-ai-meta-only-' + process.pid + '.mjs');
  try {
    execFileSync('python3', [path.join(REPO, 'tools', 'ai-scan', 'patch_metadata_only.py'), DEPLOYED, out2]);
    const before = fs.readFileSync(DEPLOYED, 'utf8'), after = fs.readFileSync(out2, 'utf8');
    const S = '// ---------- AI-generated photo label (COS-86', C = '// ---------- AI-generated photo PRE-CHECK', E = '\nexport default {\n';
    // exactly the two AI label blocks: the scan block ends where aiScanScheduled ends; the pre-check block ends at the default export.
    // Everything else between them (the push sender!) is NOT part of either block and must come through byte-identical.
    const split = (t) => { const s0 = t.indexOf(S), sc = t.indexOf('async function aiScanScheduled('), s1 = t.indexOf('\n}\n', sc) + 3, c0 = t.indexOf(C), c1 = t.indexOf(E);
      return { scan: t.slice(s0, s1), mid: t.slice(s1, c0), check: t.slice(c0, c1), outside: t.slice(0, s0) + '@@SCAN@@' + t.slice(s1, c0) + '@@CHECK@@' + t.slice(c1) }; };
    const B = split(before), A = split(after);
    assert.equal(B.outside, A.outside, 'everything outside the two AI label blocks is byte-identical');
    assert.equal(B.mid, A.mid, 'whatever sits between the blocks (the push sender) is untouched');
    for (const k of ['async function handlePushNotify(', 'async function pushSendOne(', 'const PUSH_KINDS']) assert.ok(after.includes(k), k);
    const blk = (t) => split(t).scan + split(t).check;
    assert.ok(/generativelanguage|inline_data/.test(blk(before)), 'the old blocks did send photos to Gemini');
    assert.ok(!/generativelanguage|GEMINI_|inline_data|x-goog-api-key|AI_SCAN_PROMPT/.test(blk(after).replace(/\/\/[^\n]*/g, '')), 'the new blocks have no model code');
    // the /ai/caption and /ai/chat Gemini code (a separate feature) is untouched
    assert.equal((before.match(/callGemini\(/g) || []).length, (after.match(/callGemini\(/g) || []).length);
    for (const k of ['"/ai/scan-post"', '"/ai/check-image"', '"/ai/caption"', '"/ai/chat"', 'aiScanScheduled(event, env)', 'legacyTermsScheduled(event, env)', 'android:apk-key-hash:oj5FRz', 'async scheduled(']) assert.ok(after.includes(k), k);
    assert.ok(!/CustomFriendlyName/.test(after));
  } finally { fs.rmSync(out2, { force: true }); }
});
