'use strict';
// Android app push tokens (feat/android-native). Rules emulator only, never production.
// No rules change: the app stores this phone's FCM token in users/{u}/private/pushTokens with the existing
// users/{u}/private/{docId} rule. These tests prove the exact writes the app makes (merge set on sign-in,
// deleteField on Log out) work for the owner and are refused for everyone else.
const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, updateDoc, deleteField } = require('firebase/firestore');

let env;
const UID = { jane: 'uid-jane-push', mallory: 'uid-mallory-push' };
const real = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'password' } }).firestore();
const anon = () => env.authenticatedContext('anon-visitor', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const nobody = () => env.unauthenticatedContext().firestore();
const ID = 'a_' + 'f'.repeat(40);
const entry = (token) => ({ tokens: { [ID]: { token, platform: 'android', app: 'com.pixlynote.app', updatedAt: 1764000000000 } } });

before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-pixlynote-android-push',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) }
  });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users/jane'), { username: 'jane', uid: UID.jane, tosAcceptedAt: 1764000000000 });
    await setDoc(doc(db, 'uidIndex/' + UID.jane), { username: 'jane' });
    await setDoc(doc(db, 'users/mallory'), { username: 'mallory', uid: UID.mallory, tosAcceptedAt: 1764000000000 });
    await setDoc(doc(db, 'uidIndex/' + UID.mallory), { username: 'mallory' });
  });
});

test('android push: the owner stores, refreshes and removes this phone token in users/{u}/private/pushTokens', async () => {
  const db = real(UID.jane);
  await assertSucceeds(setDoc(doc(db, 'users/jane/private/pushTokens'), entry('tok-1'), { merge: true }));
  await assertSucceeds(setDoc(doc(db, 'users/jane/private/pushTokens'), entry('tok-2'), { merge: true }));
  await assertSucceeds(getDoc(doc(db, 'users/jane/private/pushTokens')));
  await assertSucceeds(updateDoc(doc(db, 'users/jane/private/pushTokens'), { ['tokens.' + ID]: deleteField() }));
  let d = null;
  await env.withSecurityRulesDisabled(async (ctx) => { d = (await getDoc(doc(ctx.firestore(), 'users/jane/private/pushTokens'))).data(); });
  if (!d || !d.tokens || Object.keys(d.tokens).length !== 0) throw new Error('token entry not removed: ' + JSON.stringify(d));
});

test('android push: nobody else can read or change an account push tokens', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'users/jane/private/pushTokens'), entry('tok-1')); });
  await assertFails(getDoc(doc(real(UID.mallory), 'users/jane/private/pushTokens')));
  await assertFails(getDoc(doc(anon(), 'users/jane/private/pushTokens')));
  await assertFails(getDoc(doc(nobody(), 'users/jane/private/pushTokens')));
  await assertFails(setDoc(doc(real(UID.mallory), 'users/jane/private/pushTokens'), entry('evil'), { merge: true }));
  await assertFails(updateDoc(doc(real(UID.mallory), 'users/jane/private/pushTokens'), { ['tokens.' + ID]: deleteField() }));
  await assertFails(setDoc(doc(anon(), 'users/jane/private/pushTokens'), entry('evil'), { merge: true }));
  await assertFails(setDoc(doc(nobody(), 'users/jane/private/pushTokens'), entry('evil'), { merge: true }));
});
