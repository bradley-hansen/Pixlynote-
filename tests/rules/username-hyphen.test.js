'use strict';
// Username hyphen (to-do #16). Rules emulator only, never production.
// firestore.rules never constrains the characters of a username (users/{username} is a free path segment), so a
// hyphenated account is created and used exactly like any other. No rules change: these tests prove the current
// rules with the same writes the app's sign-up makes (public doc, then private/account, then uidIndex).
const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc } = require('firebase/firestore');

let env;
const UID = { jane: 'uid-jane-doe', mallory: 'uid-mallory' };
const real = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'password' } }).firestore();
const anon = () => env.authenticatedContext('anon-visitor', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const nobody = () => env.unauthenticatedContext().firestore();

function signupPublic(u, uid) {
  // What the guarded setDoc sends to users/{u} for a new account (private and privilege fields split off).
  return {
    username: u, fullName: 'Jane Doe', businessName: '', personalName: 'Jane Doe', dbaName: '', accountType: 'personal',
    avatar: '', photoURL: '', bio: '', link: '', businessIndustry: '', businessIndustryOther: '',
    tosAcceptedAt: 1764000000000, tosVersion: '2026-11-28', createdAt: 1764000000000, lastUpdated: 1764000000000,
    uid, authEmail: u + '.0123456789ab@users.pixlynote.app'
  };
}

before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-pixlynote-username-hyphen',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) }
  });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users/mallory'), { username: 'mallory', uid: UID.mallory, tosAcceptedAt: 1764000000000 });
    await setDoc(doc(ctx.firestore(), 'uidIndex/' + UID.mallory), { username: 'mallory' });
  });
});

test('username hyphen: a new account signs up as users/jane-doe (public doc, private/account, uidIndex) and owns it', async () => {
  const db = real(UID.jane);
  await assertSucceeds(setDoc(doc(db, 'users/jane-doe'), signupPublic('jane-doe', UID.jane), { merge: true }));
  await assertSucceeds(setDoc(doc(db, 'users/jane-doe/private/account'), { email: 'jane@example.test', phone: '' }, { merge: true }));
  await assertSucceeds(setDoc(doc(db, 'uidIndex/' + UID.jane), { username: 'jane-doe', updatedAt: 1764000000000 }));
  await assertSucceeds(setDoc(doc(db, 'users/jane-doe'), { bio: 'hi', lastUpdated: 1764000000001 }, { merge: true }));
  await assertSucceeds(getDoc(doc(db, 'users/jane-doe/private/account')));
  let d = null;
  await env.withSecurityRulesDisabled(async (ctx) => { d = (await getDoc(doc(ctx.firestore(), 'users/jane-doe'))).data(); });
  if (!d || d.username !== 'jane-doe' || d.bio !== 'hi') throw new Error('hyphenated doc not stored as jane-doe');
});

test('username hyphen: anyone can read the public profile; only the owner reads private/account', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users/jane-doe'), signupPublic('jane-doe', UID.jane));
    await setDoc(doc(ctx.firestore(), 'users/jane-doe/private/account'), { email: 'jane@example.test' });
  });
  await assertSucceeds(getDoc(doc(nobody(), 'users/jane-doe')));
  await assertSucceeds(getDoc(doc(real(UID.mallory), 'users/jane-doe')));
  await assertFails(getDoc(doc(real(UID.mallory), 'users/jane-doe/private/account')));
  await assertFails(getDoc(doc(nobody(), 'users/jane-doe/private/account')));
});

test('username hyphen: nobody else can create, take over or edit users/jane-doe, and the uidIndex cannot point at it falsely', async () => {
  await assertFails(setDoc(doc(nobody(), 'users/jane-doe'), signupPublic('jane-doe', 'x')));
  await assertFails(setDoc(doc(anon(), 'users/jane-doe'), signupPublic('jane-doe', 'anon-visitor')));
  await assertFails(setDoc(doc(real(UID.mallory), 'users/jane-doe'), signupPublic('jane-doe', UID.jane)));
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'users/jane-doe'), signupPublic('jane-doe', UID.jane)); });
  await assertFails(setDoc(doc(real(UID.mallory), 'users/jane-doe'), { bio: 'pwned' }, { merge: true }));
  await assertFails(setDoc(doc(real(UID.mallory), 'users/jane-doe'), { uid: UID.mallory }, { merge: true }));
  await assertFails(setDoc(doc(real(UID.mallory), 'uidIndex/' + UID.mallory), { username: 'jane-doe' }));
  await assertFails(setDoc(doc(real(UID.jane), 'users/jane-doe'), { isVerified: true }, { merge: true }));
});
