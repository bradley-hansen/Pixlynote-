'use strict';
// Direct Messages (COS-71) security rules. Rules emulator only, never production.
// Success paths go through the app's own data core (index.html <script id="pixly-dm-core">); deny cases use raw
// writes so each rule is checked on its own.
const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch, collection, query, where, serverTimestamp } = require('firebase/firestore');
const { loadCoreFactory, fbFor } = require('../helpers/dm-core-loader');

const createCore = loadCoreFactory();
let env;
const NAMES = ['pixlynote', 'alice', 'bob', 'carol', 'mallory', 'dave', 'erin', 'frank', 'house', 'tfa'];
const UID = Object.fromEntries(NAMES.map((n) => [n, 'uid-' + n]));
const real = (n) => env.authenticatedContext(UID[n], { firebase: { sign_in_provider: 'password' } }).firestore();
const core = (n) => createCore(fbFor(real(n)), { sendTimeoutMs: 15000 });
const tid = (a, b) => [a, b].sort().join(':');
const B64 = (n) => 'A'.repeat(n);
const jpeg = (n) => 'data:image/jpeg;base64,' + B64(n);

async function seed() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    for (const n of NAMES) {
      const extra = n === 'dave' ? { deactivated: true, deactivationReason: 'inactivity' }
        : n === 'house' ? { isShowcase: true } : {};
      await put('users/' + n, Object.assign({ username: n, uid: UID[n], fullName: n }, extra));
      await put('uidIndex/' + UID[n], { username: n });
    }
    // bob follows alice (edge users/alice/followers/bob) -> alice's DMs to bob go straight to bob's inbox.
    await put('users/alice/followers/bob', { username: 'bob', fullName: 'bob', followedAt: 1 });
    // alice follows house, house follows alice (house can still never START a thread)
    await put('users/house/followers/alice', { username: 'alice', followedAt: 1 });
    await put('users/alice/followers/house', { username: 'house', followedAt: 1 });
    // erin is blocked by bob; frank is muted by bob.
    await put('blocks/bob', { users: ['erin'] });
    await put('mutes/bob', { users: ['frank'] });
  });
}

before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-pixlynote-dms',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) }
  });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); await seed(); });

async function read(p) {
  let d;
  await env.withSecurityRulesDisabled(async (ctx) => { const s = await getDoc(doc(ctx.firestore(), p)); d = s.exists() ? s.data() : undefined; });
  return d;
}
async function put(p, d) { await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), p), d); }); }

// A raw first-message batch (thread create + message) with overridable pieces.
function rawFirst(db, me, other, o = {}) {
  const id = tid(me, other);
  const mid = o.mid || 'm1';
  const b = writeBatch(db);
  const unread = { [me]: 0, [other]: 1 };
  const thread = Object.assign({
    participants: [me, other].sort(), createdBy: me, createdAt: serverTimestamp(), status: 'request', requestTo: other,
    lastMessage: { id: mid, sender: me, kind: 'text', preview: 'hi', at: serverTimestamp() },
    updatedAt: serverTimestamp(), unread, readAt: { [me]: serverTimestamp() }
  }, o.thread || {});
  const msg = Object.assign({ id: mid, sender: me, kind: 'text', text: 'hi', createdAt: serverTimestamp() }, o.msg || {});
  if (o.noThread !== true) b.set(doc(db, 'dmThreads', o.threadId || id), thread);
  if (o.noMsg !== true) b.set(doc(db, 'dmThreads', o.threadId || id, 'messages', o.msgDocId || mid), msg);
  return b.commit();
}
// A raw follow-up message in an existing thread.
async function rawNext(db, me, other, o = {}) {
  const id = tid(me, other);
  const cur = await read('dmThreads/' + id);
  const mid = o.mid || ('m' + Math.random().toString(36).slice(2, 8));
  const unread = Object.assign({}, cur.unread, { [me]: 0, [other]: (cur.unread[other] || 0) + (o.bump == null ? 1 : o.bump) }, o.unread || {});
  const readAt = Object.assign({}, cur.readAt, { [me]: serverTimestamp() }, o.readAt || {});
  const b = writeBatch(db);
  if (o.noThread !== true) b.update(doc(db, 'dmThreads', id), Object.assign({ lastMessage: { id: mid, sender: o.lmSender || me, kind: 'text', preview: 'x', at: serverTimestamp() }, updatedAt: serverTimestamp(), unread, readAt }, o.thread || {}));
  if (o.noMsg !== true) b.set(doc(db, 'dmThreads', id, 'messages', mid), Object.assign({ id: mid, sender: me, kind: 'text', text: 'next', createdAt: serverTimestamp() }, o.msg || {}));
  return b.commit();
}

// ---------- allow ----------
test('allow: alice -> bob first message goes to the inbox (bob follows alice); both can read it, nobody else can', async () => {
  const r = await assertSucceeds(core('alice').send('alice', 'bob', { kind: 'text', text: 'Hi Bob' }, 'mA1'));
  if (r.status !== 'active' || !r.created) throw new Error('expected a new active thread: ' + JSON.stringify(r));
  const t = await read('dmThreads/alice:bob');
  if (t.unread.bob !== 1 || t.unread.alice !== 0 || t.lastMessage.preview !== 'Hi Bob' || t.lastMessage.sender !== 'alice') throw new Error(JSON.stringify(t));
  await assertSucceeds(getDoc(doc(real('bob'), 'dmThreads/alice:bob')));
  await assertSucceeds(getDoc(doc(real('bob'), 'dmThreads/alice:bob/messages/mA1')));
  await assertSucceeds(getDocs(query(collection(real('bob'), 'dmThreads'), where('participants', 'array-contains', 'bob'))));
  await assertSucceeds(getDocs(collection(real('alice'), 'dmThreads/alice:bob/messages')));
});

test('allow: reply bumps the other side\'s unread by one; mark read clears only my own count', async () => {
  await core('alice').send('alice', 'bob', { kind: 'text', text: 'one' }, 'm1');
  await core('alice').send('alice', 'bob', { kind: 'text', text: 'two' }, 'm2');
  let t = await read('dmThreads/alice:bob');
  if (t.unread.bob !== 2) throw new Error('bob unread should be 2: ' + JSON.stringify(t.unread));
  await assertSucceeds(core('bob').markRead('bob', 'alice:bob'));
  t = await read('dmThreads/alice:bob');
  if (t.unread.bob !== 0 || !t.readAt.bob) throw new Error('bob read state not saved: ' + JSON.stringify(t));
  await assertSucceeds(core('bob').send('bob', 'alice', { kind: 'text', text: 'back' }, 'm3'));
  t = await read('dmThreads/alice:bob');
  if (t.unread.alice !== 1 || t.unread.bob !== 0) throw new Error(JSON.stringify(t.unread));
});

test('allow: re-sending the same message id (retry after a timeout) does not duplicate it', async () => {
  await core('alice').send('alice', 'bob', { kind: 'text', text: 'one' }, 'mSame');
  const r = await assertSucceeds(core('alice').send('alice', 'bob', { kind: 'text', text: 'one' }, 'mSame'));
  if (!r.already) throw new Error('retry should report already sent');
  const t = await read('dmThreads/alice:bob');
  if (t.unread.bob !== 1) throw new Error('unread must not double count: ' + t.unread.bob);
});

test('allow: a stranger\'s first message is a request; only the sender may add more until the recipient accepts', async () => {
  const r = await core('mallory').send('mallory', 'carol', { kind: 'text', text: 'hey carol' }, 'r1');
  if (r.status !== 'request') throw new Error('expected request: ' + JSON.stringify(r));
  const t = await read('dmThreads/carol:mallory');
  if (t.requestTo !== 'carol') throw new Error('requestTo');
  await assertSucceeds(core('mallory').send('mallory', 'carol', { kind: 'text', text: 'second' }, 'r2'));
  await assertFails(core('carol').send('carol', 'mallory', { kind: 'text', text: 'reply before accept' }, 'r3'));
  await assertFails(rawNext(real('carol'), 'carol', 'mallory', { mid: 'r3b' }));
  // the sender cannot accept their own request
  await assertFails(core('mallory').accept('mallory', 'carol:mallory'));
  await assertSucceeds(core('carol').accept('carol', 'carol:mallory'));
  await assertSucceeds(core('carol').send('carol', 'mallory', { kind: 'text', text: 'hi!' }, 'r4'));
});

test('allow/deny: a declined request takes no more messages; the recipient can re-open it', async () => {
  await core('mallory').send('mallory', 'carol', { kind: 'text', text: 'hey' }, 'd1');
  await assertFails(core('mallory').decline('mallory', 'carol:mallory'));
  await assertSucceeds(core('carol').decline('carol', 'carol:mallory'));
  await assertFails(core('mallory').send('mallory', 'carol', { kind: 'text', text: 'again' }, 'd2'));
  await assertFails(rawNext(real('mallory'), 'mallory', 'carol', { mid: 'd2b' }));
  await assertFails(core('carol').send('carol', 'mallory', { kind: 'text', text: 'not yet' }, 'd3'));
  await assertSucceeds(core('carol').accept('carol', 'carol:mallory'));
  await assertSucceeds(core('mallory').send('mallory', 'carol', { kind: 'text', text: 'thanks' }, 'd4'));
});

test('allow/deny: delete conversation hides it for me only', async () => {
  await core('alice').send('alice', 'bob', { kind: 'text', text: 'hi' }, 'h1');
  await assertSucceeds(core('bob').hide('bob', 'alice:bob'));
  const t = await read('dmThreads/alice:bob');
  if (!t.hiddenAt.bob || t.hiddenAt.alice) throw new Error(JSON.stringify(t.hiddenAt));
  await assertFails(setDoc(doc(real('bob'), 'dmThreads/alice:bob'), { hiddenAt: { alice: serverTimestamp() } }, { merge: true }));
  await assertFails(deleteDoc(doc(real('bob'), 'dmThreads/alice:bob')));
  await assertFails(deleteDoc(doc(real('alice'), 'dmThreads/alice:bob/messages/h1')));
});

test('allow: photo (JPEG data URL), PDF, .txt and a shared post within the limits', async () => {
  const c = core('alice');
  await assertSucceeds(c.send('alice', 'bob', { kind: 'image', text: 'look', media: { mime: 'image/jpeg', name: 'a.jpg', size: 600000, dataUrl: jpeg(800000), w: 1600, h: 1200 } }, 'p1'));
  await assertSucceeds(c.send('alice', 'bob', { kind: 'file', text: '', media: { mime: 'application/pdf', name: 'menu.pdf', size: 1000, dataUrl: 'data:application/pdf;base64,' + B64(1400) } }, 'p2'));
  await assertSucceeds(c.send('alice', 'bob', { kind: 'file', text: '', media: { mime: 'text/plain', name: 'n.txt', size: 3, dataUrl: 'data:text/plain;base64,aGk=' } }, 'p3'));
  await assertSucceeds(c.send('alice', 'bob', { kind: 'share', text: 'see this', share: { type: 'post', id: 3001, author: 'alice', text: 'cap', image: 'https://pixlynote.com/x.jpg' } }, 'p4'));
  const t = await read('dmThreads/alice:bob');
  if (t.unread.bob !== 4) throw new Error('unread ' + t.unread.bob);
});

// ---------- deny: who can read ----------
test('deny: a third account, @pixlynote admin, and signed-out visitors cannot read or list a conversation', async () => {
  await core('alice').send('alice', 'bob', { kind: 'text', text: 'private' }, 'x1');
  for (const n of ['mallory', 'pixlynote']) {
    await assertFails(getDoc(doc(real(n), 'dmThreads/alice:bob')));
    await assertFails(getDoc(doc(real(n), 'dmThreads/alice:bob/messages/x1')));
    await assertFails(getDocs(collection(real(n), 'dmThreads/alice:bob/messages')));
    await assertFails(getDocs(query(collection(real(n), 'dmThreads'), where('participants', 'array-contains', 'alice'))));
  }
  await assertFails(getDocs(collection(real('alice'), 'dmThreads')));   // unfiltered list
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'dmThreads/alice:bob')));
  const anon = env.authenticatedContext('anon', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
  await assertFails(getDoc(doc(anon, 'dmThreads/alice:bob')));
  // a 2FA account signed in with only its password counts as not signed in
  const half = env.authenticatedContext(UID.tfa, { firebase: { sign_in_provider: 'password' }, pxtfa: true }).firestore();
  await assertFails(createCore(fbFor(half)).send('tfa', 'alice', { kind: 'text', text: 'x' }));
  await assertFails(getDoc(doc(half, 'dmThreads/alice:tfa')));
  // the thread that does not exist yet is only checkable by the two accounts in its id
  await assertSucceeds(getDoc(doc(real('carol'), 'dmThreads/carol:mallory')));
  await assertFails(getDoc(doc(real('alice'), 'dmThreads/carol:mallory')));
  // the admin catch-all must not reach DMs either
  await assertFails(setDoc(doc(real('pixlynote'), 'dmThreads/alice:bob'), { status: 'active' }, { merge: true }));
});

// ---------- deny: spoofing and shape ----------
test('deny: spoofed sender, wrong thread id/participants, self-DM, missing thread bump, fake times', async () => {
  const db = real('alice');
  await assertFails(rawFirst(db, 'alice', 'bob', { msg: { sender: 'bob' } }));
  await assertFails(rawFirst(db, 'alice', 'bob', { thread: { lastMessage: { id: 'm1', sender: 'bob', kind: 'text', preview: 'hi', at: serverTimestamp() } } }));
  await assertFails(rawFirst(db, 'alice', 'bob', { thread: { createdBy: 'bob' } }));
  await assertFails(rawFirst(db, 'alice', 'bob', { threadId: 'bob:alice' }));
  await assertFails(rawFirst(db, 'alice', 'bob', { thread: { participants: ['bob', 'carol'] }, threadId: 'bob:carol' }));
  await assertFails(rawFirst(db, 'alice', 'alice', { threadId: 'alice:alice', thread: { participants: ['alice', 'alice'] } }));
  await assertFails(rawFirst(db, 'alice', 'bob', { noThread: true }));
  await assertFails(rawFirst(db, 'alice', 'bob', { noMsg: true }));
  await assertFails(rawFirst(db, 'alice', 'bob', { msg: { createdAt: 12345 } }));
  await assertFails(rawFirst(db, 'alice', 'bob', { msg: { id: 'other' } }));
  await assertFails(rawFirst(db, 'alice', 'bob', { msg: { extra: true } }));
  await assertFails(rawFirst(db, 'alice', 'bob', { thread: { unread: { alice: 0, bob: 5 } } }));
  await assertFails(rawFirst(db, 'alice', 'bob', { thread: { extra: 1 } }));
  // 'active' is only allowed when the recipient follows the sender (carol does not follow alice)
  await assertFails(rawFirst(db, 'alice', 'carol', { thread: { status: 'active', requestTo: '' } }));
  await assertFails(rawFirst(db, 'alice', 'carol', { thread: { status: 'request', requestTo: 'alice' } }));
  await assertSucceeds(rawFirst(db, 'alice', 'carol'));
});

test('deny: thread updates other than send/read/accept/decline/hide, and tampering with the other side', async () => {
  await core('alice').send('alice', 'bob', { kind: 'text', text: 'hi' }, 's1');
  const bob = real('bob');
  await assertFails(rawNext(real('alice'), 'alice', 'bob', { bump: 2 }));
  await assertFails(rawNext(real('alice'), 'alice', 'bob', { bump: 0 }));
  await assertFails(rawNext(real('alice'), 'alice', 'bob', { readAt: { bob: serverTimestamp() } }));
  await assertFails(rawNext(real('alice'), 'alice', 'bob', { lmSender: 'bob' }));
  await assertFails(rawNext(real('alice'), 'alice', 'bob', { noMsg: true }));
  await assertFails(rawNext(real('alice'), 'alice', 'bob', { noThread: true }));
  await assertFails(rawNext(real('alice'), 'alice', 'bob', { thread: { status: 'request' } }));
  await assertFails(rawNext(real('alice'), 'alice', 'bob', { thread: { createdBy: 'bob' } }));
  // bob may clear his own unread, not alice's, and may not set alice's read time
  await core('bob').send('bob', 'alice', { kind: 'text', text: 'yo' }, 's2');
  await assertFails(setDoc(doc(bob, 'dmThreads/alice:bob'), { unread: { alice: 0, bob: 0 }, readAt: { bob: serverTimestamp() } }, { merge: true }));
  await assertFails(setDoc(doc(bob, 'dmThreads/alice:bob'), { readAt: { alice: serverTimestamp() } }, { merge: true }));
  await assertFails(setDoc(doc(bob, 'dmThreads/alice:bob'), { unread: { bob: 0 }, readAt: { bob: 5 } }, { merge: true }));
  await assertFails(setDoc(doc(bob, 'dmThreads/alice:bob'), { unread: { bob: 3 } }, { merge: true }));
  await assertFails(setDoc(doc(bob, 'dmThreads/alice:bob'), { participants: ['bob', 'mallory'] }, { merge: true }));
  await assertFails(setDoc(doc(bob, 'dmThreads/alice:bob'), { status: 'declined', declinedAt: serverTimestamp() }, { merge: true }));
  await assertFails(updateDoc(doc(real('alice'), 'dmThreads/alice:bob/messages/s1'), { text: 'edited' }));
  await assertFails(deleteDoc(doc(real('alice'), 'dmThreads/alice:bob')));
});

// ---------- deny: blocks, mutes, deactivated, showcase ----------
test('deny: no DMs while either account blocks the other (new thread or existing one)', async () => {
  await assertFails(core('erin').send('erin', 'bob', { kind: 'text', text: 'hi' }));
  await assertFails(core('bob').send('bob', 'erin', { kind: 'text', text: 'hi' }));
  await assertFails(rawFirst(real('erin'), 'erin', 'bob'));
  // existing conversation, then alice blocks bob
  await core('alice').send('alice', 'bob', { kind: 'text', text: 'hi' }, 'b1');
  await put('blocks/alice', { users: ['bob'] });
  await assertFails(core('bob').send('bob', 'alice', { kind: 'text', text: 'still there?' }));
  await assertFails(core('alice').send('alice', 'bob', { kind: 'text', text: 'me neither' }));
});

test('deny: no DMs while either account mutes the other', async () => {
  await assertFails(core('frank').send('frank', 'bob', { kind: 'text', text: 'hi' }));
  await assertFails(core('bob').send('bob', 'frank', { kind: 'text', text: 'hi' }));
});

test('deny: no DMs to or from a deactivated (suspended/disabled) account', async () => {
  await assertFails(core('alice').send('alice', 'dave', { kind: 'text', text: 'hi' }));
  await assertFails(core('dave').send('dave', 'alice', { kind: 'text', text: 'hi' }));
  await core('alice').send('alice', 'bob', { kind: 'text', text: 'hi' }, 'v1');
  await put('users/bob', { username: 'bob', uid: UID.bob, deactivated: true, deactivationReason: 'terms' });
  await assertFails(core('alice').send('alice', 'bob', { kind: 'text', text: 'there?' }));
  await assertFails(core('bob').send('bob', 'alice', { kind: 'text', text: 'here' }));
});

test('deny: a Showcase account never starts a conversation; it may reply once someone messages it', async () => {
  await assertFails(core('house').send('house', 'alice', { kind: 'text', text: 'promo' }));
  await assertSucceeds(core('alice').send('alice', 'house', { kind: 'text', text: 'hello house' }));
  await assertSucceeds(core('house').send('house', 'alice', { kind: 'text', text: 'hi alice' }));
});

// ---------- deny: media and text limits ----------
test('allow: a photo and a PDF exactly at the size limits go through; one byte over does not', async () => {
  const db = real('alice');
  const n = 940000 - 'data:image/jpeg;base64,'.length;
  await assertSucceeds(rawFirst(db, 'alice', 'bob', { mid: 'edge1', msg: { kind: 'image', text: '', media: { mime: 'image/jpeg', name: 'edge.jpg', size: 700000, dataUrl: jpeg(n) } },
    thread: { lastMessage: { id: 'edge1', sender: 'alice', kind: 'image', preview: '📷 Photo', at: serverTimestamp() } } }));
  await env.clearFirestore(); await seed();
  await assertFails(rawFirst(db, 'alice', 'bob', { mid: 'edge2', msg: { kind: 'image', text: '', media: { mime: 'image/jpeg', name: 'edge.jpg', size: 700000, dataUrl: jpeg(n + 1) } },
    thread: { lastMessage: { id: 'edge2', sender: 'alice', kind: 'image', preview: '📷 Photo', at: serverTimestamp() } } }));
  const m = 700000 - 'data:application/pdf;base64,'.length;
  await assertSucceeds(rawFirst(db, 'alice', 'bob', { mid: 'edge3', msg: { kind: 'file', text: '', media: { mime: 'application/pdf', name: 'edge.pdf', size: 512000, dataUrl: 'data:application/pdf;base64,' + B64(m) } },
    thread: { lastMessage: { id: 'edge3', sender: 'alice', kind: 'file', preview: '📎 edge.pdf', at: serverTimestamp() } } }));
});

test('deny: oversize photo/file, wrong type (SVG, ZIP, mismatched data URL), text over 2000 characters', async () => {
  const db = real('alice');
  const img = (md) => rawFirst(db, 'alice', 'bob', { msg: { kind: 'image', text: '', media: md }, thread: { lastMessage: { id: 'm1', sender: 'alice', kind: 'image', preview: '📷 Photo', at: serverTimestamp() } } });
  const file = (md) => rawFirst(db, 'alice', 'bob', { msg: { kind: 'file', text: '', media: md }, thread: { lastMessage: { id: 'm1', sender: 'alice', kind: 'file', preview: '📎 f', at: serverTimestamp() } } });
  await assertFails(img({ mime: 'image/jpeg', name: 'big.jpg', size: 600000, dataUrl: jpeg(940001) }));
  await assertFails(img({ mime: 'image/jpeg', name: 'big.jpg', size: 700001, dataUrl: jpeg(1000) }));
  await assertFails(img({ mime: 'image/svg+xml', name: 'x.svg', size: 100, dataUrl: 'data:image/svg+xml;base64,' + B64(100) }));
  await assertFails(img({ mime: 'image/png', name: 'x.png', size: 100, dataUrl: jpeg(100) }));
  await assertFails(img({ mime: 'image/jpeg', name: 'x.jpg', size: 100, dataUrl: 'data:image/jpeg;base64,<script>' }));
  await assertFails(img({ mime: 'image/jpeg', name: 'x.jpg', size: 100, dataUrl: 'https://evil.example/x.jpg' }));
  await assertFails(img({ mime: 'image/jpeg', name: 'x.jpg', size: 100, dataUrl: jpeg(100), onload: 'x' }));
  await assertFails(file({ mime: 'application/zip', name: 'x.zip', size: 100, dataUrl: 'data:application/zip;base64,' + B64(100) }));
  await assertFails(file({ mime: 'application/x-msdownload', name: 'x.exe', size: 100, dataUrl: 'data:application/x-msdownload;base64,' + B64(100) }));
  await assertFails(file({ mime: 'application/pdf', name: 'big.pdf', size: 512001, dataUrl: 'data:application/pdf;base64,' + B64(1000) }));
  await assertFails(file({ mime: 'application/pdf', name: 'big.pdf', size: 1000, dataUrl: 'data:application/pdf;base64,' + B64(700001) }));
  // an image passed off as a "file", absurd dimensions, a long file name, media riding on a text message
  await assertFails(file({ mime: 'image/jpeg', name: 'x.jpg', size: 100, dataUrl: jpeg(100) }));
  await assertFails(img({ mime: 'image/jpeg', name: 'x.jpg', size: 100, dataUrl: jpeg(100), w: 5000, h: 10 }));
  await assertFails(img({ mime: 'image/jpeg', name: 'n'.repeat(121), size: 100, dataUrl: jpeg(100) }));
  await assertFails(rawFirst(db, 'alice', 'bob', { msg: { kind: 'text', text: 'hi', media: { mime: 'image/jpeg', name: 'x.jpg', size: 100, dataUrl: jpeg(100) } } }));
  await assertFails(rawFirst(db, 'alice', 'bob', { msg: { kind: 'text', text: 'x'.repeat(2001) } }));
  await assertFails(rawFirst(db, 'alice', 'bob', { msg: { kind: 'text', text: '' } }));
  await assertFails(rawFirst(db, 'alice', 'bob', { msg: { kind: 'html', text: 'x' } }));
  await assertFails(rawFirst(db, 'alice', 'bob', { thread: { lastMessage: { id: 'm1', sender: 'alice', kind: 'text', preview: 'p'.repeat(161), at: serverTimestamp() } } }));
  await assertFails(rawFirst(db, 'alice', 'bob', { msg: { kind: 'share', text: '', share: { type: 'post', id: 1, author: 'a', text: '', image: 'javascript:alert(1)' } }, thread: { lastMessage: { id: 'm1', sender: 'alice', kind: 'share', preview: 'x', at: serverTimestamp() } } }));
  // the app's own checks refuse the same things before any network call
  const c = core('alice');
  for (const bad of [
    { kind: 'image', media: { mime: 'image/svg+xml', name: 'x.svg', size: 10, dataUrl: 'data:image/svg+xml;base64,AAAA' } },
    { kind: 'image', media: { mime: 'image/jpeg', name: 'x.jpg', size: 800000, dataUrl: jpeg(100) } },
    { kind: 'file', media: { mime: 'application/zip', name: 'x.zip', size: 10, dataUrl: 'data:application/zip;base64,AAAA' } },
    { kind: 'text', text: 'x'.repeat(2001) }
  ]) {
    let code = '';
    await c.send('alice', 'bob', bad).catch((e) => { code = e.dmCode; });
    if (!['type', 'size', 'too-long'].includes(code)) throw new Error('client should refuse ' + JSON.stringify(bad).slice(0, 80) + ' got ' + code);
  }
  if (await read('dmThreads/alice:bob')) throw new Error('nothing may be written');
});
