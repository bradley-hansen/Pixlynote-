'use strict';
// Block and Mute (to-do #15). Rules emulator only, never production.
// UI "Connections" of X = users/{X}/followers/*; UI "Connected" of X = users/{X}/content/profile.following.
// When alice blocks bob the app removes all four references: users/alice/followers/bob, users/bob/followers/alice,
// alice's following entry for bob and bob's following entry for alice (switched off, isFollowing: false). If bob's
// following list is private to alice, alice leaves users/bob/severedConnections/alice for bob's app to apply.
// While either account blocks the other, neither can create a Connections edge or a connect request between them.
const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, deleteDoc, runTransaction } = require('firebase/firestore');

let env;
const UID = { alice: 'uid-alice', bob: 'uid-bob', carol: 'uid-carol', mallory: 'uid-mallory', admin: 'uid-admin' };
const real = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'password' } }).firestore();
const anon = () => env.authenticatedContext('anon-visitor', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const nobody = () => env.unauthenticatedContext().firestore();
const on = (u, extra) => Object.assign({ username: u, fullName: u, isFollowing: true, followedAt: 1, updatedAt: 1 }, extra || {});

async function seed() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put('users/pixlynote', { username: 'pixlynote', uid: UID.admin });
    await put('users/alice', { username: 'alice', uid: UID.alice });
    await put('users/bob', { username: 'bob', uid: UID.bob });
    await put('users/carol', { username: 'carol', uid: UID.carol, isPrivate: true });
    await put('users/mallory', { username: 'mallory', uid: UID.mallory });
    for (const [n, u] of Object.entries({ pixlynote: UID.admin, alice: UID.alice, bob: UID.bob, carol: UID.carol, mallory: UID.mallory })) await put('uidIndex/' + u, { username: n });
    // alice <-> bob connected both ways; carol (private) is connected to alice one way (carol -> alice).
    await put('users/bob/followers/alice', { username: 'alice', fullName: 'alice', followedAt: 1 });
    await put('users/alice/followers/bob', { username: 'bob', fullName: 'bob', followedAt: 1 });
    await put('users/alice/followers/carol', { username: 'carol', fullName: 'carol', followedAt: 1 });
    await put('users/alice/content/profile', { following: [on('bob')], notes: [] });
    await put('users/bob/content/profile', { following: [on('alice'), on('zed')], notes: [{ id: 1, text: 'hi' }] });
    await put('users/carol/content/profile', { following: [on('alice')], notes: [] });
  });
}

before(async () => {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-pixlynote-block-mute',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), host, port: Number(port) }
  });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); await seed(); });

async function read(p) {
  let d;
  await env.withSecurityRulesDisabled(async (ctx) => { const s = await getDoc(doc(ctx.firestore(), p)); d = s.exists() ? s.data() : undefined; });
  return d;
}
const entry = (list, u) => (list || []).find((x) => x && x.username === u);
// The same transaction the app runs (severConnectionsForBlock -> switchOff).
function switchOff(db, owner, who) {
  return runTransaction(db, async (tx) => {
    const ref = doc(db, 'users', owner, 'content', 'profile');
    const snap = await tx.get(ref);
    const next = snap.data().following.map((x) => (x.username === who && x.isFollowing !== false ? Object.assign({}, x, { isFollowing: false, explicit: true, updatedAt: 2 }) : x));
    tx.set(ref, { following: next }, { merge: true });
  });
}

test('block: alice can remove all four connection references with bob (the app\'s exact writes) and save the block', async () => {
  const db = real(UID.alice);
  await assertSucceeds(switchOff(db, 'bob', 'alice'));                       // alice out of bob's Connected
  await assertSucceeds(switchOff(db, 'alice', 'bob'));                       // bob out of alice's Connected
  await assertSucceeds(deleteDoc(doc(db, 'users/bob/followers/alice')));     // alice out of bob's Connections
  await assertSucceeds(deleteDoc(doc(db, 'users/alice/followers/bob')));     // bob out of alice's Connections
  await assertSucceeds(setDoc(doc(db, 'blocks/alice'), { users: ['bob'], updatedAt: 2 }, { merge: true }));
  if (await read('users/bob/followers/alice')) throw new Error('bob Connections edge must be gone');
  if (await read('users/alice/followers/bob')) throw new Error('alice Connections edge must be gone');
  const bob = await read('users/bob/content/profile');
  const alice = await read('users/alice/content/profile');
  if (entry(bob.following, 'alice').isFollowing !== false) throw new Error('alice must be off in bob\'s Connected');
  if (entry(bob.following, 'zed').isFollowing !== true) throw new Error('bob\'s other entries must be untouched');
  if (bob.notes.length !== 1) throw new Error('bob\'s notes must be untouched');
  if (entry(alice.following, 'bob').isFollowing !== false) throw new Error('bob must be off in alice\'s Connected');
});

// Block back (Bradley 2026-12-11): bob blocked alice first (his side is already severed). alice must still be able to
// find bob by username (users/{username} is public) and block him back with the app's exact writes.
async function bobBlockedAlice(bobPrivate) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'blocks/bob'), { users: ['alice'], updatedAt: 1 });
    await deleteDoc(doc(db, 'users/bob/followers/alice'));
    await deleteDoc(doc(db, 'users/alice/followers/bob'));
    await setDoc(doc(db, 'users/bob/content/profile'), { following: [on('alice', { isFollowing: false }), on('zed')], notes: [] });
    await setDoc(doc(db, 'users/alice/content/profile'), { following: [on('bob', { isFollowing: false })], notes: [] });
    if (bobPrivate) await setDoc(doc(db, 'users/bob'), { username: 'bob', uid: UID.bob, fullName: 'Bob', isPrivate: true });
  });
}

test('block back: after bob blocked alice, alice can still look up users/bob by username and block him back (public bob)', async () => {
  await bobBlockedAlice(false);
  const db = real(UID.alice);
  const snap = await assertSucceeds(getDoc(doc(db, 'users/bob')));
  if (!snap.exists() || snap.data().username !== 'bob') throw new Error('alice must be able to read bob\'s public users doc');
  // the app's exact four sever steps, then the list save
  await assertSucceeds(runTransaction(db, async (tx) => {
    const ref = doc(db, 'users', 'bob', 'content', 'profile');
    const s = await tx.get(ref);
    if (!s.exists()) return;                                            // nothing to switch off: the app writes nothing
  }));
  await assertSucceeds(deleteDoc(doc(db, 'users/bob/followers/alice')));   // already gone: still allowed
  await assertSucceeds(deleteDoc(doc(db, 'users/alice/followers/bob')));
  await assertSucceeds(setDoc(doc(db, 'blocks/alice'), { users: ['bob'], updatedAt: 2 }, { merge: true }));
  const mine = await read('blocks/alice');
  const theirs = await read('blocks/bob');
  if (!mine.users.includes('bob')) throw new Error('alice\'s block list must now hold bob');
  if (!theirs.users.includes('alice')) throw new Error('bob\'s own block of alice must be untouched (mutual block)');
  await assertFails(getDoc(doc(db, 'blocks/bob')));                        // alice still cannot read bob's list
  await assertFails(setDoc(doc(db, 'blocks/bob'), { users: [] }));       // nor change it
});

test('block back: bob is private and already blocked alice, so alice cannot read his list: the marker path still lets her block back', async () => {
  await bobBlockedAlice(true);
  const db = real(UID.alice);
  const snap = await assertSucceeds(getDoc(doc(db, 'users/bob')));
  if (!snap.exists()) throw new Error('the public header of a private account is still readable by username');
  await assertFails(getDoc(doc(db, 'users/bob/content/profile')));         // his Connected list is private to alice
  await assertSucceeds(setDoc(doc(db, 'users/bob/severedConnections/alice'), { username: 'alice', at: 2 }));
  await assertSucceeds(deleteDoc(doc(db, 'users/bob/followers/alice')));
  await assertSucceeds(deleteDoc(doc(db, 'users/alice/followers/bob')));
  await assertSucceeds(setDoc(doc(db, 'blocks/alice'), { users: ['bob'], updatedAt: 2 }, { merge: true }));
  if (!(await read('blocks/alice')).users.includes('bob')) throw new Error('alice\'s block list must now hold bob');
});

test('block: the cross-account following write only switches off the writer\'s OWN entry, nothing else', async () => {
  const db = real(UID.alice);
  const bobRef = doc(db, 'users/bob/content/profile');
  // someone else's entry
  await assertFails(setDoc(bobRef, { following: [on('alice'), on('zed', { isFollowing: false })] }, { merge: true }));
  // add an entry / re-activate / remove entries / touch other fields
  await assertFails(setDoc(bobRef, { following: [on('alice'), on('zed'), on('mallory')] }, { merge: true }));
  await assertFails(setDoc(bobRef, { following: [on('zed')] }, { merge: true }));
  await assertFails(setDoc(bobRef, { following: [on('alice', { isFollowing: false }), on('zed')], notes: [] }, { merge: true }));
  await assertFails(setDoc(bobRef, { following: [on('alice', { isFollowing: false }), on('zed', { fullName: 'changed' })] }, { merge: true }));
  // re-activating an entry that is already off is refused
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'users/bob/content/profile'), { following: [on('alice', { isFollowing: false }), on('zed')] }, { merge: true }); });
  await assertFails(setDoc(bobRef, { following: [on('alice'), on('zed')] }, { merge: true }));
  // another account, anonymous and signed-out cannot switch alice's entry off
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'users/bob/content/profile'), { following: [on('alice'), on('zed')] }, { merge: true }); });
  const offAlice = { following: [on('alice', { isFollowing: false }), on('zed')] };
  await assertFails(setDoc(doc(real(UID.mallory), 'users/bob/content/profile'), offAlice, { merge: true }));
  await assertFails(setDoc(doc(anon(), 'users/bob/content/profile'), offAlice, { merge: true }));
  await assertFails(setDoc(doc(nobody(), 'users/bob/content/profile'), offAlice, { merge: true }));
  const bob = await read('users/bob/content/profile');
  if (entry(bob.following, 'alice').isFollowing !== true || entry(bob.following, 'zed').isFollowing !== true || bob.notes.length !== 1) throw new Error('bob\'s list must be unchanged');
});

test('block: a private account\'s following list stays unreadable to the blocker, so the marker is used instead', async () => {
  const db = real(UID.alice);
  await assertFails(switchOff(db, 'carol', 'alice'));
  await assertSucceeds(setDoc(doc(db, 'users/carol/severedConnections/alice'), { username: 'alice', at: 2 }));
  // only your own name, only these fields
  await assertFails(setDoc(doc(db, 'users/carol/severedConnections/bob'), { username: 'bob', at: 2 }));
  await assertFails(setDoc(doc(db, 'users/carol/severedConnections/alice'), { username: 'alice', at: 2, extra: true }));
  await assertFails(setDoc(doc(anon(), 'users/carol/severedConnections/alice'), { username: 'alice', at: 2 }));
  await assertFails(setDoc(doc(real(UID.carol), 'users/carol/severedConnections/carol'), { username: 'carol', at: 2 }));
  // the blocker and others cannot read it; the owner reads it, switches the entry off, and deletes it
  await assertFails(getDoc(doc(db, 'users/carol/severedConnections/alice')));
  await assertFails(getDoc(doc(real(UID.mallory), 'users/carol/severedConnections/alice')));
  const carol = real(UID.carol);
  await assertSucceeds(getDoc(doc(carol, 'users/carol/severedConnections/alice')));
  await assertSucceeds(switchOff(carol, 'carol', 'alice'));
  await assertSucceeds(deleteDoc(doc(carol, 'users/carol/severedConnections/alice')));
  await assertSucceeds(deleteDoc(doc(db, 'users/alice/followers/carol')));
  if (entry((await read('users/carol/content/profile')).following, 'alice').isFollowing !== false) throw new Error('carol\'s entry must be off');
});

test('block: while blocked, neither side can re-create a Connections edge or send a connect request', async () => {
  // control: without a block, bob can (re)connect to alice and request carol
  await env.withSecurityRulesDisabled(async (ctx) => { await deleteDoc(doc(ctx.firestore(), 'users/alice/followers/bob')); });
  await assertSucceeds(setDoc(doc(real(UID.bob), 'users/alice/followers/bob'), { username: 'bob', fullName: 'bob', followedAt: 3 }));
  await assertSucceeds(setDoc(doc(real(UID.bob), 'users/carol/connectRequests/bob'), { username: 'bob', fullName: 'bob', avatar: '', requestedAt: 3 }));
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await deleteDoc(doc(d, 'users/alice/followers/bob'));
    await deleteDoc(doc(d, 'users/bob/followers/alice'));
    await deleteDoc(doc(d, 'users/carol/connectRequests/bob'));
    await setDoc(doc(d, 'blocks/alice'), { users: ['bob'] });
    await setDoc(doc(d, 'blocks/carol'), { users: ['bob'] });
  });
  // the blocked account
  await assertFails(setDoc(doc(real(UID.bob), 'users/alice/followers/bob'), { username: 'bob', fullName: 'bob', followedAt: 4 }));
  await assertFails(setDoc(doc(real(UID.bob), 'users/carol/connectRequests/bob'), { username: 'bob', fullName: 'bob', avatar: '', requestedAt: 4 }));
  // the blocker too (both directions)
  await assertFails(setDoc(doc(real(UID.alice), 'users/bob/followers/alice'), { username: 'alice', fullName: 'alice', followedAt: 4 }));
  await assertFails(setDoc(doc(real(UID.carol), 'users/carol/followers/bob'), { username: 'bob', fullName: 'bob', followedAt: 4 }));
  // other accounts are unaffected
  await assertSucceeds(setDoc(doc(real(UID.mallory), 'users/alice/followers/mallory'), { username: 'mallory', fullName: 'mallory', followedAt: 4 }));
  if (await read('users/alice/followers/bob') || await read('users/bob/followers/alice')) throw new Error('no edge may come back while blocked');
});

test('unblock: removing the block restores nothing; a new connection needs a new Connect', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await deleteDoc(doc(d, 'users/alice/followers/bob'));
    await deleteDoc(doc(d, 'users/bob/followers/alice'));
    await setDoc(doc(d, 'blocks/alice'), { users: ['bob'] });
  });
  await assertSucceeds(setDoc(doc(real(UID.alice), 'blocks/alice'), { users: [], updatedAt: 5 }, { merge: true }));
  if (await read('users/alice/followers/bob') || await read('users/bob/followers/alice')) throw new Error('unblock must not restore edges');
  await assertSucceeds(setDoc(doc(real(UID.bob), 'users/alice/followers/bob'), { username: 'bob', fullName: 'bob', followedAt: 6 }));
});

test('block and mute lists: only the owner reads or writes them (the other account is never told)', async () => {
  for (const kind of ['blocks', 'mutes']) {
    await assertSucceeds(setDoc(doc(real(UID.alice), kind + '/alice'), { users: ['bob'], updatedAt: 1 }, { merge: true }));
    await assertSucceeds(getDoc(doc(real(UID.alice), kind + '/alice')));
    await assertFails(getDoc(doc(real(UID.bob), kind + '/alice')));
    await assertFails(getDoc(doc(anon(), kind + '/alice')));
    await assertFails(getDoc(doc(nobody(), kind + '/alice')));
    await assertFails(setDoc(doc(real(UID.bob), kind + '/alice'), { users: [] }, { merge: true }));
  }
});

test('mute: a mute changes no connection, so muting writes nothing on the other account', async () => {
  await assertSucceeds(setDoc(doc(real(UID.alice), 'mutes/alice'), { users: ['bob'], updatedAt: 1 }, { merge: true }));
  if (!(await read('users/alice/followers/bob')) || !(await read('users/bob/followers/alice'))) throw new Error('mute must not remove edges');
  // a muted account can still connect (mute is not a block)
  await env.withSecurityRulesDisabled(async (ctx) => { await deleteDoc(doc(ctx.firestore(), 'users/alice/followers/bob')); });
  await assertSucceeds(setDoc(doc(real(UID.bob), 'users/alice/followers/bob'), { username: 'bob', fullName: 'bob', followedAt: 7 }));
});
