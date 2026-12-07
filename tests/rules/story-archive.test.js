'use strict';
// Archive > Stories (COS-127). Rules emulator only, never production.
// users/{u}/storyArchive/{id} is readable and writable only by the account owner: not another signed-in account,
// not a Privileged Access delegate (even with every grant), not @pixlynote admin, not a signed-out visitor.

const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, deleteDoc, collection, getDocs } = require('firebase/firestore');

let env;
const UID = { owner: 'uid-owner', del: 'uid-del', mallory: 'uid-mallory', admin: 'uid-admin' };
const real = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'password' } }).firestore();
const nobody = () => env.unauthenticatedContext().firestore();

async function seed() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put('users/pixlynote', { username: 'pixlynote', uid: UID.admin, accountType: 'business' });
    await put('users/owner', {
      username: 'owner', uid: UID.owner, accountType: 'personal', isPrivate: false, tosAcceptedAt: 1764000000000,
      delegateUids: [UID.del],
      delegateGrants: { [UID.del]: ['editProfile', 'dm', 'post', 'note', 'like', 'comment', 'billing', 'deletePost'] }
    });
    await put('users/mallory', { username: 'mallory', uid: UID.mallory, tosAcceptedAt: 1764000000000 });
    await put('users/del', { username: 'del', uid: UID.del, tosAcceptedAt: 1764000000000 });
    for (const [n, u] of Object.entries({ pixlynote: UID.admin, owner: UID.owner, mallory: UID.mallory, del: UID.del })) {
      await put('uidIndex/' + u, { username: n });
    }
    await put('users/owner/storyArchive/s1', { id: 's1', username: 'owner', image: 'data:image/png;base64,AAAA', caption: 'old', timestamp: 1000, expiredAt: 86401000, audience: 'public', archivedAt: 86401000 });
  });
}

before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-pixlynote-story-archive',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) }
  });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); await seed(); });

const rec = (id, over) => Object.assign({ id, username: 'owner', image: 'data:image/png;base64,AAAA', caption: 'hi', timestamp: 2000, expiredAt: 86402000, audience: 'public', archivedAt: 86402000 }, over || {});

test('owner can read the archive list and one story, and write a copy', async () => {
  const db = real(UID.owner);
  await assertSucceeds(getDocs(collection(db, 'users/owner/storyArchive')));
  await assertSucceeds(getDoc(doc(db, 'users/owner/storyArchive/s1')));
  await assertSucceeds(setDoc(doc(db, 'users/owner/storyArchive/s2'), rec('s2')));
});

test('another signed-in account cannot read, list, write, or delete it', async () => {
  const db = real(UID.mallory);
  await assertFails(getDocs(collection(db, 'users/owner/storyArchive')));
  await assertFails(getDoc(doc(db, 'users/owner/storyArchive/s1')));
  await assertFails(setDoc(doc(db, 'users/owner/storyArchive/s3'), rec('s3')));
  await assertFails(setDoc(doc(db, 'users/owner/storyArchive/s1'), rec('s1', { caption: 'tampered' })));
  await assertFails(deleteDoc(doc(db, 'users/owner/storyArchive/s1')));
});

test('a Privileged Access delegate with every grant cannot read or write it', async () => {
  const db = real(UID.del);
  await assertFails(getDocs(collection(db, 'users/owner/storyArchive')));
  await assertFails(getDoc(doc(db, 'users/owner/storyArchive/s1')));
  await assertFails(setDoc(doc(db, 'users/owner/storyArchive/s4'), rec('s4')));
});

test('@pixlynote admin cannot read it (owner only)', async () => {
  const db = real(UID.admin);
  await assertFails(getDocs(collection(db, 'users/owner/storyArchive')));
  await assertFails(getDoc(doc(db, 'users/owner/storyArchive/s1')));
});

test('a signed-out visitor cannot read or write it, even though the account is public', async () => {
  const db = nobody();
  await assertFails(getDocs(collection(db, 'users/owner/storyArchive')));
  await assertFails(getDoc(doc(db, 'users/owner/storyArchive/s1')));
  await assertFails(setDoc(doc(db, 'users/owner/storyArchive/s5'), rec('s5')));
});

test('the owner cannot write a malformed or foreign record, and cannot delete', async () => {
  const db = real(UID.owner);
  await assertFails(setDoc(doc(db, 'users/owner/storyArchive/s6'), rec('s6', { username: 'mallory' })));
  await assertFails(setDoc(doc(db, 'users/owner/storyArchive/s7'), rec('other_id')));
  await assertFails(setDoc(doc(db, 'users/owner/storyArchive/s8'), rec('s8', { extra: 'x' })));
  await assertFails(setDoc(doc(db, 'users/owner/storyArchive/s9'), rec('s9', { image: 123 })));
  await assertFails(deleteDoc(doc(db, 'users/owner/storyArchive/s1')));
});

test('the live public story list still reads as before (the archive adds no public access)', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users/owner/content/profile'), { userStories: [] });
  });
  await assertSucceeds(getDoc(doc(nobody(), 'users/owner/content/profile')));
});
