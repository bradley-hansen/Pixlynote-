'use strict';
// Direct Messages end to end between two signed-in test accounts (COS-71), against the Firestore emulator with the
// real firestore.rules and the app's own data core (index.html <script id="pixly-dm-core">). Each account has its
// own client and live listeners, like two phones. Never touches production.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, getFirestore, connectFirestoreEmulator, terminate } = require('firebase/firestore');
const { initializeApp, deleteApp } = require('firebase/app');
const { loadCoreFactory, fbFor } = require('../helpers/dm-core-loader');

const createCore = loadCoreFactory();
let env;
const NAMES = ['ana_live', 'ben_live', 'cy_live', 'pixlynote'];
const UID = Object.fromEntries(NAMES.map((n) => [n, 'uid-' + n]));
function client(n) {
  const db = env.authenticatedContext(UID[n], { firebase: { sign_in_provider: 'password' } }).firestore();
  return { db, dm: createCore(fbFor(db), { sendTimeoutMs: 8000 }) };
}
async function seed() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const n of NAMES) {
      await setDoc(doc(db, 'users/' + n), { username: n, uid: UID[n], fullName: n.replace('_live', '') });
      await setDoc(doc(db, 'uidIndex/' + UID[n]), { username: n });
    }
    // ben follows ana -> ana's messages go straight to ben's inbox. cy follows nobody.
    await setDoc(doc(db, 'users/ana_live/followers/ben_live'), { username: 'ben_live', followedAt: 1 });
  });
}
async function read(p) {
  let d;
  await env.withSecurityRulesDisabled(async (ctx) => { const s = await getDoc(doc(ctx.firestore(), p)); d = s.exists() ? s.data() : undefined; });
  return d;
}
// Wait until a live listener reports something matching pred.
function waitFor(subscribe, pred, label, ms = 8000) {
  return new Promise((resolve, reject) => {
    let unsub = () => {};
    const t = setTimeout(() => { unsub(); reject(new Error('timed out waiting for ' + label)); }, ms);
    unsub = subscribe((v) => { if (pred(v)) { clearTimeout(t); setTimeout(() => unsub(), 0); resolve(v); } }, (e) => { clearTimeout(t); reject(new Error(label + ': ' + JSON.stringify(e))); });
  });
}

before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-pixlynote-dm-live',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) }
  });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); await seed(); });

test('live: ana sends, ben\'s open inbox gets it in real time with an unread count; ben reads it, ana sees "Seen"; ben replies live', async () => {
  const ana = client('ana_live');
  const ben = client('ben_live');
  // ben is already listening (inbox open) before anything exists
  const benInbox = waitFor((cb, err) => ben.dm.subscribeThreads('ben_live', cb, err),
    (ts) => ts.length === 1 && ts[0].lastMessage && ts[0].lastMessage.preview === 'Hi Ben 👋' && ts[0].unread === 1, 'ben inbox shows the new message');
  const r = await ana.dm.send('ana_live', 'ben_live', { kind: 'text', text: 'Hi Ben 👋' });
  assert.equal(r.status, 'active');
  const [t] = await benInbox;
  assert.equal(t.other, 'ana_live');
  assert.equal(t.isRequestToMe, false, 'ben follows ana: inbox, not Requests');
  // ben's open thread shows the message
  const msgs = await waitFor((cb, err) => ben.dm.subscribeMessages('ben_live', t.id, cb, err), (ms) => ms.length === 1, 'ben sees the message');
  assert.equal(msgs[0].text, 'Hi Ben 👋');
  assert.equal(msgs[0].mine, false);
  // ana is watching her thread; ben opens it -> read
  const anaSeen = waitFor((cb, err) => ana.dm.subscribeThreads('ana_live', cb, err),
    (ts) => ts[0] && ts[0].otherReadAtMs >= ts[0].lastMessage.atMs, 'ana sees ben read it');
  await ben.dm.markRead('ben_live', t.id);
  await anaSeen;
  assert.equal((await read('dmThreads/' + t.id)).unread.ben_live, 0);
  // reply arrives live at ana with unread 1
  const anaGets = waitFor((cb, err) => ana.dm.subscribeThreads('ana_live', cb, err),
    (ts) => ts[0] && ts[0].lastMessage.sender === 'ben_live' && ts[0].unread === 1, 'ana gets the reply');
  await ben.dm.send('ben_live', 'ana_live', { kind: 'text', text: 'Hey Ana!' });
  await anaGets;
});

test('live: a message from someone cy does not follow lands in cy\'s Requests; decline stops more messages; accept lets cy reply', async () => {
  const ana = client('ana_live');
  const cy = client('cy_live');
  const req = waitFor((cb, err) => cy.dm.subscribeThreads('cy_live', cb, err), (ts) => ts.length === 1 && ts[0].isRequestToMe, 'cy request');
  await ana.dm.send('ana_live', 'cy_live', { kind: 'text', text: 'Can I feature your photo?' });
  const [t] = await req;
  assert.equal(t.status, 'request');
  // cy can't reply before accepting (client refuses and the server would too)
  await assert.rejects(cy.dm.send('cy_live', 'ana_live', { kind: 'text', text: 'sure' }), (e) => e.dmCode === 'accept-first');
  await cy.dm.decline('cy_live', t.id);
  await assert.rejects(ana.dm.send('ana_live', 'cy_live', { kind: 'text', text: 'hello??' }), (e) => e.dmCode === 'denied');
  const after = await read('dmThreads/' + t.id);
  assert.equal(after.lastMessage.preview, 'Can I feature your photo?', 'the declined thread took nothing new');
  await cy.dm.accept('cy_live', t.id);
  const back = waitFor((cb, err) => ana.dm.subscribeThreads('ana_live', cb, err), (ts) => ts[0] && ts[0].lastMessage.sender === 'cy_live', 'ana gets cy reply');
  await cy.dm.send('cy_live', 'ana_live', { kind: 'text', text: 'Yes, go ahead!' });
  await back;
});

test('live: blocking mid-conversation stops both sides; nothing is written', async () => {
  const ana = client('ana_live');
  const ben = client('ben_live');
  await ana.dm.send('ana_live', 'ben_live', { kind: 'text', text: 'hi' });
  await setDoc(doc(ben.db, 'blocks/ben_live'), { users: ['ana_live'], updatedAt: Date.now() });
  await assert.rejects(ana.dm.send('ana_live', 'ben_live', { kind: 'text', text: 'are you there' }), (e) => e.dmCode === 'denied');
  await assert.rejects(ben.dm.send('ben_live', 'ana_live', { kind: 'text', text: 'bye' }), (e) => e.dmCode === 'denied');
  assert.equal((await read('dmThreads/ana_live:ben_live')).lastMessage.preview, 'hi');
});

test('live: offline send fails fast as "offline" and writes nothing; retrying the same message online sends it once', async () => {
  // Offline = a client whose server is unreachable (port 9 is closed). disableNetwork() is not used: in Node the
  // SDK still runs transactions over the wire while the network is "disabled", so it would not be offline at all.
  const offApp = initializeApp({ projectId: 'demo-pixlynote-dm-live' }, 'offline-' + Date.now());
  const offDb = getFirestore(offApp);
  connectFirestoreEmulator(offDb, '127.0.0.1', 9, { mockUserToken: { user_id: UID.ana_live, sub: UID.ana_live, firebase: { sign_in_provider: 'password' } } });
  const offline = createCore(fbFor(offDb), { sendTimeoutMs: 3000 });
  const t0 = Date.now();
  await assert.rejects(offline.send('ana_live', 'ben_live', { kind: 'text', text: 'offline msg' }, 'mOff1'), (e) => ['offline', 'timeout'].includes(e.dmCode));
  assert.ok(Date.now() - t0 < 6000, 'fails within the send timeout');
  await terminate(offDb);
  await deleteApp(offApp);
  assert.equal(await read('dmThreads/ana_live:ben_live'), undefined, 'no thread written while offline');
  // back online (a working connection): the same message id goes through exactly once
  const ana = client('ana_live');
  const r = await ana.dm.send('ana_live', 'ben_live', { kind: 'text', text: 'offline msg' }, 'mOff1');
  assert.equal(r.id, 'mOff1');
  const again = await ana.dm.send('ana_live', 'ben_live', { kind: 'text', text: 'offline msg' }, 'mOff1');
  assert.ok(again.already, 'second retry is a no-op');
  assert.equal((await read('dmThreads/ana_live:ben_live')).unread.ben_live, 1);
});

test('live: photo and PDF arrive with their data; oversize and wrong-type files are refused before sending', async () => {
  const ana = client('ana_live');
  const ben = client('ben_live');
  const px = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  await ana.dm.send('ana_live', 'ben_live', { kind: 'image', text: 'sunset', media: { mime: 'image/png', name: 'p.png', size: 68, dataUrl: px, w: 1, h: 1 } });
  await ana.dm.send('ana_live', 'ben_live', { kind: 'file', text: '', media: { mime: 'application/pdf', name: 'rates.pdf', size: 4, dataUrl: 'data:application/pdf;base64,JVBERg==' } });
  const msgs = await waitFor((cb, err) => ben.dm.subscribeMessages('ben_live', 'ana_live:ben_live', cb, err), (ms) => ms.length === 2, 'ben gets the media');
  assert.equal(msgs[0].kind, 'image');
  assert.equal(msgs[0].media.dataUrl, px);
  assert.equal(msgs[1].media.name, 'rates.pdf');
  const t = await read('dmThreads/ana_live:ben_live');
  assert.equal(t.lastMessage.preview, '📎 rates.pdf');
  await assert.rejects(ana.dm.send('ana_live', 'ben_live', { kind: 'image', media: { mime: 'image/jpeg', name: 'big.jpg', size: 900000, dataUrl: 'data:image/jpeg;base64,AAAA' } }), (e) => e.dmCode === 'size');
  await assert.rejects(ana.dm.send('ana_live', 'ben_live', { kind: 'file', media: { mime: 'application/zip', name: 'x.zip', size: 4, dataUrl: 'data:application/zip;base64,AAAA' } }), (e) => e.dmCode === 'type');
  await assert.rejects(ana.dm.send('ana_live', 'ben_live', { kind: 'image', media: { mime: 'image/svg+xml', name: 'x.svg', size: 4, dataUrl: 'data:image/svg+xml;base64,AAAA' } }), (e) => e.dmCode === 'type');
  assert.equal((await read('dmThreads/ana_live:ben_live')).unread.ben_live, 2, 'refused files wrote nothing');
});
