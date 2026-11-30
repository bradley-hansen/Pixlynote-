'use strict';
// 3-year inactivity disable (to-do #14). Rules emulator only, never production. firestore.rules is NOT changed by this
// branch: these tests show today's rules already allow the app's restore write and block everyone else.
// The disable itself is written by the worker with the service account (rules do not apply to it).
const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, updateDoc } = require('firebase/firestore');

let env;
const UID = { idle: 'uid-idle', other: 'uid-other', held: 'uid-held', admin: 'uid-admin' };
const real = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'password' } }).firestore();
const T = 1767000000000;
// The exact write restoreInactivityHoldAfterLogin makes.
const RESTORE = () => ({ deactivated: false, deactivatedAt: null, deactivationReason: null, scheduledDeletionAt: null, lastUpdated: Date.now() });

async function seed() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put('users/pixlynote', { username: 'pixlynote', uid: UID.admin, accountType: 'business' });
    await put('users/idle', { username: 'idle', uid: UID.idle, accountType: 'personal', tosAcceptedAt: 1764000000000,
      deactivated: true, deactivatedAt: T, deactivationReason: 'inactivity', scheduledDeletionAt: null });
    await put('users/idle/private/account', { lastLoginAt: T - 3 * 366 * 86400000 });
    await put('users/other', { username: 'other', uid: UID.other, accountType: 'personal', tosAcceptedAt: 1764000000000 });
    await put('users/held', { username: 'held', uid: UID.held, accountType: 'personal', deactivated: true, deactivatedAt: T, deactivationReason: 'terms', scheduledDeletionAt: T + 30 * 86400000 });
    for (const [n, u] of Object.entries({ pixlynote: UID.admin, idle: UID.idle, other: UID.other, held: UID.held })) await put('uidIndex/' + u, { username: n });
  });
}
const read = async (p) => { let d = null; await env.withSecurityRulesDisabled(async (ctx) => { d = (await getDoc(doc(ctx.firestore(), p))).data(); }); return d; };

before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-pixlynote-inactivity',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) }
  });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); await seed(); });

test('inactivity: the owner records lastLoginAt and lifts the inactivity hold at sign-in (today\'s rules)', async () => {
  await assertSucceeds(setDoc(doc(real(UID.idle), 'users/idle/private/account'), { lastLoginAt: Date.now() }, { merge: true }));
  await assertSucceeds(setDoc(doc(real(UID.idle), 'users/idle'), RESTORE(), { merge: true }));
  const d = await read('users/idle');
  if (d.deactivated !== false || d.deactivationReason !== null) throw new Error('not restored: ' + JSON.stringify(d));
});

test('inactivity: nobody else can lift the hold, disable another account, or read its lastLoginAt', async () => {
  await assertFails(setDoc(doc(real(UID.other), 'users/idle'), RESTORE(), { merge: true }));
  await assertFails(updateDoc(doc(real(UID.other), 'users/idle'), { deactivated: false }));
  await assertFails(setDoc(doc(real(UID.idle), 'users/other'), { deactivated: true, deactivatedAt: Date.now(), deactivationReason: 'inactivity' }, { merge: true }));
  await assertFails(getDoc(doc(real(UID.other), 'users/idle/private/account')));
  await assertFails(setDoc(doc(real(UID.other), 'users/idle/private/account'), { lastLoginAt: Date.now() }, { merge: true }));
  const d = await read('users/idle');
  if (d.deactivated !== true || d.deactivationReason !== 'inactivity') throw new Error('hold changed by someone else');
});

test('inactivity: the same restore write cannot lift a Terms hold (that still needs consent)', async () => {
  await assertFails(setDoc(doc(real(UID.held), 'users/held'), RESTORE(), { merge: true }));
});

test('inactivity: the admin account may write the disable fields (as the worker does with its service account)', async () => {
  await assertSucceeds(updateDoc(doc(real(UID.admin), 'users/other'), { deactivated: true, deactivatedAt: Date.now(), deactivationReason: 'inactivity', scheduledDeletionAt: null, lastUpdated: Date.now() }));
});
