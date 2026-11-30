'use strict';
// Two-factor sign-in and passkeys (to-do #3). Rules emulator only, never production.
// - authFactors/{uid} (TOTP secret, hashed backup codes, passkey public keys): no client can read or write it,
//   not the owner, a delegate, another account, @pixlynote, or a signed-out visitor. Only the Worker (service account).
// - A 2FA account (claim pxtfa) signed in with only its password (no pxmfa) can do nothing that needs an account.
// - With pxmfa (code, backup code or passkey), and for every account without 2FA, everything works as before.
const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, deleteDoc } = require('firebase/firestore');

let env;
const UID = { owner: 'uid-owner', del: 'uid-del', mallory: 'uid-mallory', admin: 'uid-admin', plain: 'uid-plain' };
const ctx = (uid, extra) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'password' }, ...(extra || {}) }).firestore();
const pwOnly = (uid) => ctx(uid, { pxtfa: true });                                 // 2FA on, password only
const verified = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, pxtfa: true, pxmfa: true }).firestore();
const passkeyNo2fa = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, pxmfa: true }).firestore();
const nobody = () => env.unauthenticatedContext().firestore();

async function seed() {
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put('users/pixlynote', { username: 'pixlynote', uid: UID.admin, accountType: 'business' });
    await put('users/owner', { username: 'owner', uid: UID.owner, fullName: 'Owner', tosAcceptedAt: 1764000000000, delegateUids: [UID.del], delegateGrants: { [UID.del]: ['dm'] } });
    await put('users/owner/private/account', { email: 'owner@example.test', dms: [] });
    await put('users/plain', { username: 'plain', uid: UID.plain, fullName: 'Plain', tosAcceptedAt: 1764000000000 });
    await put('users/mallory', { username: 'mallory', uid: UID.mallory, tosAcceptedAt: 1764000000000 });
    for (const [n, u] of Object.entries({ pixlynote: UID.admin, owner: UID.owner, mallory: UID.mallory, del: UID.del, plain: UID.plain })) await put('uidIndex/' + u, { username: n });
    await put('authFactors/' + UID.owner, { totpSecret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', backup: '["h1"]', passkeys: '[]' });
  });
}

before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-pixlynote-two-factor',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) }
  });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); await seed(); });

test('2FA rules: nobody can read the secrets doc: owner (even verified), delegate, another account, @pixlynote, signed out', async () => {
  const p = 'authFactors/' + UID.owner;
  for (const [who, db] of [['owner verified', verified(UID.owner)], ['owner password-only', pwOnly(UID.owner)], ['delegate', ctx(UID.del)], ['mallory', ctx(UID.mallory)], ['admin', ctx(UID.admin)], ['admin verified', verified(UID.admin)], ['signed out', nobody()]]) {
    await assertFails(getDoc(doc(db, p)), who + ' read');
  }
});

test('2FA rules: nobody can write the secrets doc (no client can plant a secret, a passkey key or backup codes, or delete them)', async () => {
  const p = 'authFactors/' + UID.owner;
  for (const db of [verified(UID.owner), ctx(UID.mallory), ctx(UID.admin), nobody()]) {
    await assertFails(setDoc(doc(db, p), { totpSecret: 'AAAA' }, { merge: true }));
    await assertFails(deleteDoc(doc(db, p)));
  }
  await assertFails(setDoc(doc(ctx(UID.mallory), 'authFactors/' + UID.mallory), { passkeys: '[]' }), 'not even your own');
});

test('2FA rules: a 2FA account signed in with only its password cannot read private data or write anything', async () => {
  const db = pwOnly(UID.owner);
  await assertFails(getDoc(doc(db, 'users/owner/private/account')), 'private account data');
  await assertFails(setDoc(doc(db, 'users/owner'), { bio: 'hijacked' }, { merge: true }), 'profile write');
  await assertFails(setDoc(doc(db, 'users/owner/private/account'), { email: 'evil@example.test' }, { merge: true }), 'contact change');
  await assertFails(setDoc(doc(db, 'posts/p1'), { author: 'owner', caption: 'x', createdAt: 1 }), 'new post');
  await assertFails(deleteDoc(doc(db, 'uidIndex/' + UID.owner)), 'unlink the account');
  await assertSucceeds(getDoc(doc(db, 'users/owner')), 'the public profile stays readable like for any visitor');
});

test('2FA rules: the same account with a verified session (code, backup code or passkey) works as before', async () => {
  const db = verified(UID.owner);
  await assertSucceeds(getDoc(doc(db, 'users/owner/private/account')));
  await assertSucceeds(setDoc(doc(db, 'users/owner'), { bio: 'mine' }, { merge: true }));
  await assertSucceeds(setDoc(doc(db, 'users/owner/private/account'), { email: 'owner2@example.test' }, { merge: true }));
});

test('2FA rules: accounts without 2FA are unchanged: password session and passkey session both work', async () => {
  await assertSucceeds(getDoc(doc(ctx(UID.plain), 'users/plain')));
  await assertSucceeds(setDoc(doc(ctx(UID.plain), 'users/plain'), { bio: 'as today' }, { merge: true }));
  await assertSucceeds(setDoc(doc(passkeyNo2fa(UID.plain), 'users/plain'), { bio: 'via passkey' }, { merge: true }));
  await assertFails(setDoc(doc(ctx(UID.mallory), 'users/plain'), { bio: 'nope' }, { merge: true }), 'others still cannot');
});

test('2FA rules: a client cannot give itself a verified session by writing a field; only the token claims count', async () => {
  // pxmfa in a document means nothing; only the Worker-minted custom token carries it.
  await assertFails(setDoc(doc(pwOnly(UID.owner), 'users/owner'), { pxmfa: true }, { merge: true }));
  await assertFails(getDoc(doc(ctx(UID.owner, { pxtfa: true, pxmfa: false }), 'users/owner/private/account')), 'pxmfa:false is not verified');
});

test('2FA rules: admin tools keep working for @pixlynote (other collections), and a 2FA admin needs a verified session too', async () => {
  await assertSucceeds(setDoc(doc(ctx(UID.admin), 'verificationRequests/x'), { status: 'pending' }), 'admin catch-all unchanged');
  await assertFails(setDoc(doc(pwOnly(UID.admin), 'verificationRequests/y'), { status: 'pending' }), 'a 2FA admin with only a password is refused');
  await assertSucceeds(setDoc(doc(verified(UID.admin), 'verificationRequests/z'), { status: 'pending' }), 'verified admin ok');
});
