'use strict';
// Profile label (to-do #17). Rules emulator only, never production.
// users/{u}.profileLabel ('' | 'parody' | 'commentary' | 'fan') is a plain public-profile field: not in privateFields,
// privilegeFields or contentFields, so the existing owner-update rule already allows it and every reader can see it.
// Nobody else may write it (not another account, not signed-out, not anonymous, not an editProfile delegate, whose
// allowed fields are listed in delegateProfileFields). No rules change: these tests prove the current rules.
const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc } = require('firebase/firestore');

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
      username: 'owner', uid: UID.owner, accountType: 'business', fullName: 'Owner', isBusinessPlus: true,
      businessVerificationStatus: 'approved', tosAcceptedAt: 1764000000000,
      delegateUids: [UID.del], delegateGrants: { [UID.del]: ['editProfile'] }
    });
    await put('users/mallory', { username: 'mallory', uid: UID.mallory, tosAcceptedAt: 1764000000000 });
    for (const [n, u] of Object.entries({ pixlynote: UID.admin, owner: UID.owner, mallory: UID.mallory, del: UID.del })) await put('uidIndex/' + u, { username: n });
  });
}

before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-pixlynote-profile-label',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) }
  });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); await seed(); });

async function stored() {
  let d = null;
  await env.withSecurityRulesDisabled(async (ctx) => { d = (await getDoc(doc(ctx.firestore(), 'users/owner'))).data(); });
  return d;
}

test('profile label: the owner can set Fan, Parody, Commentary and back to None with a merge write (as the app does)', async () => {
  for (const v of ['fan', 'parody', 'commentary', '']) {
    await assertSucceeds(setDoc(doc(real(UID.owner), 'users/owner'), { profileLabel: v }, { merge: true }));
    const d = await stored();
    if (d.profileLabel !== v) throw new Error('label not stored: ' + v);
    if (d.isBusinessPlus !== true || d.businessVerificationStatus !== 'approved' || d.fullName !== 'Owner') throw new Error('merge must keep the rest of the doc (checkmark fields included)');
  }
});

test('profile label: anyone can read it (public profile), including signed-out visitors', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'users/owner'), { profileLabel: 'fan' }, { merge: true }); });
  for (const db of [nobody(), anon(), real(UID.mallory)]) {
    const snap = await assertSucceeds(getDoc(doc(db, 'users/owner')));
    if (snap.data().profileLabel !== 'fan') throw new Error('label not readable');
  }
});

test('profile label: another account, signed-out, anonymous and an editProfile delegate cannot change it', async () => {
  await assertFails(setDoc(doc(real(UID.mallory), 'users/owner'), { profileLabel: 'parody' }, { merge: true }));
  await assertFails(setDoc(doc(nobody(), 'users/owner'), { profileLabel: 'parody' }, { merge: true }));
  await assertFails(setDoc(doc(anon(), 'users/owner'), { profileLabel: 'parody' }, { merge: true }));
  await assertFails(setDoc(doc(real(UID.del), 'users/owner'), { profileLabel: 'parody' }, { merge: true }));
  const d = await stored();
  if (d.profileLabel !== undefined) throw new Error('label must be unchanged');
});

test('profile label: the owner still cannot sneak a checkmark in with the label', async () => {
  await assertFails(setDoc(doc(real(UID.mallory), 'users/mallory'), { profileLabel: 'fan', isVerified: true }, { merge: true }));
  await assertSucceeds(setDoc(doc(real(UID.mallory), 'users/mallory'), { profileLabel: 'fan' }, { merge: true }));
});
