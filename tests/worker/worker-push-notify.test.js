'use strict';
// Push sender (preview): POST /push/notify against the local Firestore + Auth emulators only.
// Every request to FCM (https://fcm.googleapis.com) is intercepted here by a fake, so no real push is ever sent and
// real Google services are never called. The Worker under test is the LIVE script (version 1cc7bc6d) plus the push
// module, built by tools/push/build_from_live.py.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const REPO = path.resolve(__dirname, '..', '..');
const BASE = process.env.PUSH_BASE || path.resolve(REPO, '..', 'worker', 'worker.live-1cc7bc6d.js');
const BUILT = process.env.PUSH_BUILT || ''; // optional: test an already built payload
const PROJECT = 'demo-pixlynote-rules';
const FS = 'http://' + (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085');
const AUTH = 'http://' + (process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099');
const ORIGIN = 'https://pixlynote.com';
const DOCS = `${FS}/v1/projects/${PROJECT}/databases/(default)/documents`;

let mod, env, OUT;
const realFetch = globalThis.fetch;
const realNow = Date.now;
let clockOffset = 0;
Date.now = () => realNow() + clockOffset;
const fcm = { calls: [], next: null };
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.startsWith('https://fcm.googleapis.com/')) {
    const body = JSON.parse(String((opts && opts.body) || '{}'));
    fcm.calls.push({ url: u, headers: opts && opts.headers, body });
    const r = fcm.next ? fcm.next(body.message, fcm.calls.length) : { status: 200, body: { name: 'projects/x/messages/1' } };
    return new Response(JSON.stringify(r.body), { status: r.status });
  }
  if (u.startsWith('https://')) throw new Error('unexpected network call in test: ' + u.split('?')[0]);
  return realFetch(url, opts);
};

function freshGuard() {
  const db = new DatabaseSync(':memory:');
  const sql = { exec(q, ...args) { const st = db.prepare(q); const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []); return { toArray: () => rows }; } };
  const g = new mod.Guard({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
  env.GUARD = { idFromName: () => 'global', get: () => g };
  clockOffset = 0; fcm.calls = []; fcm.next = null;
}
let ipN = 10;
async function call(body, o) {
  o = o || {};
  const req = new Request('https://worker.test/push/notify', { method: 'POST', headers: { Origin: o.origin || ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': o.ip || '203.0.113.' + (ipN++ % 200 + 10) }, body: JSON.stringify(body) });
  const res = await mod.default.fetch(req, o.env || env);
  return { status: res.status, body: await res.json() };
}
const authPost = (p, body, h) => realFetch(AUTH + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(h || {}) }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, j: await r.json() }));

// JS value -> Firestore REST value
function fv(v) {
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (v && v.__ts) return { timestampValue: new Date(v.__ts).toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(fv) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fv(x)])) } };
}
async function put(p, obj) {
  const r = await realFetch(`${DOCS}/${p}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: fv(obj).mapValue.fields }) });
  assert.ok(r.ok, 'seed ' + p + ' ' + r.status);
}
async function getDoc(p) {
  const r = await realFetch(`${DOCS}/${p}`, { headers: { Authorization: 'Bearer owner' } });
  return r.status === 404 ? null : (await r.json()).fields || {};
}
async function del(p) { await realFetch(`${DOCS}/${p}`, { method: 'DELETE', headers: { Authorization: 'Bearer owner' } }); }

const tid = (t) => 'a_' + crypto.createHash('sha256').update(t).digest('hex').slice(0, 40);
const FCM_TOKEN = (n) => 'fcm-token-' + n + '-' + 'x'.repeat(60);
async function makeUser(name) {
  const email = name + '.0123456789ab@users.pixlynote.app', pw = 'pixlynote_v1:pw-' + name;
  const su = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake', { email, password: pw });
  const uid = su.j.localId; assert.ok(uid);
  await put('users/' + name, { username: name, uid, authEmail: email, isPrivate: false, notifications: [] });
  await put('uidIndex/' + uid, { username: name });
  const si = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake', { email, password: pw, returnSecureToken: true });
  assert.ok(si.j.idToken);
  return { name, uid, idToken: si.j.idToken };
}
// Registers phones for an account; returns the token strings.
async function phones(name, n, extra) {
  const tokens = {}; const out = [];
  for (let i = 1; i <= n; i++) {
    const t = FCM_TOKEN(name + i); out.push(t);
    tokens[tid(t)] = { token: t, platform: 'android', app: 'com.pixlynote.app', updatedAt: realNow() - i * 1000, ...(extra || {}) };
  }
  await put(`users/${name}/private/pushTokens`, { tokens });
  return out;
}
let nid = 1000;
// A notification as the app writes it into the recipient's users/{u}.notifications.
async function addNotif(to, from, type, o) {
  o = o || {};
  const id = ++nid * 1000 + Math.floor(Math.random() * 999);
  const cur = await getDoc('users/' + to);
  const list = ((cur.notifications && cur.notifications.arrayValue && cur.notifications.arrayValue.values) || []);
  const n = { id, type, fromUser: from, text: o.text || 'liked your photo.', time: 'Just now', timestamp: o.timestamp !== undefined ? o.timestamp : realNow() + clockOffset, read: false };
  const next = [fv(n), ...list];
  const r = await realFetch(`${DOCS}/users/${to}?updateMask.fieldPaths=notifications`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { notifications: { arrayValue: { values: next } } } }) });
  assert.ok(r.ok);
  return id;
}
async function addDm(a, b, msgId, o) {
  o = o || {};
  const parts = [a, b].sort();
  const t = parts.join(':');
  const sender = o.sender || a;
  const at = { __ts: o.at !== undefined ? o.at : realNow() + clockOffset };
  await put('dmThreads/' + t, { participants: parts, createdBy: a, status: o.status || 'active', requestTo: '', lastMessage: { id: msgId, sender, kind: 'text', preview: 'secret text here', at } });
  await put(`dmThreads/${t}/messages/${msgId}`, { id: msgId, sender, kind: 'text', text: 'secret text here', createdAt: at });
  return t;
}
// FCM rejects data keys that are reserved ('from', 'message_type', anything starting with 'google' or 'gcm'), and data values must be strings.
function assertFcmShape(m) {
  for (const [k, v] of Object.entries(m.data)) { assert.ok(!/^(from|message_type)$|^(google|gcm)/i.test(k), 'reserved FCM data key ' + k); assert.equal(typeof v, 'string', 'data.' + k + ' is a string'); }
  assert.match(m.android.ttl, /^\d+s$/);
}
const sentTo = (tok) => fcm.calls.filter((c) => c.body.message.token === tok);
const SENT_NONE = { ok: true, sent: 0, skipped: true };

let alice, bob, carol, dave;
before(async () => {
  let out = BUILT;
  if (!out) {
    assert.ok(fs.existsSync(BASE), 'live Worker payload available at ' + BASE);
    out = path.join(os.tmpdir(), 'worker-push-src-' + process.pid + '.js');
    execFileSync('python3', [path.join(REPO, 'tools', 'push', 'build_from_live.py'), BASE, out]);
  }
  OUT = path.join(os.tmpdir(), 'worker-push-' + process.pid + '.mjs');
  fs.writeFileSync(OUT, fs.readFileSync(out, 'utf8').replace(/import\s*\{\s*DurableObject\s*\}\s*from\s*["']cloudflare:workers["'];?/, 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }'));
  mod = await import('file://' + OUT);
  await realFetch(`${FS}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await realFetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  env = { FIRESTORE_BASE: FS, FIREBASE_PROJECT_ID: PROJECT, FIREBASE_API_KEY: 'fake', AUTH_EMULATOR_BASE: AUTH, PUSH_DEBUG: '1' };
  freshGuard();
  alice = await makeUser('push_alice'); bob = await makeUser('push_bob'); carol = await makeUser('push_carol'); dave = await makeUser('push_dave');
});
after(() => { Date.now = realNow; });
const reset = () => freshGuard();

test('builder: purely additive to the live script, refuses a stale base or a second run', () => {
  const out = path.join(os.tmpdir(), 'worker-push-b-' + process.pid + '.js');
  const ok = spawnSync('python3', [path.join(REPO, 'tools', 'push', 'build_from_live.py'), BASE, out], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /lines removed from live: 0/);
  const built = fs.readFileSync(out, 'utf8'), live = fs.readFileSync(BASE, 'utf8');
  assert.ok(built.includes('path === "/push/notify"') && built.includes('async function handlePushNotify'));
  for (const line of live.split('\n')) if (line.trim()) assert.ok(built.includes(line), 'live line kept: ' + line.slice(0, 60));
  const twice = spawnSync('python3', [path.join(REPO, 'tools', 'push', 'build_from_live.py'), out, out + '.2'], { encoding: 'utf8' });
  assert.notEqual(twice.status, 0); assert.match(twice.stderr + twice.stdout, /already has the push sender/);
  const stale = path.join(os.tmpdir(), 'stale-' + process.pid + '.js'); fs.writeFileSync(stale, 'export default { fetch() {} };\n');
  const bad = spawnSync('python3', [path.join(REPO, 'tools', 'push', 'build_from_live.py'), stale, stale + '.2'], { encoding: 'utf8' });
  assert.notEqual(bad.status, 0); assert.match(bad.stderr + bad.stdout, /wrong base/);
});

test('auth: no/bad/anonymous token 401, foreign origin 403, bad kind or fields 400; FCM never called', async () => {
  reset();
  assert.equal((await call({ kind: 'like', target: 'push_bob', notifId: '1' })).status, 401, 'no token');
  assert.equal((await call({ idToken: 'not-a-token-at-all-xxxxxxxx', kind: 'like', target: 'push_bob', notifId: '1' })).status, 401, 'bad token');
  assert.equal((await call({ idToken: alice.idToken, kind: 'like', target: 'push_bob', notifId: '1' }, { origin: 'https://evil.example' })).status, 403, 'foreign origin');
  const anon = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake', { returnSecureToken: true });
  assert.equal((await call({ idToken: anon.j.idToken, kind: 'like', target: 'push_bob', notifId: '1' })).status, 401, 'anonymous session');
  assert.equal((await call({ idToken: alice.idToken, kind: 'nuke', target: 'push_bob', notifId: '1' })).status, 400, 'unknown kind');
  assert.equal((await call({ idToken: alice.idToken, kind: 'like', target: 'Not A User!', notifId: '1' })).status, 400, 'bad target');
  assert.equal((await call({ idToken: alice.idToken, kind: 'like', target: 'push_bob', notifId: 'abc' })).status, 400, 'bad notif id');
  assert.equal((await call({ idToken: alice.idToken, kind: 'like', target: 'push_alice', notifId: '1' })).status, 400, 'cannot notify yourself');
  assert.equal((await call({ idToken: alice.idToken, kind: 'dm', threadId: 'push_bob:push_carol', msgId: 'm1' })).status, 403, 'DM thread without the caller');
  assert.equal((await call({ idToken: alice.idToken, kind: 'dm', threadId: 'push_bob:push_alice', msgId: 'm1' })).status, 403, 'thread id must be in sorted form');
  assert.equal(fcm.calls.length, 0);
});

test('auth: a token whose uid is not linked to that username (uidIndex vs users doc) is refused', async () => {
  reset();
  const eve = await makeUser('push_eve');
  await put('uidIndex/' + eve.uid, { username: 'push_bob' }); // claims to be bob; users/push_bob.uid is not eve's
  await phones('push_carol', 1);
  const id = await addNotif('push_carol', 'push_bob', 'like_post');
  const r = await call({ idToken: eve.idToken, kind: 'like', target: 'push_carol', notifId: String(id) });
  assert.equal(r.status, 401);
  assert.equal(fcm.calls.length, 0);
  await put('uidIndex/' + eve.uid, { username: 'push_eve' });
});

test('no phone registered: nothing is sent and the answer looks like any other skip', async () => {
  reset();
  await del('users/push_bob/private/pushTokens');
  const id = await addNotif('push_bob', 'push_alice', 'like_post');
  const r = await call({ idToken: alice.idToken, kind: 'like', target: 'push_bob', notifId: String(id) });
  assert.equal(r.status, 200);
  assert.deepEqual({ ...r.body, reason: undefined }, { ...SENT_NONE, reason: undefined });
  assert.equal(r.body.reason, 'no_tokens', 'debug mode names the reason');
  assert.equal(fcm.calls.length, 0);
  // Without debug mode the reply carries no reason at all.
  const plain = await call({ idToken: alice.idToken, kind: 'like', target: 'push_bob', notifId: String(id) }, { env: { ...env, PUSH_DEBUG: '' } });
  assert.deepEqual(plain.body, SENT_NONE);
});

test('comment, connection request: one FCM v1 message per phone with a fixed-template body and the channel the app made', async () => {
  reset();
  const [p1, p2] = await phones('push_bob', 2);
  const cases = [['comment', 'comment_post', 'commented on your photo'], ['comment', 'reply_comment', 'replied to your comment'], ['comment', 'story_reply', 'replied to your story'], ['connect', 'connect_request', 'requested to connect with you']];
  for (const [kind, type, text] of cases) {
    fcm.calls = [];
    const id = await addNotif('push_bob', 'push_alice', type, { text: 'ignored <b>user text</b> SECRET-PREVIEW' });
    const r = await call({ idToken: alice.idToken, kind, target: 'push_bob', notifId: String(id) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.ok, r.body.sent, r.body.failed, r.body.removed], [true, 2, 0, 0], type);
    assert.equal(fcm.calls.length, 2);
    assert.deepEqual(fcm.calls.map((c) => c.body.message.token).sort(), [p1, p2].sort());
    const m = fcm.calls[0].body.message;
    assertFcmShape(m);
    assert.equal(m.notification.title, 'Pixlynote');
    assert.equal(m.notification.body, '@push_alice ' + text);
    assert.deepEqual(m.data, { kind, notifId: String(id), sender: 'push_alice' });
    assert.equal(m.android.priority, 'high');
    assert.equal(m.android.notification.channel_id, 'pixly_default');
    assert.ok(!JSON.stringify(m).includes('SECRET-PREVIEW'), 'caller text never reaches the push');
    assert.match(fcm.calls[0].url, /^https:\/\/fcm\.googleapis\.com\/v1\/projects\/demo-pixlynote-rules\/messages:send$/);
    assert.ok(/^Bearer /.test(fcm.calls[0].headers.Authorization));
  }
});

test('like: all like types send, and likes collapse to one push per recipient per window (tagged so a newer one replaces it)', async () => {
  reset();
  const [p1] = await phones('push_bob', 1);
  const first = await addNotif('push_bob', 'push_alice', 'like_post');
  const r1 = await call({ idToken: alice.idToken, kind: 'like', target: 'push_bob', notifId: String(first) });
  assert.deepEqual([r1.status, r1.body.sent], [200, 1]);
  const m = fcm.calls[0].body.message;
  assert.equal(m.notification.body, '@push_alice liked your photo');
  assert.equal(m.android.notification.tag, 'likes'); assert.equal(m.android.collapse_key, 'likes');
  assert.equal(m.data.kind, 'like');
  // More likes inside the window, from the same and from another account: not sent.
  const second = await addNotif('push_bob', 'push_alice', 'like_note');
  const third = await addNotif('push_bob', 'push_carol', 'story_like');
  assert.equal((await call({ idToken: alice.idToken, kind: 'like', target: 'push_bob', notifId: String(second) })).body.reason, 'collapsed_or_limited');
  assert.equal((await call({ idToken: carol.idToken, kind: 'like', target: 'push_bob', notifId: String(third) })).body.sent, 0);
  assert.equal(sentTo(p1).length, 1, 'three likes, one push');
  // A comment is not collapsed with likes.
  const c = await addNotif('push_bob', 'push_alice', 'comment_post');
  assert.equal((await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(c) })).body.sent, 1);
  // After the window the next like goes out again, with the matching text for its type.
  clockOffset += 301 * 1000;
  const later = await addNotif('push_bob', 'push_carol', 'story_like');
  const r4 = await call({ idToken: carol.idToken, kind: 'like', target: 'push_bob', notifId: String(later) });
  assert.equal(r4.body.sent, 1);
  assert.equal(fcm.calls[fcm.calls.length - 1].body.message.notification.body, '@push_carol liked your story');
});

test('the same notification can only push once (a repeated call sends nothing)', async () => {
  reset();
  await phones('push_bob', 1);
  const id = await addNotif('push_bob', 'push_alice', 'comment_note');
  assert.equal((await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) })).body.sent, 1);
  assert.equal((await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) })).body.sent, 0);
  assert.equal(fcm.calls.length, 1);
});

test('a notification that is not really there, not from the caller, too old, or of another kind is refused (404) and nothing is sent', async () => {
  reset();
  await phones('push_bob', 1);
  const fromCarol = await addNotif('push_bob', 'push_carol', 'comment_post');
  const old = await addNotif('push_bob', 'push_alice', 'comment_post', { timestamp: realNow() - 10 * 60 * 1000 });
  const future = await addNotif('push_bob', 'push_alice', 'comment_post', { timestamp: realNow() + 10 * 60 * 1000 });
  const liked = await addNotif('push_bob', 'push_alice', 'like_post');
  const odd = await addNotif('push_bob', 'push_alice', 'privileged_access_invite');
  const mention = await addNotif('push_bob', 'push_alice', 'mention');
  const q = (kind, id) => call({ idToken: alice.idToken, kind, target: 'push_bob', notifId: String(id) });
  assert.equal((await q('comment', fromCarol)).status, 404, 'someone else\'s notification');
  assert.equal((await q('comment', 999999999)).status, 404, 'no such notification');
  assert.equal((await q('comment', old)).status, 404, 'stale');
  assert.equal((await q('comment', future)).status, 404, 'from the future');
  assert.equal((await q('comment', liked)).status, 404, 'a like cannot be pushed as a comment');
  assert.equal((await q('connect', odd)).status, 404, 'other notification types are never pushed');
  assert.equal((await q('comment', mention)).status, 404, 'mentions are not in scope');
  assert.equal(fcm.calls.length, 0);
});

test('DM: pushes to the other person only, text is generic (never the message), request vs active wording', async () => {
  reset();
  const [p1] = await phones('push_bob', 1);
  const t = await addDm('push_alice', 'push_bob', 'msg_aaa1');
  const r = await call({ idToken: alice.idToken, kind: 'dm', threadId: t, msgId: 'msg_aaa1' });
  assert.deepEqual([r.status, r.body.sent], [200, 1], JSON.stringify(r.body));
  const m = fcm.calls[0].body.message;
  assert.equal(m.token, p1);
  assert.equal(m.notification.body, '@push_alice sent you a message');
  assert.deepEqual(m.data, { kind: 'dm', threadId: t, sender: 'push_alice' });
  assertFcmShape(m);
  assert.equal(m.android.notification.tag, 'dm:' + t);
  assert.ok(!JSON.stringify(m).includes('secret text'), 'message text never in the push');
  // Message request (first message to someone who does not follow the sender).
  const t2 = await addDm('push_alice', 'push_bob', 'msg_aaa2', { status: 'request' });
  assert.equal(t2, t);
  const r2 = await call({ idToken: alice.idToken, kind: 'dm', threadId: t, msgId: 'msg_aaa2' });
  assert.equal(r2.body.sent, 1);
  assert.equal(fcm.calls[1].body.message.notification.body, '@push_alice sent you a message request');
  // Same message again: nothing.
  assert.equal((await call({ idToken: alice.idToken, kind: 'dm', threadId: t, msgId: 'msg_aaa2' })).body.sent, 0);
  // Bob replies: Alice has no phone registered, so nothing is sent (and nothing goes to Bob's phone).
  await addDm('push_alice', 'push_bob', 'msg_bbb1', { sender: 'push_bob' });
  const n = fcm.calls.length;
  const back = await call({ idToken: bob.idToken, kind: 'dm', threadId: t, msgId: 'msg_bbb1' });
  assert.deepEqual([back.status, back.body.sent], [200, 0]);
  assert.equal(fcm.calls.length, n);
});

test('DM: unknown message, a message from the other person, an old message and a declined thread send nothing', async () => {
  reset();
  await phones('push_bob', 1);
  const t = await addDm('push_alice', 'push_bob', 'm_from_bob', { sender: 'push_bob' });
  const q = (id) => call({ idToken: alice.idToken, kind: 'dm', threadId: t, msgId: id });
  assert.equal((await q('m_from_bob')).status, 404, 'message sent by the other participant');
  assert.equal((await q('m_missing')).status, 404, 'no such message');
  await addDm('push_alice', 'push_bob', 'm_old', { at: realNow() - 20 * 60 * 1000 });
  assert.equal((await q('m_old')).status, 404, 'old message');
  await phones('push_dave', 1);
  assert.equal((await call({ idToken: alice.idToken, kind: 'dm', threadId: 'push_alice:push_dave', msgId: 'm1' })).status, 404, 'no thread');
  await addDm('push_alice', 'push_bob', 'm_declined', { status: 'declined' });
  assert.equal((await q('m_declined')).body.sent, 0, 'declined thread');
  assert.equal((await call({ idToken: alice.idToken, kind: 'dm', threadId: t, msgId: 'bad id!' })).status, 400);
  assert.equal(fcm.calls.length, 0);
});

test('blocked and muted: no push, and the caller cannot tell (same reply as any skip)', async () => {
  reset();
  await phones('push_bob', 1);
  const run = async (label) => {
    const id = await addNotif('push_bob', 'push_alice', 'comment_post');
    const r = await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) }, { env: { ...env, PUSH_DEBUG: '' } });
    assert.deepEqual(r.body, SENT_NONE, label); assert.equal(r.status, 200, label);
    const t = await addDm('push_alice', 'push_bob', 'm_' + label);
    const d = await call({ idToken: alice.idToken, kind: 'dm', threadId: t, msgId: 'm_' + label }, { env: { ...env, PUSH_DEBUG: '' } });
    assert.deepEqual(d.body, SENT_NONE, label + ' dm');
  };
  await put('blocks/push_bob', { users: ['push_alice'] });
  await run('bob_blocked_alice');
  await del('blocks/push_bob');
  await put('blocks/push_alice', { users: ['push_bob'] });
  await run('alice_blocked_bob');
  await del('blocks/push_alice');
  await put('mutes/push_bob', { users: ['push_alice'] });
  await run('bob_muted_alice');
  assert.equal(fcm.calls.length, 0, 'nothing reached FCM in any block/mute case');
  // Debug mode names it (for diagnosis only), and other people are unaffected.
  const id = await addNotif('push_bob', 'push_alice', 'comment_post');
  assert.equal((await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) })).body.reason, 'muted');
  const cid = await addNotif('push_bob', 'push_carol', 'comment_post');
  assert.equal((await call({ idToken: carol.idToken, kind: 'comment', target: 'push_bob', notifId: String(cid) })).body.sent, 1, 'a mute of alice does not silence carol');
  await del('mutes/push_bob');
  const id2 = await addNotif('push_bob', 'push_alice', 'comment_post');
  assert.equal((await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id2) })).body.sent, 1, 'unmuted: pushes again');
});

test('a deactivated recipient gets nothing', async () => {
  reset();
  await phones('push_dave', 1);
  await put('users/push_dave', { username: 'push_dave', uid: dave.uid, deactivated: true, notifications: [] });
  const id = await addNotif('push_dave', 'push_alice', 'comment_post');
  const r = await call({ idToken: alice.idToken, kind: 'comment', target: 'push_dave', notifId: String(id) });
  assert.equal(r.body.reason, 'deactivated'); assert.equal(fcm.calls.length, 0);
  await put('users/push_dave', { username: 'push_dave', uid: dave.uid, deactivated: false, notifications: [] });
});

test('FCM errors: a failing FCM gives an honest 502, keeps the tokens (also on a network failure)', async () => {
  reset();
  const [p1, p2] = await phones('push_bob', 2);
  for (const [status, body] of [[500, { error: { status: 'INTERNAL', message: 'oops' } }], [503, { error: { status: 'UNAVAILABLE' } }], [429, { error: { status: 'QUOTA_EXCEEDED' } }],
    [403, { error: { status: 'PERMISSION_DENIED', message: 'Cloud Messaging API has not been used in project' } }], [401, { error: { status: 'UNAUTHENTICATED' } }]]) {
    fcm.next = () => ({ status, body });
    const id = await addNotif('push_bob', 'push_alice', 'comment_post');
    const r = await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) });
    assert.equal(r.status, 502, 'http ' + status);
    assert.deepEqual([r.body.ok, r.body.error, r.body.failed, r.body.removed], [false, 'fcm_error', 2, 0]);
    assert.equal(r.body.reason, 'fcm_error_' + status);
  }
  const doc = await getDoc('users/push_bob/private/pushTokens');
  assert.deepEqual(Object.keys(doc.tokens.mapValue.fields).sort(), [tid(p1), tid(p2)].sort(), 'tokens kept after server-side errors');
  // A network failure reaching FCM is the same story.
  fcm.next = () => { throw new Error('network down'); };
  const id = await addNotif('push_bob', 'push_alice', 'comment_post');
  const net = await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) });
  assert.deepEqual([net.status, net.body.error, net.body.failed], [502, 'fcm_error', 2], 'a network failure is reported as a failure, never as sent');
  assert.equal(Object.keys((await getDoc('users/push_bob/private/pushTokens')).tokens.mapValue.fields).length, 2, 'tokens kept');
});

test('partial failure: one phone fails, one works: reported as sent 1, failed 1 (200)', async () => {
  reset();
  const [p1, p2] = await phones('push_bob', 2);
  fcm.next = (m) => (m.token === p1 ? { status: 200, body: {} } : { status: 500, body: { error: { status: 'INTERNAL' } } });
  const id = await addNotif('push_bob', 'push_alice', 'comment_post');
  const r = await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) });
  assert.deepEqual([r.status, r.body.sent, r.body.failed, r.body.removed], [200, 1, 1, 0]);
  assert.ok(p2);
});

test('invalid token cleanup: UNREGISTERED / bad registration token are removed (only those), other errors keep the token', async () => {
  reset();
  const [good, gone, bad, odd] = await phones('push_bob', 4);
  fcm.next = (m) => {
    if (m.token === gone) return { status: 404, body: { error: { code: 404, status: 'NOT_FOUND', message: 'Requested entity was not found.', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } } };
    if (m.token === bad) return { status: 400, body: { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'The registration token is not a valid FCM registration token' } } };
    if (m.token === odd) return { status: 400, body: { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Invalid value at message.android.ttl' } } };
    return { status: 200, body: {} };
  };
  const id = await addNotif('push_bob', 'push_alice', 'comment_post');
  const r = await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) });
  assert.deepEqual([r.status, r.body.sent, r.body.failed, r.body.removed], [200, 1, 1, 2], JSON.stringify(r.body));
  const doc = await getDoc('users/push_bob/private/pushTokens');
  assert.deepEqual(Object.keys(doc.tokens.mapValue.fields).sort(), [tid(good), tid(odd)].sort(), 'dead tokens removed; working and merely-failing ones kept');
  // The remaining entry keeps its fields intact.
  assert.equal(doc.tokens.mapValue.fields[tid(good)].mapValue.fields.token.stringValue, good);
  // Every phone dead: the doc is left with no tokens, the reply is still 200 (nothing to retry), and the next call is "no phone".
  fcm.next = () => ({ status: 404, body: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } } });
  const id2 = await addNotif('push_bob', 'push_alice', 'connect_request');
  const r2 = await call({ idToken: alice.idToken, kind: 'connect', target: 'push_bob', notifId: String(id2) });
  assert.deepEqual([r2.status, r2.body.sent, r2.body.removed, r2.body.failed], [200, 0, 2, 0]);
  assert.equal(Object.keys((await getDoc('users/push_bob/private/pushTokens')).tokens.mapValue.fields || {}).length, 0);
  const id3 = await addNotif('push_bob', 'push_alice', 'comment_post');
  assert.equal((await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id3) })).body.reason, 'no_tokens');
});

test('token entries that are malformed or have unsafe ids are ignored; at most 10 phones are tried', async () => {
  reset();
  const tokens = { 'not-an-id': { token: FCM_TOKEN('evil'), updatedAt: 1 }, [tid('short')]: { token: 'short', updatedAt: 1 } };
  const real = [];
  for (let i = 1; i <= 12; i++) { const t = FCM_TOKEN('many' + i); real.push(t); tokens[tid(t)] = { token: t, platform: 'android', updatedAt: realNow() - i * 1000 }; }
  await put('users/push_bob/private/pushTokens', { tokens });
  const id = await addNotif('push_bob', 'push_alice', 'comment_post');
  const r = await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) });
  assert.equal(r.body.sent, 10);
  const used = fcm.calls.map((c) => c.body.message.token);
  assert.ok(!used.includes(FCM_TOKEN('evil')) && !used.includes('short'));
  assert.deepEqual(used.sort(), real.slice(0, 10).sort(), 'the 10 most recently registered phones');
});

test('rate limits: a flood from one account is cut off (429) before any Firestore or FCM work', async () => {
  reset();
  await phones('push_bob', 1);
  let last;
  for (let i = 0; i < 241; i++) last = await call({ idToken: alice.idToken, kind: 'like', target: 'bad target', notifId: '1' }, { ip: '198.51.100.7' });
  assert.equal(last.status, 429); assert.ok(last.body.retry_after > 0);
  assert.equal(fcm.calls.length, 0);
  // Per pair: 30 an hour.
  reset();
  await phones('push_bob', 1);
  let sent = 0, limited = 0;
  for (let i = 0; i < 33; i++) {
    const id = await addNotif('push_bob', 'push_alice', 'comment_post');
    const r = await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) });
    if (r.body.sent === 1) sent++; else if (r.body.reason === 'collapsed_or_limited') limited++;
  }
  assert.deepEqual([sent, limited], [30, 3]);
});

test('kill switch: PUSH_NOTIFY=off sends nothing; a Worker without credentials answers 503', async () => {
  reset();
  await phones('push_bob', 1);
  const id = await addNotif('push_bob', 'push_alice', 'comment_post');
  const off = await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) }, { env: { ...env, PUSH_NOTIFY: 'off' } });
  assert.deepEqual([off.status, off.body.sent, off.body.reason], [200, 0, 'disabled']);
  assert.equal(fcm.calls.length, 0);
  const nocred = await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) }, { env: { FIRESTORE_BASE: FS, FIREBASE_PROJECT_ID: PROJECT, GUARD: env.GUARD } });
  assert.equal(nocred.status, 503);
  assert.equal((await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) })).body.sent, 1, 'switch back on');
});

test('PUSH_VALIDATE_ONLY=1 asks FCM to validate without delivering (first-deploy check), and says so', async () => {
  reset();
  await phones('push_bob', 1);
  const id = await addNotif('push_bob', 'push_alice', 'comment_post');
  const r = await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id) }, { env: { ...env, PUSH_VALIDATE_ONLY: '1' } });
  assert.deepEqual([r.status, r.body.sent, r.body.validate_only], [200, 1, true]);
  assert.equal(fcm.calls[0].body.validate_only, true);
  const id2 = await addNotif('push_bob', 'push_alice', 'comment_post');
  await call({ idToken: alice.idToken, kind: 'comment', target: 'push_bob', notifId: String(id2) });
  assert.equal(fcm.calls[1].body.validate_only, undefined, 'normal mode delivers for real');
});

test('other routes still behave: unknown path 404, GET /health still answers', async () => {
  reset();
  const nf = await mod.default.fetch(new Request('https://worker.test/push/nope', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: '{}' }), env);
  assert.equal(nf.status, 404);
  const h = await mod.default.fetch(new Request('https://worker.test/health', { headers: { Origin: ORIGIN } }), env);
  assert.equal(h.status, 200);
});
