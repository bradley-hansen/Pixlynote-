'use strict';
// AI-generated photo label (COS-86). Rules emulator only, never production.
//   posts/{id}.aiLabel / aiLabelSource / aiScanScore / aiScannedAt / aiScanTries
//   are written only by the Worker (service account, which bypasses rules) or @pixlynote. No other account can add, change or remove them.
const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField, arrayUnion } = require('firebase/firestore');

let env;
const UID = { admin: 'uid-admin', alice: 'uid-alice', mallory: 'uid-mallory', deb: 'uid-deb' };
const real = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'password' } }).firestore();
const nobody = () => env.unauthenticatedContext().firestore();
const AI = { aiLabel: 'ai', aiLabelSource: 'metadata', aiScannedAt: 1795000000000 };
const NEW_POST = (id) => ({ id, author: 'alice', authorPrivate: false, caption: 'new', image: 'data:image/jpeg;base64,/9j/AA==', comments: [], views: 0, audience: 'public' });

before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-pixlynote-ai-label',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) }
  });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put('users/pixlynote', { username: 'pixlynote', uid: UID.admin, isPrivate: false });
    await put('users/alice', { username: 'alice', uid: UID.alice, isPrivate: false, delegateUids: [UID.deb], delegateGrants: { [UID.deb]: ['post'] } });
    await put('users/mallory', { username: 'mallory', uid: UID.mallory, isPrivate: false });
    await put('users/deb', { username: 'deb', uid: UID.deb, isPrivate: false });
    for (const [n, u] of Object.entries({ pixlynote: UID.admin, alice: UID.alice, mallory: UID.mallory, deb: UID.deb })) await put('uidIndex/' + u, { username: n });
    await put('posts/p_clean', { id: 'p_clean', author: 'alice', authorPrivate: false, caption: 'clean', comments: [], views: 0, likedBy: [] });
    await put('posts/p_ai', Object.assign({ id: 'p_ai', author: 'alice', authorPrivate: false, caption: 'labeled', comments: [], views: 0, likedBy: [] }, AI));
  });
});
const ref = (db, p) => doc(db, p);

test('ai label rules: an owner can still create a normal photo post (no label fields)', async () => {
  await assertSucceeds(setDoc(ref(real(UID.alice), 'posts/p_new'), NEW_POST('p_new')));
});
test('ai label rules: an owner cannot create a post that already carries a label or scan marker (every field)', async () => {
  for (const f of [{ aiLabel: 'ai' }, { aiLabel: 'likely' }, { aiLabelSource: 'metadata' }, { aiScanScore: 0.1 }, { aiScannedAt: 1 }, { aiScanTries: 3 }]) {
    await assertFails(setDoc(ref(real(UID.alice), 'posts/p_try'), Object.assign(NEW_POST('p_try'), f)));
  }
});
test('ai label rules: an owner cannot add a label to their own post (so they cannot fake one either)', async () => {
  await assertFails(updateDoc(ref(real(UID.alice), 'posts/p_clean'), { aiLabel: 'ai' }));
  await assertFails(setDoc(ref(real(UID.alice), 'posts/p_clean'), { aiLabel: 'likely' }, { merge: true }));
});
test('ai label rules: an owner cannot mark a post as already scanned (which would stop the scan and so the label)', async () => {
  await assertFails(updateDoc(ref(real(UID.alice), 'posts/p_clean'), { aiScannedAt: Date.now() }));
  await assertFails(updateDoc(ref(real(UID.alice), 'posts/p_clean'), { aiScanTries: 99 }));
});
test('ai label rules: an owner cannot remove, soften or edit a label the system applied', async () => {
  await assertFails(updateDoc(ref(real(UID.alice), 'posts/p_ai'), { aiLabel: deleteField() }));
  await assertFails(updateDoc(ref(real(UID.alice), 'posts/p_ai'), { aiLabel: 'likely' }));
  await assertFails(updateDoc(ref(real(UID.alice), 'posts/p_ai'), { aiLabelSource: 'scan' }));
  await assertFails(updateDoc(ref(real(UID.alice), 'posts/p_ai'), { aiScannedAt: deleteField() }));
  await assertFails(setDoc(ref(real(UID.alice), 'posts/p_ai'), { id: 'p_ai', author: 'alice', authorPrivate: false, caption: 'wiped' }));
});
test('ai label rules: the label survives normal owner edits, and the owner can still delete the post', async () => {
  await assertSucceeds(updateDoc(ref(real(UID.alice), 'posts/p_ai'), { caption: 'edited caption', edited: true }));
  await assertSucceeds(setDoc(ref(real(UID.alice), 'posts/p_ai'), { caption: 'merged edit' }, { merge: true }));
  const snap = await assertSucceeds(getDoc(ref(real(UID.mallory), 'posts/p_ai')));
  if (snap.data().aiLabel !== 'ai') throw new Error('label lost after owner edits');
  await assertSucceeds(deleteDoc(ref(real(UID.alice), 'posts/p_ai')));
});
test('ai label rules: other accounts and a Privileged Access delegate cannot write label fields', async () => {
  await assertFails(updateDoc(ref(real(UID.mallory), 'posts/p_clean'), { aiLabel: 'ai' }));
  await assertFails(updateDoc(ref(real(UID.mallory), 'posts/p_ai'), { aiLabel: deleteField() }));
  await assertFails(updateDoc(ref(nobody(), 'posts/p_ai'), { aiLabel: deleteField() }));
  const stamped = Object.assign(NEW_POST('p_deleg'), { delegatedBy: 'deb' });
  await assertSucceeds(setDoc(ref(real(UID.deb), 'posts/p_deleg'), stamped));
  await assertFails(setDoc(ref(real(UID.deb), 'posts/p_deleg2'), Object.assign(NEW_POST('p_deleg2'), { delegatedBy: 'deb', aiLabel: 'ai' })));
  await assertFails(updateDoc(ref(real(UID.deb), 'posts/p_clean'), { aiLabel: 'ai' }));
});
test('ai label rules: likes, views and comments from other people still work on a labeled post', async () => {
  await assertSucceeds(updateDoc(ref(real(UID.mallory), 'posts/p_ai'), { likedBy: arrayUnion('mallory') }));
  await assertSucceeds(updateDoc(ref(real(UID.mallory), 'posts/p_ai'), { views: 1 }));
});
test('ai label rules: everyone, signed in or not, can read the label (it is public data)', async () => {
  const a = await assertSucceeds(getDoc(ref(nobody(), 'posts/p_ai')));
  if (a.data().aiLabel !== 'ai' || a.data().aiLabelSource !== 'metadata') throw new Error('label not readable');
});
test('ai label rules: @pixlynote (admin) can write label fields; the Worker service account bypasses rules entirely', async () => {
  await assertSucceeds(updateDoc(ref(real(UID.admin), 'posts/p_clean'), { aiLabel: 'likely', aiLabelSource: 'scan', aiScanScore: 0.91, aiScannedAt: Date.now() }));
  await env.withSecurityRulesDisabled(async (ctx) => {
    await updateDoc(doc(ctx.firestore(), 'posts/p_clean'), { aiLabel: 'ai', aiLabelSource: 'metadata' });
  });
});
