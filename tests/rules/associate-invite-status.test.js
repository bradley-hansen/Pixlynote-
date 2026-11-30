'use strict';
// Associate invite Accept / Decline (Bradley, Nov 30): the invitee's app writes, in ONE transaction on its own doc,
// the invite row (status + read + text) merged into the current notifications list, plus associatedBusiness on accept.
// Rules emulator only, never production.
const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, runTransaction } = require('firebase/firestore');

let env;
const UID = { admin: 'uid-admin', ann: 'uid-ann', biz: 'uid-biz', dee: 'uid-dee', eve: 'uid-eve' };
const real = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'password' } }).firestore();
const INVITE = { id: 93001, type: 'business_associate_invite', status: 'pending', fromUser: 'harbor', text: 'invited you to associate with their business.', timestamp: 1, read: false };
const LIKE = { id: 93002, type: 'like', fromUser: 'eve', text: 'liked your post.', timestamp: 2, read: false };

async function seed() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put('users/pixlynote', { username: 'pixlynote', uid: UID.admin, accountType: 'business', notifications: [INVITE, LIKE] });
    await put('users/ann', { username: 'ann', uid: UID.ann, accountType: 'personal', notifications: [INVITE, LIKE], delegateUids: [UID.dee] });
    await put('users/harbor', { username: 'harbor', uid: UID.biz, accountType: 'business', businessAssociates: [{ username: 'ann', status: 'pending' }] });
    await put('users/dee', { username: 'dee', uid: UID.dee });
    await put('users/eve', { username: 'eve', uid: UID.eve });
    for (const [n, u] of Object.entries({ pixlynote: UID.admin, ann: UID.ann, harbor: UID.biz, dee: UID.dee, eve: UID.eve })) await put('uidIndex/' + u, { username: n });
  });
}
before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({ projectId: 'demo-pixlynote-assoc-status', firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) } });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); await seed(); });

async function read(p) {
  let d; await env.withSecurityRulesDisabled(async (ctx) => { const s = await getDoc(doc(ctx.firestore(), p)); d = s.exists() ? s.data() : undefined; }); return d;
}
// The same transaction the app runs (persistBusinessAssociateInviteResponse).
function respond(db, me, patch, extra) {
  return runTransaction(db, async (tx) => {
    const ref = doc(db, 'users', me);
    const s = await tx.get(ref);
    const list = (s.data().notifications || []).map((n) => n.id === INVITE.id ? Object.assign({}, n, patch) : n);
    tx.set(ref, Object.assign({ notifications: list }, extra || {}), { merge: true });
  });
}
const ACCEPT = { status: 'accepted', read: true, text: 'You accepted the invitation to associate with @harbor.' };
const DECLINE = { status: 'declined', read: true, text: 'You declined the invitation to associate with @harbor.' };
const ASSOC = { associatedBusiness: { username: 'harbor', avatar: '', acceptedAt: 5 } };

test('the invitee (personal) can accept: invite row accepted + read and associatedBusiness in one write; the other row is unchanged', async () => {
  await assertSucceeds(respond(real(UID.ann), 'ann', ACCEPT, ASSOC));
  const d = await read('users/ann');
  const inv = d.notifications.find((n) => n.id === INVITE.id);
  if (inv.status !== 'accepted' || inv.read !== true) throw new Error('invite not accepted: ' + JSON.stringify(inv));
  if (JSON.stringify(d.notifications.find((n) => n.id === LIKE.id)) !== JSON.stringify(LIKE)) throw new Error('like changed');
  if (!d.associatedBusiness || d.associatedBusiness.username !== 'harbor') throw new Error('no association');
});
test('a business account (and @pixlynote) can accept and decline the same way', async () => {
  await assertSucceeds(respond(real(UID.admin), 'pixlynote', ACCEPT, ASSOC));
  await env.clearFirestore(); await seed();
  await assertSucceeds(respond(real(UID.admin), 'pixlynote', DECLINE));
});
test('the invitee can decline: invite row declined + read, no association written', async () => {
  await assertSucceeds(respond(real(UID.ann), 'ann', DECLINE));
  const d = await read('users/ann');
  if (d.notifications.find((n) => n.id === INVITE.id).status !== 'declined') throw new Error('not declined');
  if (d.associatedBusiness) throw new Error('association written on decline');
});
test('nobody else can mark someone\'s invite accepted or declined (another account, the business, a read-only delegate)', async () => {
  await assertFails(respond(real(UID.eve), 'ann', ACCEPT, ASSOC));
  await assertFails(respond(real(UID.eve), 'ann', DECLINE));
  await assertFails(respond(real(UID.biz), 'ann', ACCEPT, ASSOC));
  await assertFails(respond(real(UID.dee), 'ann', ACCEPT, ASSOC));
  const inv = (await read('users/ann')).notifications.find((n) => n.id === INVITE.id);
  if (inv.status !== 'pending' || inv.read !== false) throw new Error('invite changed by someone else: ' + JSON.stringify(inv));
});
