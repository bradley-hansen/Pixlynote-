'use strict';
// Google Play Billing (Android 1.0.8). Rules emulator only, never production. No rules change.
// Proves the client can't do what only the Worker may: set Plus / Business Plus on itself (with or without
// Play-looking fields), or read/write the server-only playPurchases / playEntitlements collections.
const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, updateDoc } = require('firebase/firestore');

let env;
const UID = { jane: 'uid-jane-play', mallory: 'uid-mallory-play' };
const real = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'password' } }).firestore();
const nobody = () => env.unauthenticatedContext().firestore();
const H = 'a'.repeat(64);

before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-pixlynote-play-billing',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) }
  });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users/jane'), { username: 'jane', uid: UID.jane, tosAcceptedAt: 1764000000000, bio: '' });
    await setDoc(doc(db, 'uidIndex/' + UID.jane), { username: 'jane' });
    await setDoc(doc(db, 'playPurchases/' + H), { username: 'jane', uid: UID.jane, purchaseToken: 'secret-token', productId: 'pixlynote_plus' });
    await setDoc(doc(db, 'playEntitlements/jane'), { username: 'jane', plusTokenHash: H });
    await setDoc(doc(db, 'playPromoOrders/0123456789abcdef01234567'), { username: 'jane', buyerUid: UID.jane, productId: 'promote_25', amount: 25 });
    await setDoc(doc(db, 'playPromoPurchases/' + H), { username: 'jane', uid: UID.jane, fulfilled: true, outcome: 'started' });
  });
});

test('play rules: the owner can still edit a normal profile field (control)', async () => {
  await assertSucceeds(updateDoc(doc(real(UID.jane), 'users/jane'), { bio: 'hi' }));
});

test('play rules: the owner cannot give themselves Plus, Business Plus or a Play expiry', async () => {
  const db = real(UID.jane);
  for (const f of [{ isPlus: true }, { isVerified: true, isPlus: true }, { isBusinessPlus: true }, { subscriptionStatus: 'active' }, { plusExpiresAt: 4102444800000 }, { isPlus: true, subscriptionStatus: 'active', plusExpiresAt: 4102444800000 }]) {
    await assertFails(updateDoc(doc(db, 'users/jane'), f));
  }
});

test('play rules: playPurchases and playEntitlements are server-only (no client read or write, owner included)', async () => {
  for (const db of [real(UID.jane), real(UID.mallory), nobody()]) {
    await assertFails(getDoc(doc(db, 'playPurchases/' + H)));
    await assertFails(setDoc(doc(db, 'playPurchases/' + 'b'.repeat(64)), { username: 'jane' }));
    await assertFails(getDoc(doc(db, 'playEntitlements/jane')));
    await assertFails(setDoc(doc(db, 'playEntitlements/jane'), { plusTokenHash: 'b'.repeat(64) }));
  }
});

test('play rules: Promote orders and Promote purchases (Android 1.0.10) are server-only too', async () => {
  for (const db of [real(UID.jane), real(UID.mallory), nobody()]) {
    await assertFails(getDoc(doc(db, 'playPromoOrders/0123456789abcdef01234567')));
    await assertFails(setDoc(doc(db, 'playPromoOrders/' + 'f'.repeat(24)), { username: 'jane', buyerUid: UID.jane, productId: 'promote_500', amount: 5 }));
    await assertFails(updateDoc(doc(db, 'playPromoOrders/0123456789abcdef01234567'), { amount: 500 }));
    await assertFails(getDoc(doc(db, 'playPromoPurchases/' + H)));
    await assertFails(setDoc(doc(db, 'playPromoPurchases/' + 'b'.repeat(64)), { username: 'jane', fulfilled: true }));
  }
});
