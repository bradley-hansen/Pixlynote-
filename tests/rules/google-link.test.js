'use strict';
// COS-68: the real Firebase Auth emulator + real firestore.rules, driving the same steps index.html takes.
// A Google identity whose address differs from the account's email is linked after the account's password
// sign-in; after logout, Google alone returns the account's uid, and uidIndex/{uid} names the account.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { initializeApp, deleteApp } = require('firebase/app');
const {
  getAuth, connectAuthEmulator, signInWithEmailAndPassword, createUserWithEmailAndPassword, signInWithCredential,
  GoogleAuthProvider, linkWithCredential, deleteUser, signOut
} = require('firebase/auth');
const { getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc } = require('firebase/firestore');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');

const PROJECT = process.env.GCLOUD_PROJECT || 'demo-pixlynote-rules';
const [FS_HOST, FS_PORT] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
let env, app, auth, db;

// The Auth emulator accepts an unsigned JSON id token for google.com.
const googleCred = (sub, email) => GoogleAuthProvider.credential(JSON.stringify({ sub, email, email_verified: true }));
const isGoogleOnly = (u) => u.providerData.length > 0 && u.providerData.every((p) => p.providerId === 'google.com');
const googleEmailOf = (u) => ((u.providerData.find((p) => p.providerId === 'google.com') || {}).email || '');

async function clearAuth() {
  await fetch(`http://${AUTH_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
}
async function makeAccount(username, password) {
  const cred = await createUserWithEmailAndPassword(auth, `${username}@users.pixlynote.test`, password);
  const uid = cred.user.uid;
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users', username), { username, uid, authEmail: `${username}@users.pixlynote.test`, email: `${username}@hotmail.test` });
  });
  // The app writes uidIndex on the owner's login (rules: owner only).
  await setDoc(doc(db, 'uidIndex', uid), { username, updatedAt: Date.now() });
  await signOut(auth);
  return uid;
}
// index.html signInWithGoogle: sign in, then read uidIndex/{uid} as that user.
async function googleSignIn(sub, email) {
  const r = await signInWithCredential(auth, googleCred(sub, email));
  const snap = await getDoc(doc(db, 'uidIndex', r.user.uid));
  return { user: r.user, username: snap.exists() ? snap.data().username : '' };
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host: FS_HOST, port: Number(FS_PORT) }
  });
  app = initializeApp({ apiKey: 'fake-api-key', projectId: PROJECT, authDomain: 'localhost' }, 'google-link-test');
  auth = getAuth(app);
  connectAuthEmulator(auth, 'http://' + AUTH_HOST, { disableWarnings: true });
  db = getFirestore(app);
  connectFirestoreEmulator(db, FS_HOST, Number(FS_PORT));
});
after(async () => {
  try { await signOut(auth); } catch (e) {}
  if (app) await deleteApp(app);
  if (env) { await env.clearFirestore(); await env.cleanup(); }
  await clearAuth().catch(() => {});
});

test('different Google address: temp user removed, linked after password, Google alone then returns the account every time', async () => {
  await clearAuth(); await env.clearFirestore();
  const acctUid = await makeAccount('brad_test', 'Secret-Pass-1');

  // 1) First Google sign-in: no uidIndex for the new Google-only user (this is the old "asks again" state).
  let g = await googleSignIn('g-sub-1', 'brad.other@gmail.com');
  assert.equal(g.username, '', 'new Google identity is not an account yet');
  assert.ok(isGoogleOnly(g.user), 'temporary user is Google-only');
  assert.notEqual(g.user.uid, acctUid);

  // 2) "Log in to an existing account": the app removes the temporary user, keeping the credential.
  await deleteUser(g.user);
  await signOut(auth);

  // 3) Wrong password: nothing is linked (sign-in throws before the link step).
  await assert.rejects(signInWithEmailAndPassword(auth, 'brad_test@users.pixlynote.test', 'wrong-pass'));

  // 4) Right password, then link.
  const pw = await signInWithEmailAndPassword(auth, 'brad_test@users.pixlynote.test', 'Secret-Pass-1');
  assert.equal(pw.user.uid, acctUid);
  const linked = await linkWithCredential(pw.user, googleCred('g-sub-1', 'brad.other@gmail.com'));
  assert.equal(googleEmailOf(linked.user), 'brad.other@gmail.com', 'Account Info can read the linked Google address');
  assert.ok(!isGoogleOnly(linked.user), 'the account keeps its password');
  await signOut(auth);

  // 5) Logout, Google again (twice): same uid, uidIndex names the account, no password asked.
  for (let i = 0; i < 2; i++) {
    g = await googleSignIn('g-sub-1', 'brad.other@gmail.com');
    assert.equal(g.user.uid, acctUid, 'Google returns the account uid (try ' + (i + 1) + ')');
    assert.equal(g.username, 'brad_test', 'uidIndex names the account (try ' + (i + 1) + ')');
    assert.equal(googleEmailOf(g.user), 'brad.other@gmail.com');
    await signOut(auth);
  }
  // The password still works too.
  const again = await signInWithEmailAndPassword(auth, 'brad_test@users.pixlynote.test', 'Secret-Pass-1');
  assert.equal(again.user.uid, acctUid);
  await signOut(auth);
});

test('matching address: same flow links and signs in', async () => {
  await clearAuth(); await env.clearFirestore();
  const acctUid = await makeAccount('match_test', 'Secret-Pass-2');
  let g = await googleSignIn('g-sub-2', 'match_test@hotmail.test');
  assert.equal(g.username, '');
  await deleteUser(g.user); await signOut(auth);
  const pw = await signInWithEmailAndPassword(auth, 'match_test@users.pixlynote.test', 'Secret-Pass-2');
  await linkWithCredential(pw.user, googleCred('g-sub-2', 'match_test@hotmail.test'));
  await signOut(auth);
  g = await googleSignIn('g-sub-2', 'match_test@hotmail.test');
  assert.equal(g.user.uid, acctUid);
  assert.equal(g.username, 'match_test');
  await signOut(auth);
});

test('a Google identity already linked to another account is refused, and the other account keeps it', async () => {
  await clearAuth(); await env.clearFirestore();
  const aUid = await makeAccount('acct_a', 'Secret-Pass-3');
  await makeAccount('acct_b', 'Secret-Pass-4');
  // Link G to A.
  let g = await googleSignIn('g-sub-3', 'shared@gmail.com');
  await deleteUser(g.user); await signOut(auth);
  let pw = await signInWithEmailAndPassword(auth, 'acct_a@users.pixlynote.test', 'Secret-Pass-3');
  await linkWithCredential(pw.user, googleCred('g-sub-3', 'shared@gmail.com'));
  await signOut(auth);
  // B tries to link the same Google identity.
  pw = await signInWithEmailAndPassword(auth, 'acct_b@users.pixlynote.test', 'Secret-Pass-4');
  await assert.rejects(linkWithCredential(pw.user, googleCred('g-sub-3', 'shared@gmail.com')), (e) => /credential-already-in-use|already/i.test(String(e.code || e.message)));
  assert.equal(googleEmailOf(auth.currentUser), '', 'B did not get Google');
  await signOut(auth);
  // Google still signs in to A, and the app's guard would never delete A (it is not Google-only).
  g = await googleSignIn('g-sub-3', 'shared@gmail.com');
  assert.equal(g.user.uid, aUid);
  assert.equal(g.username, 'acct_a');
  assert.ok(!isGoogleOnly(g.user), 'A is not Google-only, so the app never treats it as temporary');
  await signOut(auth);
});

test('rules: a Google session can read only its own uidIndex entry, and cannot claim another account', async () => {
  await clearAuth(); await env.clearFirestore();
  const aUid = await makeAccount('acct_c', 'Secret-Pass-5');
  const g = await signInWithCredential(auth, googleCred('g-sub-4', 'stranger@gmail.com'));
  await assert.rejects(getDoc(doc(db, 'uidIndex', aUid)), 'cannot read another uid entry');
  await assert.rejects(setDoc(doc(db, 'uidIndex', g.user.uid), { username: 'acct_c', updatedAt: Date.now() }), 'cannot map itself to an account it does not own');
  await signOut(auth);
});

test('root cause: while the temporary Google-only user exists, the Google identity cannot be linked to the account', async () => {
  await clearAuth(); await env.clearFirestore();
  const acctUid = await makeAccount('old_bug', 'Secret-Pass-6');
  let g = await googleSignIn('g-sub-5', 'other@gmail.com');
  await signOut(auth); // old flow: temp user left behind, then a password login
  const pw = await signInWithEmailAndPassword(auth, 'old_bug@users.pixlynote.test', 'Secret-Pass-6');
  await assert.rejects(linkWithCredential(pw.user, googleCred('g-sub-5', 'other@gmail.com')), (e) => /credential-already-in-use|already/i.test(String(e.code || e.message)));
  await signOut(auth);
  g = await googleSignIn('g-sub-5', 'other@gmail.com');
  assert.notEqual(g.user.uid, acctUid, 'old flow: Google still lands on the temporary user');
  assert.equal(g.username, '', 'old flow: so the app asks to sign up / log in again');
  await signOut(auth);
});
