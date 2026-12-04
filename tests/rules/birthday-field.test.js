'use strict';
// Optional birthday, gender, and pronouns (COS-91). Rules emulator only, never production.
// Birthday and gender live at users/{u}/birthday/profile and users/{u}/gender/profile (owner and admin only)
// and are also in privateFields(), so they cannot be written onto the public users/{u} doc.
// Pronouns live on the public users/{u} doc so anyone can read them; only the owner or an admin may write them.

const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, deleteDoc, collection, getDocs } = require('firebase/firestore');

let env;
const UID = { owner: 'uid-owner', del: 'uid-del', mallory: 'uid-mallory', admin: 'uid-admin' };
const real = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'password' } }).firestore();
const anon = () => env.authenticatedContext('anon-visitor', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const nobody = () => env.unauthenticatedContext().firestore();

async function seed() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put('users/pixlynote', { username: 'pixlynote', uid: UID.admin, accountType: 'business' });
    await put('users/owner', {
      username: 'owner', uid: UID.owner, accountType: 'personal', fullName: 'Owner',
      tosAcceptedAt: 1764000000000,
      delegateUids: [UID.del],
      delegateGrants: { [UID.del]: ['editProfile', 'dm', 'post', 'note', 'like', 'comment', 'billing', 'deletePost'] }
    });
    await put('users/mallory', { username: 'mallory', uid: UID.mallory, tosAcceptedAt: 1764000000000 });
    await put('users/del', { username: 'del', uid: UID.del, tosAcceptedAt: 1764000000000 });
    await put('users/owner/private/account', { email: 'owner@example.test', phone: '+15555550100' });
    for (const [n, u] of Object.entries({ pixlynote: UID.admin, owner: UID.owner, mallory: UID.mallory, del: UID.del })) {
      await put('uidIndex/' + u, { username: n });
    }
  });
}

before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-pixlynote-birthday',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) }
  });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); await seed(); });

async function stored(p) {
  let d = null;
  await env.withSecurityRulesDisabled(async (ctx) => {
    const snap = await getDoc(doc(ctx.firestore(), p));
    d = snap.exists() ? snap.data() : null;
  });
  return d;
}

async function assertPrivateDoc(col) {
  const ref = doc(real(UID.owner), 'users/owner/' + col + '/profile');
  const field = col === 'gender' ? 'gender' : 'birthday';
  const value = col === 'gender' ? 'female' : '1990-01-15';
  await assertSucceeds(setDoc(ref, { [field]: value, updatedAt: 1 }, { merge: true }));
  const snap = await assertSucceeds(getDoc(ref));
  if (!snap.data() || snap.data()[field] !== value) throw new Error('owner could not read saved ' + col);
  const listed = await assertSucceeds(getDocs(collection(real(UID.owner), 'users/owner/' + col)));
  if (listed.size !== 1) throw new Error('owner should list their own ' + col + ' collection');
  await assertSucceeds(deleteDoc(ref));
  const after = await stored('users/owner/' + col + '/profile');
  if (after) throw new Error('clear should delete the ' + col + ' doc');
}

test('birthday: the owner can save, read, and clear users/{u}/birthday/profile', async () => {
  await assertPrivateDoc('birthday');
});

test('gender: the owner can save, read, and clear users/{u}/gender/profile', async () => {
  await assertPrivateDoc('gender');
});

test('birthday and gender: another account, signed-out, anonymous, and a Privileged Access delegate cannot read or write them', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users/owner/birthday/profile'), { birthday: '1990-01-15', updatedAt: 1 });
    await setDoc(doc(db, 'users/owner/gender/profile'), { gender: 'female', updatedAt: 1 });
  });
  for (const col of ['birthday', 'gender']) {
    for (const [label, db] of [['mallory', real(UID.mallory)], ['signed-out', nobody()], ['anonymous', anon()], ['delegate', real(UID.del)]]) {
      await assertFails(getDoc(doc(db, 'users/owner/' + col + '/profile')), label + ' get ' + col);
      await assertFails(setDoc(doc(db, 'users/owner/' + col + '/profile'), { [col]: 'x' }, { merge: true }), label + ' write ' + col);
      await assertFails(deleteDoc(doc(db, 'users/owner/' + col + '/profile')), label + ' delete ' + col);
      await assertFails(getDocs(collection(db, 'users/owner/' + col)), label + ' list ' + col);
    }
  }
  const b = await stored('users/owner/birthday/profile');
  const g = await stored('users/owner/gender/profile');
  if (!b || b.birthday !== '1990-01-15') throw new Error('birthday must be unchanged after denied writes');
  if (!g || g.gender !== 'female') throw new Error('gender must be unchanged after denied writes');
});

test('birthday and gender: the admin account can read and write another user\'s private docs', async () => {
  for (const [col, field, value] of [['birthday', 'birthday', '1985-06-02'], ['gender', 'gender', 'male']]) {
    const ref = doc(real(UID.admin), 'users/owner/' + col + '/profile');
    await assertSucceeds(setDoc(ref, { [field]: value, updatedAt: 1 }, { merge: true }));
    const snap = await assertSucceeds(getDoc(ref));
    if (!snap.data() || snap.data()[field] !== value) throw new Error('admin could not read ' + col);
    await assertSucceeds(deleteDoc(ref));
    const after = await stored('users/owner/' + col + '/profile');
    if (after) throw new Error('admin clear should delete the ' + col + ' doc');
  }
});

test('birthday and gender: nobody can write them onto the public users/{u} doc', async () => {
  await assertFails(setDoc(doc(real(UID.owner), 'users/owner'), { birthday: '1990-01-15' }, { merge: true }), 'owner birthday on public doc');
  await assertFails(setDoc(doc(real(UID.owner), 'users/owner'), { gender: 'female' }, { merge: true }), 'owner gender on public doc');
  await assertFails(setDoc(doc(real(UID.mallory), 'users/owner'), { birthday: '1990-01-15', gender: 'female' }, { merge: true }), 'mallory private fields on public doc');
  const pub = await stored('users/owner');
  if (pub && (pub.birthday !== undefined || pub.gender !== undefined || pub.birthDate !== undefined)) {
    throw new Error('public user doc must not carry birthday or gender');
  }
  const snap = await assertSucceeds(getDoc(doc(nobody(), 'users/owner')));
  const d = snap.data() || {};
  if (d.birthday !== undefined || d.gender !== undefined) throw new Error('signed-out read of the public doc leaked birthday or gender');
});

test('pronouns: the owner can set and clear them on the public user doc, and anyone can read them', async () => {
  await assertSucceeds(setDoc(doc(real(UID.owner), 'users/owner'), { pronouns: 'he/him' }, { merge: true }));
  for (const [label, db] of [['owner', real(UID.owner)], ['mallory', real(UID.mallory)], ['signed-out', nobody()], ['anonymous', anon()], ['delegate', real(UID.del)]]) {
    const snap = await assertSucceeds(getDoc(doc(db, 'users/owner')), label + ' read pronouns');
    if (!snap.data() || snap.data().pronouns !== 'he/him') throw new Error(label + ' should read public pronouns');
  }
  const pub = await stored('users/owner');
  if (!pub || pub.pronouns !== 'he/him' || pub.fullName !== 'Owner') throw new Error('merge must keep the rest of the public doc');
  await assertSucceeds(setDoc(doc(real(UID.owner), 'users/owner'), { pronouns: '' }, { merge: true }));
  const cleared = await stored('users/owner');
  if (!cleared || cleared.pronouns !== '') throw new Error('owner should be able to clear pronouns to an empty string');
});

test('pronouns: another account, signed-out, anonymous, and an editProfile delegate cannot change them', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users/owner'), { pronouns: 'they/them' }, { merge: true });
  });
  for (const [label, db] of [['mallory', real(UID.mallory)], ['signed-out', nobody()], ['anonymous', anon()], ['delegate', real(UID.del)]]) {
    await assertFails(setDoc(doc(db, 'users/owner'), { pronouns: 'he/him' }, { merge: true }), label + ' write pronouns');
  }
  const d = await stored('users/owner');
  if (!d || d.pronouns !== 'they/them') throw new Error('pronouns must be unchanged after denied writes');
});

test('pronouns: the admin account can write another user\'s pronouns', async () => {
  await assertSucceeds(setDoc(doc(real(UID.admin), 'users/owner'), { pronouns: 'she/her' }, { merge: true }));
  const d = await stored('users/owner');
  if (!d || d.pronouns !== 'she/her') throw new Error('admin should be able to write pronouns');
});
