'use strict';
// Story views: a view row is written only by the account that opened someone else's story. Rules emulator only.
const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, collection, query, where } = require('firebase/firestore');

let env;
const UID = { owner: 'uid-owner', alice: 'uid-alice', bob: 'uid-bob', priv: 'uid-priv', deleg: 'uid-deleg', admin: 'uid-admin' };
const real = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'password' } }).firestore();
const nobody = () => env.unauthenticatedContext().firestore();

before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-pixlynote-story-views',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) }
  });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put('users/story_owner', { username: 'story_owner', uid: UID.owner, isPrivate: false, delegateUids: [UID.deleg] });
    await put('users/alice', { username: 'alice', uid: UID.alice, isPrivate: false });
    await put('users/bob', { username: 'bob', uid: UID.bob, isPrivate: false });
    await put('users/private_pat', { username: 'private_pat', uid: UID.priv, isPrivate: true });
    await put('users/deleg', { username: 'deleg', uid: UID.deleg, isPrivate: false });
    await put('users/pixlynote', { username: 'pixlynote', uid: UID.admin, isPrivate: false });
    await put('users/private_pat/followers/alice', { username: 'alice' });
    for (const [n, u] of Object.entries({ story_owner: UID.owner, alice: UID.alice, bob: UID.bob, private_pat: UID.priv, deleg: UID.deleg, pixlynote: UID.admin })) {
      await put('uidIndex/' + u, { username: n });
    }
  });
});
const view = (owner, sid, viewer, extra) => Object.assign({ owner, storyId: sid, viewer, viewedAt: Date.now() }, extra || {});
const vref = (db, owner, sid, viewer) => doc(db, 'storyViews/' + owner + '__' + sid + '__' + viewer);
const mk = async (owner, sid, viewer) => env.withSecurityRulesDisabled(async (ctx) => setDoc(vref(ctx.firestore(), owner, sid, viewer), view(owner, sid, viewer)));

test('a signed-in account can record its own view of a public account\'s story', async () => {
  await assertSucceeds(setDoc(vref(real(UID.alice), 'story_owner', '1700', 'alice'), view('story_owner', '1700', 'alice')));
});
test('you cannot record a view in someone else\'s name', async () => {
  await assertFails(setDoc(vref(real(UID.alice), 'story_owner', '1700', 'bob'), view('story_owner', '1700', 'bob')));
  await assertFails(setDoc(vref(real(UID.alice), 'story_owner', '1700', 'pixlynote'), view('story_owner', '1700', 'pixlynote')));
});
test('a Privileged Access delegate cannot record a view as the managed account', async () => {
  // deleg is a delegate of story_owner but signs in as itself, so a row naming story_owner as the viewer is denied
  await assertFails(setDoc(vref(real(UID.deleg), 'alice', '1700', 'story_owner'), view('alice', '1700', 'story_owner')));
});
test('the owner cannot add a view of their own story', async () => {
  await assertFails(setDoc(vref(real(UID.owner), 'story_owner', '1700', 'story_owner'), view('story_owner', '1700', 'story_owner')));
});
test('signed-out visitors cannot record a view', async () => {
  await assertFails(setDoc(vref(nobody(), 'story_owner', '1700', 'alice'), view('story_owner', '1700', 'alice')));
});
test('the doc id must match owner, story and viewer; no extra fields', async () => {
  await assertFails(setDoc(doc(real(UID.alice), 'storyViews/anything'), view('story_owner', '1700', 'alice')));
  await assertFails(setDoc(vref(real(UID.alice), 'story_owner', '1700', 'alice'), view('story_owner', '1700', 'alice', { extra: 1 })));
  await assertFails(setDoc(vref(real(UID.alice), 'story_owner', '1700', 'alice'), view('story_owner', 1700, 'alice')));
});
test('a view of a story that belongs to nobody (no such account) is denied', async () => {
  await assertFails(setDoc(vref(real(UID.alice), 'ghost_user', '1', 'alice'), view('ghost_user', '1', 'alice')));
});
test('private account: only an approved connection can record a view', async () => {
  await assertSucceeds(setDoc(vref(real(UID.alice), 'private_pat', '5', 'alice'), view('private_pat', '5', 'alice')));
  await assertFails(setDoc(vref(real(UID.bob), 'private_pat', '5', 'bob'), view('private_pat', '5', 'bob')));
});
test('a view cannot be rewritten or deleted by the viewer', async () => {
  await mk('story_owner', '1700', 'alice');
  await assertFails(setDoc(vref(real(UID.alice), 'story_owner', '1700', 'alice'), view('story_owner', '1700', 'alice')));
  await assertFails(updateDoc(vref(real(UID.alice), 'story_owner', '1700', 'alice'), { viewedAt: 1 }));
  await assertFails(deleteDoc(vref(real(UID.alice), 'story_owner', '1700', 'alice')));
  await assertFails(deleteDoc(vref(real(UID.owner), 'story_owner', '1700', 'alice')));
});
test('the story owner can list who viewed a story; other people cannot', async () => {
  await mk('story_owner', '1700', 'alice');
  await mk('story_owner', '1700', 'bob');
  const q = (db, o) => query(collection(db, 'storyViews'), where('owner', '==', o), where('storyId', '==', '1700'));
  const snap = await assertSucceeds(getDocs(q(real(UID.owner), 'story_owner')));
  if (snap.size !== 2) throw new Error('owner saw ' + snap.size + ' views, expected 2');
  await assertFails(getDocs(q(real(UID.alice), 'story_owner')));
  await assertFails(getDocs(q(real(UID.bob), 'story_owner')));
  await assertFails(getDocs(q(nobody(), 'story_owner')));
});
test('a Privileged Access delegate of the owner can read the list; admin can read and delete', async () => {
  await mk('story_owner', '1700', 'alice');
  const q = (db) => query(collection(db, 'storyViews'), where('owner', '==', 'story_owner'), where('storyId', '==', '1700'));
  await assertSucceeds(getDocs(q(real(UID.deleg))));
  await assertSucceeds(getDocs(q(real(UID.admin))));
  await assertSucceeds(getDoc(vref(real(UID.admin), 'story_owner', '1700', 'alice')));
  await assertSucceeds(deleteDoc(vref(real(UID.admin), 'story_owner', '1700', 'alice')));
});
