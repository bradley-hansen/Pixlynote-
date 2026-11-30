'use strict';

/**
 * Block and Mute (to-do #15, Bradley 2026-11-28).
 * Block: when A blocks B the connection is severed both ways and all four references are really removed:
 *   B from A's Connections (users/A/followers/B), B from A's Connected (A's following entry -> isFollowing false),
 *   A from B's Connections (users/B/followers/A), A from B's Connected (B's following entry -> isFollowing false,
 *   or a users/B/severedConnections/A marker B's app applies when B's list is private to A).
 *   B is hidden from A's lists and profile view. Unblock never restores the connection.
 *   Success is shown only after every write succeeded; any failed write = an honest error, no "Blocked" toast,
 *   and the block list is not left claiming a block.
 * Mute: hides posts, replies and notes (quotes) from that account in the home feed, search and notifications.
 *   It does not disconnect and writes nothing to the other account (no notification).
 * Firestore is the in-page mock only (installed and removed in try/finally). Nothing here touches production.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const T = 'blk_bob';
const M = 'mute_mia';
const COVERS = ['el:#btn-menu-block', 'el:#btn-menu-mute', 'el:#menu-user-profile-more', 'el:#btn-user-profile-more'];

const on = (u, extra) => Object.assign({ username: u, fullName: u, avatar: '', isFollowing: true, explicit: true, followedAt: 1, updatedAt: 1 }, extra || {});

async function snapshotPage(page) {
  await page.evaluate(() => {
    const me = normalizeUsername(state.currentUser.username);
    const keys = ['pixly_following_' + me, 'pixly_followers_' + me, 'pixly_blocks_' + me, 'pixly_mutes_' + me, 'pixly_followers_blk_bob', 'pixly_following_blk_bob', 'pixly_severed_' + me];
    const ls = {};
    keys.forEach((k) => { ls[k] = localStorage.getItem(k); });
    window.__t85 = {
      ls,
      following: JSON.parse(JSON.stringify(state.following || [])),
      followers: state.followers ? JSON.parse(JSON.stringify(state.followers)) : undefined,
      posts: state.posts, explorePosts: state.explorePosts, notes: state.notes, exploreNotes: state.exploreNotes,
      notifications: state.notifications, dir: window._exploreUserDir, cloudPosts: window._exploreCloudPosts,
      blocks: (window._privacyLists.blocks || []).slice(), mutes: (window._privacyLists.mutes || []).slice(),
      toast: window.showToast, followersCount: state.currentUser.followersCount, followingCount: state.currentUser.followingCount
    };
  });
}

async function restorePage(page) {
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
  await page.evaluate(() => {
    const s = window.__t85;
    if (!s) return;
    Object.keys(s.ls).forEach((k) => { if (s.ls[k] === null) localStorage.removeItem(k); else localStorage.setItem(k, s.ls[k]); });
    state.following = s.following;
    if (s.followers !== undefined) state.followers = s.followers;
    state.posts = s.posts; state.explorePosts = s.explorePosts; state.notes = s.notes; state.exploreNotes = s.exploreNotes;
    state.notifications = s.notifications;
    window._exploreUserDir = s.dir; window._exploreCloudPosts = s.cloudPosts;
    window._privacyLists.blocks = s.blocks; window._privacyLists.mutes = s.mutes;
    window.showToast = s.toast; try { showToast = s.toast; } catch (e) {}
    state.currentUser.followersCount = s.followersCount; state.currentUser.followingCount = s.followingCount;
    window._localFollowOverrides = {}; window._explicitUnfollowTargets = {}; window._pendingEdgeWrites = {};
    window._followSyncCache = null;
    try { hideProfileMenus(); } catch (e) {}
    ['modal-followers', 'modal-following', 'modal-viewed-connections'].forEach((id) => { const el = document.getElementById(id); if (el) el.classList.add('hidden'); });
    window.__t85 = null;
    try { if (typeof detachViewedConnections === 'function') detachViewedConnections(); } catch (e) {}
    try { if (typeof renderFeed === 'function') renderFeed(); } catch (e) {}
  });
}

async function captureToasts(page) {
  await page.evaluate(() => {
    window.__t85toasts = [];
    const orig = window.__t85 ? window.__t85.toast : window.showToast;
    window.showToast = function (m) { window.__t85toasts.push(String(m || '')); try { return orig && orig.apply(this, arguments); } catch (e) {} };
    try { showToast = window.showToast; } catch (e) {}
  });
  return () => page.evaluate(() => (window.__t85toasts || []).slice());
}

async function waitToast(page, re, ms) {
  const end = Date.now() + (ms || 4000);
  while (Date.now() < end) {
    const list = await page.evaluate(() => (window.__t85toasts || []).slice());
    if (list.some((m) => re.test(m))) return list;
    await page.waitForTimeout(60);
  }
  return page.evaluate(() => (window.__t85toasts || []).slice());
}

// A <-> T connected both ways, plus an unrelated connection and an unrelated fan on each side.
async function seedConnectedPair(page, opts) {
  const me = await page.evaluate(({ T, PNG }) => {
    const me = normalizeUsername(state.currentUser.username);
    const now = Date.now();
    state.following = [
      { username: 'connected_user', fullName: 'Connected User', avatar: PNG, isFollowing: true, explicit: true, followedAt: now, updatedAt: now },
      { username: T, fullName: 'Bob Blocked', avatar: PNG, isFollowing: true, explicit: true, followedAt: now, updatedAt: now }
    ];
    localStorage.setItem('pixly_following_' + me, JSON.stringify(state.following));
    localStorage.setItem('pixly_followers_' + me, JSON.stringify([{ username: T, fullName: 'Bob Blocked', avatar: PNG }, { username: 'other_fan', fullName: 'Other Fan', avatar: PNG }]));
    const dir = new Map();
    const rec = (u, name) => ({ username: u, fullName: name, avatar: PNG, accountType: 'personal', deactivated: false, isPrivate: false, following: [], likedPostIds: [], likedNoteIds: [], deletedNoteIds: new Set(), followersCount: 1, followingCount: 1, bio: '', lastUpdated: 0 });
    dir.set(T, rec(T, 'Bob Blocked'));
    dir.set('connected_user', rec('connected_user', 'Connected User'));
    dir.set('other_fan', rec('other_fan', 'Other Fan'));
    window._exploreUserDir = { at: now, users: dir, notes: [], likesByPost: new Map(), likesByNote: new Map() };
    window._privacyLists.blocks = (window._privacyLists.blocks || []).filter((u) => u !== T);
    return me;
  }, { T, PNG });
  const seed = {};
  seed['users/' + me] = { username: me, uid: 'uid-' + me };
  seed['users/' + me + '/content/profile'] = { following: [on('connected_user'), on(T)] };
  seed['users/' + me + '/followers/' + T] = { username: T, fullName: 'Bob Blocked', followedAt: 1 };
  seed['users/' + me + '/followers/other_fan'] = { username: 'other_fan', fullName: 'Other Fan', followedAt: 1 };
  seed['users/' + T] = { username: T, uid: 'uid-' + T, isPrivate: !!(opts && opts.privateTarget) };
  // The profile listener reads users/{T}; the test mock has no content merge, so the open profile's copy of T's
  // Connected list is given here (the same copy the app holds in memory before the block).
  if (opts && opts.publicFollowing) seed['users/' + T].following = [on(me), on('zed')];
  seed['users/' + T + '/content/profile'] = { following: [on(me), on('zed')] };
  seed['users/' + T + '/followers/' + me] = { username: me, fullName: me, followedAt: 1 };
  seed['users/' + T + '/followers/zed'] = { username: 'zed', fullName: 'zed', followedAt: 1 };
  await page.evaluate(installPixlyMockFirestore, seed);
  return me;
}

// Make one kind of write fail like the database refusing it.
async function failWrite(page, spec) {
  await page.evaluate((spec) => {
    const fb = window.firebase;
    const re = new RegExp(spec.path);
    const deny = () => { const e = new Error('Missing or insufficient permissions.'); e.code = 'permission-denied'; return e; };
    if (spec.op === 'txset') {
      const orig = fb.runTransaction;
      fb.runTransaction = (db, fn) => orig(db, (tx) => fn(Object.assign({}, tx, {
        get: (r) => { if (spec.read && re.test(r.path)) return Promise.reject(deny()); return tx.get(r); },
        set: (r, d, o) => { if (re.test(r.path)) throw deny(); return tx.set(r, d, o); }
      })));
    } else {
      const orig = fb[spec.op];
      fb[spec.op] = function (r) { if (r && re.test(r.path)) return Promise.reject(deny()); return orig.apply(this, arguments); };
    }
  }, spec);
}

async function openProfileMenuItem(page, user, itemId) {
  await page.evaluate((u) => { viewUserProfile(u); }, user);
  await page.waitForTimeout(150);
  await page.evaluate(() => { const m = document.getElementById('menu-user-profile-more'); if (m) m.classList.add('hidden'); });
  await page.click('#btn-user-profile-more');
  await page.waitForTimeout(80);
  const label = await page.evaluate((id) => (document.getElementById(id) || {}).textContent || '', itemId);
  await page.click('#' + itemId);
  return label.trim();
}

function storeState(page, me) {
  return page.evaluate(({ me, T }) => {
    const d = window.__pfs.docs;
    const ent = (p, u) => ((d[p] || {}).following || []).find((x) => x && x.username === u) || null;
    return {
      myConnectionsEdge: !!d['users/' + me + '/followers/' + T],
      theirConnectionsEdge: !!d['users/' + T + '/followers/' + me],
      myEntry: ent('users/' + me + '/content/profile', T),
      theirEntry: ent('users/' + T + '/content/profile', me),
      otherFanEdge: !!d['users/' + me + '/followers/other_fan'],
      zedEdge: !!d['users/' + T + '/followers/zed'],
      zedEntry: ent('users/' + T + '/content/profile', 'zed'),
      connectedUserEntry: ent('users/' + me + '/content/profile', 'connected_user'),
      blocks: ((d['blocks/' + me] || {}).users || []),
      mutes: ((d['mutes/' + me] || {}).users || []),
      marker: d['users/' + T + '/severedConnections/' + me] || null,
      writes: window.__pfs.writes.map((w) => w.kind + ':' + w.path)
    };
  }, { me, T });
}

function localState(page) {
  return page.evaluate((T) => {
    const me = normalizeUsername(state.currentUser.username);
    const rawFollowers = JSON.parse(localStorage.getItem('pixly_followers_' + me) || '[]');
    const entry = (state.following || []).find((f) => f && normalizeUsername(f.username) === T) || null;
    return {
      blocked: isBlocked(T),
      entryOn: !!(entry && entry.isFollowing !== false),
      connected: getActiveConnectedEntries(state.following, me).some((f) => normalizeUsername(f.username) === T),
      connectedUser: getActiveConnectedEntries(state.following, me).some((f) => normalizeUsername(f.username) === 'connected_user'),
      followersRaw: rawFollowers.map((f) => f.username),
      followersShown: getAccountFollowersList().map((f) => f.username),
      menuLabel: (document.getElementById('btn-menu-block') || {}).textContent || ''
    };
  }, T);
}

// What the blocked account's open profile shows on this device: header counts and both tabs of the modal.
async function viewedProfileLists(page, user) {
  const out = {};
  for (const kind of ['connected', 'connections']) {
    await page.click(kind === 'connected' ? '#user-stat-following-btn' : '#user-stat-followers-btn');
    await page.waitForTimeout(120);
    out[kind] = await page.evaluate(() => {
      const m = document.getElementById('modal-viewed-connections');
      const rows = Array.from(m.querySelectorAll('#viewed-connections-list .viewed-conn-row')).map((r) => r.dataset.username);
      const youLabel = Array.from(m.querySelectorAll('#viewed-connections-list span')).some((x) => x.textContent.trim() === 'You');
      return {
        open: !m.classList.contains('hidden'),
        rows, youLabel,
        connectedTab: (m.querySelector('#viewed-tab-connected-count') || {}).textContent,
        connectionsTab: (m.querySelector('#viewed-tab-connections-count') || {}).textContent
      };
    });
    await page.click('#btn-close-viewed-connections');
    await page.waitForTimeout(60);
  }
  out.header = await page.evaluate(() => ({
    connections: (document.getElementById('user-profile-followers-count') || {}).textContent,
    connected: (document.getElementById('user-profile-following-count') || {}).textContent,
    connectShown: !!(document.getElementById('user-profile-connect-split') && document.getElementById('user-profile-connect-split').offsetParent),
    messageShown: !!(document.getElementById('btn-user-profile-message') && document.getElementById('btn-user-profile-message').offsetParent)
  }));
  return out;
}

module.exports = {
  name: 'Block and Mute',
  tests: [
    {
      name: 'Block: the blocked account\'s open profile stops listing me at once (Connected and Connections modal, header counts), cloud write or marker; Unblock does not bring it back',
      accounts: ['personal', 'business', 'empty', 'pixlynote'],
      covers: ['el:#user-stat-following-btn', 'el:#user-stat-followers-btn', 'el:#btn-close-viewed-connections', 'el:#user-profile-connect-split', 'el:#btn-user-profile-message'],
      async run({ page, a }) {
        const cases = [
          { name: 'cloud write', specs: [] },
          { name: 'refused write -> marker', specs: [{ op: 'txset', path: '^users/blk_bob/content/profile$' }] }
        ];
        for (const c of cases) {
          await snapshotPage(page);
          try {
            const me = await seedConnectedPair(page, { publicFollowing: true });
            await page.evaluate((u) => { viewUserProfile(u); }, T);
            await page.waitForTimeout(250);
            const before = await viewedProfileLists(page, T);
            a.ok(before.connected.rows.includes(me) && before.connected.rows.includes('zed') && before.connected.youLabel, c.name + ': before: Connected lists me (You) and zed: ' + JSON.stringify(before.connected));
            a.equal(before.header.connected, '2', c.name + ': before: Connected count 2');
            a.ok(before.connections.rows.includes(me), c.name + ': before: Connections lists me');
            a.ok(before.header.connectShown && before.header.messageShown, c.name + ': before: Connect and Message shown');
            for (const s of c.specs) await failWrite(page, s);
            await captureToasts(page);
            await page.evaluate(() => { const m = document.getElementById('menu-user-profile-more'); if (m) m.classList.add('hidden'); });
            await page.click('#btn-user-profile-more');
            await page.waitForTimeout(80);
            await page.click('#btn-menu-block');
            const msgs = await waitToast(page, /Blocked @blk_bob|Could not block/);
            a.ok(msgs.some((m) => /^Blocked @blk_bob/.test(m)), c.name + ': says Blocked: ' + JSON.stringify(msgs));
            const st = await storeState(page, me);
            if (c.name === 'cloud write') {
              a.ok(st.theirEntry && st.theirEntry.isFollowing === false && !st.marker, 'Firestore: their entry for me isFollowing false: ' + JSON.stringify(st.theirEntry));
            } else {
              a.ok(st.theirEntry && st.theirEntry.isFollowing === true && st.marker && st.marker.username === me, 'Firestore: entry write refused, marker written: ' + JSON.stringify({ e: st.theirEntry, m: st.marker }));
            }
            a.ok(!st.theirConnectionsEdge && !st.myConnectionsEdge && st.zedEdge && st.zedEntry && st.zedEntry.isFollowing === true, c.name + ': edges gone, zed untouched');
            const after = await viewedProfileLists(page, T);
            a.ok(after.connected.open, c.name + ': Connected modal opens');
            a.ok(!after.connected.rows.includes(me) && !after.connected.youLabel, c.name + ': after: Connected no longer lists me (no You): ' + JSON.stringify(after.connected));
            a.ok(after.connected.rows.includes('zed'), c.name + ': after: zed stays in Connected');
            a.equal(after.connected.connectedTab, '1', c.name + ': after: Connected tab count dropped to 1');
            a.equal(after.header.connected, '1', c.name + ': after: profile Connected count dropped to 1');
            a.ok(!after.connections.rows.includes(me) && after.connections.rows.includes('zed'), c.name + ': after: Connections without me, zed stays: ' + JSON.stringify(after.connections));
            a.equal(after.header.connections, '1', c.name + ': after: profile Connections count 1');
            a.ok(!after.header.connectShown && !after.header.messageShown, c.name + ': blocked profile shows no Connect or Message');
            // Connect while blocked never re-creates an edge (fail safe).
            const n0 = await page.evaluate(() => window.__pfs.writes.length);
            await page.evaluate((T) => window.toggleFollowCreator(T, null), T);
            await page.waitForTimeout(150);
            const st2 = await storeState(page, me);
            a.ok(!st2.theirConnectionsEdge && !st2.myConnectionsEdge && st2.writes.length === n0, c.name + ': Connect while blocked writes nothing');
            a.ok((await waitToast(page, /Unblock them to connect/)).some((m) => /Unblock them to connect/.test(m)), c.name + ': says to unblock first');
            // Unblock: the profile still does not list me.
            await page.evaluate(() => { const m = document.getElementById('menu-user-profile-more'); if (m) m.classList.add('hidden'); });
            await page.click('#btn-user-profile-more');
            await page.waitForTimeout(80);
            await page.click('#btn-menu-block');
            a.ok((await waitToast(page, /^Unblocked @blk_bob/)).some((m) => /^Unblocked @blk_bob/.test(m)), c.name + ': Unblocked');
            await page.evaluate((u) => { viewUserProfile(u); }, T);
            await page.waitForTimeout(250);
            const unb = await viewedProfileLists(page, T);
            a.ok(!unb.connected.rows.includes(me) && unb.connected.rows.includes('zed') && unb.header.connected === '1', c.name + ': after Unblock: still not in their Connected: ' + JSON.stringify(unb));
            a.ok(!unb.connections.rows.includes(me), c.name + ': after Unblock: still not in their Connections');
            a.ok(unb.header.connectShown && unb.header.messageShown, c.name + ': after Unblock: Connect and Message are back (a new Connect is needed)');
          } finally {
            await restorePage(page);
          }
        }
      }
    },
    {
      name: 'Block: removes all four connection references in Firestore and on this device, then says Blocked (all account types)',
      accounts: ['personal', 'business', 'empty', 'pixlynote'],
      covers: COVERS,
      async run({ page, a }) {
        await snapshotPage(page);
        try {
          const me = await seedConnectedPair(page);
          const toasts = await captureToasts(page);
          const label = await openProfileMenuItem(page, T, 'btn-menu-block');
          a.equal(label, 'Block', 'menu offers Block');
          const msgs = await waitToast(page, /Blocked @blk_bob|Could not block/);
          a.ok(msgs.some((m) => /^Blocked @blk_bob\. You are no longer connected/.test(m)), 'success toast after the writes: ' + JSON.stringify(msgs));
          a.ok(!msgs.some((m) => /Could not block/.test(m)), 'no error toast');
          const st = await storeState(page, me);
          a.ok(!st.myConnectionsEdge, 'B removed from A\'s Connections (users/A/followers/B deleted)');
          a.ok(!st.theirConnectionsEdge, 'A removed from B\'s Connections (users/B/followers/A deleted)');
          a.ok(st.myEntry && st.myEntry.isFollowing === false, 'B removed from A\'s Connected (entry off): ' + JSON.stringify(st.myEntry));
          a.ok(st.theirEntry && st.theirEntry.isFollowing === false, 'A removed from B\'s Connected (entry off): ' + JSON.stringify(st.theirEntry));
          a.ok(st.blocks.includes(T), 'block saved to blocks/{A}');
          a.ok(!st.marker, 'no marker needed when B\'s list was readable');
          a.ok(st.otherFanEdge && st.zedEdge && st.zedEntry && st.zedEntry.isFollowing === true && st.connectedUserEntry.isFollowing === true, 'other connections untouched');
          a.ok(!st.writes.some((w) => /notifications/.test(w)) && !st.writes.some((w) => w === 'set:users/' + T), 'nothing written to B\'s notifications or public doc: ' + JSON.stringify(st.writes));
          const loc = await localState(page);
          a.ok(loc.blocked && !loc.entryOn && !loc.connected, 'this device: blocked and not Connected: ' + JSON.stringify(loc));
          a.ok(!loc.followersRaw.includes(T) && loc.followersRaw.includes('other_fan'), 'this device: B removed from the stored Connections list (not only hidden): ' + JSON.stringify(loc.followersRaw));
          a.ok(!loc.followersShown.includes(T), 'Connections list does not show B');
          a.ok(loc.connectedUser, 'other Connected entries stay');
          await page.click('#btn-user-profile-more');
          await page.waitForTimeout(60);
          a.equal((await localState(page)).menuLabel.trim(), 'Unblock', 'menu now offers Unblock');
        } finally {
          await restorePage(page);
        }
      }
    },
    {
      name: 'Block: any failed write shows an error, never "Blocked", and the block list is not left claiming a block',
      accounts: ['personal', 'business'],
      covers: COVERS,
      async run({ page, a }) {
        // cloud = what Firestore must hold afterwards. Steps run in order (their Connected, my Connected,
        // their Connections, my Connections, block list); a step that succeeded before the failing one is not
        // rolled back, every step after it never ran.
        const cases = [
          { step: 'their Connected (entry write and marker both refused)', specs: [{ op: 'txset', path: '^users/blk_bob/content/profile$' }, { op: 'setDoc', path: '^users/blk_bob/severedConnections/' }],
            cloud: { theirOn: true, myOn: true, theirEdge: true, myEdge: true } },
          { step: 'my Connected', specs: [{ op: 'txset', path: '^users/reg_[a-z]+/content/profile$|^users/pixlynote/content/profile$' }],
            cloud: { theirOn: false, myOn: true, theirEdge: true, myEdge: true } },
          { step: 'their Connections', specs: [{ op: 'deleteDoc', path: '^users/blk_bob/followers/' }],
            cloud: { theirOn: false, myOn: false, theirEdge: true, myEdge: true } },
          { step: 'my Connections', specs: [{ op: 'deleteDoc', path: '/followers/blk_bob$' }],
            cloud: { theirOn: false, myOn: false, theirEdge: false, myEdge: true } },
          { step: 'block list', specs: [{ op: 'setDoc', path: '^blocks/' }],
            cloud: { theirOn: false, myOn: false, theirEdge: false, myEdge: false } }
        ];
        for (const c of cases) {
          await snapshotPage(page);
          try {
            const me = await seedConnectedPair(page, { publicFollowing: true });
            for (const s of c.specs) await failWrite(page, s);
            await captureToasts(page);
            await openProfileMenuItem(page, T, 'btn-menu-block');
            const msgs = await waitToast(page, /Could not block|Blocked @/);
            a.ok(msgs.includes('Could not block @blk_bob. Please try again.'), c.step + ': honest error toast: ' + JSON.stringify(msgs));
            a.ok(!msgs.some((m) => /Blocked @/.test(m)), c.step + ': never says Blocked');
            const st = await storeState(page, me);
            a.ok(!st.blocks.includes(T), c.step + ': blocks/{A} does not claim the block');
            const loc = await localState(page);
            a.ok(!loc.blocked, c.step + ': this device does not claim the block either');
            // Fail safe: this device still shows the connection (no local sever without a saved block).
            a.ok(loc.entryOn && loc.connected, c.step + ': My Connected still has B on this device: ' + JSON.stringify(loc));
            a.ok(loc.followersRaw.includes(T) && loc.followersShown.includes(T), c.step + ': My Connections still has B on this device');
            a.ok(await page.evaluate((T) => !localStorage.getItem('pixly_severed_' + normalizeUsername(state.currentUser.username)) || !JSON.parse(localStorage.getItem('pixly_severed_' + normalizeUsername(state.currentUser.username)))[T], T), c.step + ': no sever recorded on this device');
            const ent = (e) => !!(e && e.isFollowing !== false);
            a.equal(ent(st.theirEntry), c.cloud.theirOn, c.step + ': Firestore B\'s Connected entry for me: ' + JSON.stringify(st.theirEntry));
            a.equal(ent(st.myEntry), c.cloud.myOn, c.step + ': Firestore my Connected entry for B: ' + JSON.stringify(st.myEntry));
            a.equal(st.theirConnectionsEdge, c.cloud.theirEdge, c.step + ': Firestore users/B/followers/me');
            a.equal(st.myConnectionsEdge, c.cloud.myEdge, c.step + ': Firestore users/me/followers/B');
            a.ok(!st.marker, c.step + ': no marker left behind');
            a.ok(st.zedEdge && st.zedEntry && st.zedEntry.isFollowing === true && st.otherFanEdge && st.connectedUserEntry && st.connectedUserEntry.isFollowing === true, c.step + ': unrelated connections untouched');
            // The open profile of B on this device: Connected still lists me with You; counts follow the cloud.
            const vp = await viewedProfileLists(page, T);
            if (c.step.startsWith('their Connected')) {
              a.ok(vp.connected.rows.includes(me) && vp.connected.youLabel && vp.connected.rows.includes('zed'), c.step + ': B\'s profile Connected still lists me (You) and zed: ' + JSON.stringify(vp.connected));
              a.equal(vp.header.connected, '2', c.step + ': B\'s profile Connected count unchanged (2)');
            }
            a.equal(vp.header.connections, c.cloud.theirEdge ? '2' : '1', c.step + ': B\'s profile Connections count matches Firestore: ' + JSON.stringify(vp));
            a.equal(vp.connections.rows.includes(me), c.cloud.theirEdge, c.step + ': B\'s profile Connections lists me only while the edge exists');
            a.ok(vp.header.connectShown, c.step + ': not blocked: the profile still offers Connect/Connected');
            await page.evaluate(() => { const m = document.getElementById('menu-user-profile-more'); if (m) m.classList.add('hidden'); });
            await page.click('#btn-user-profile-more');
            await page.waitForTimeout(60);
            a.equal((await localState(page)).menuLabel.trim(), 'Block', c.step + ': menu still offers Block (retry)');
          } finally {
            await restorePage(page);
          }
        }
      }
    },
    {
      name: 'Live rules today (branch rules not deployed): writes to the other account refused -> Could not block and nothing changes here; with no active entry for me the block works',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a }) {
        const liveRules = [{ op: 'txset', path: '^users/blk_bob/content/profile$' }, { op: 'setDoc', path: '^users/blk_bob/severedConnections/' }];
        // 1) B has an active Connected entry for me: today's rules refuse both the entry write and the marker.
        await snapshotPage(page);
        try {
          const me = await seedConnectedPair(page, { publicFollowing: true });
          for (const s of liveRules) await failWrite(page, s);
          await captureToasts(page);
          await openProfileMenuItem(page, T, 'btn-menu-block');
          const msgs = await waitToast(page, /Blocked @blk_bob|Could not block/);
          a.ok(msgs.includes('Could not block @blk_bob. Please try again.') && !msgs.some((m) => /Blocked @/.test(m)), 'active entry: Could not block: ' + JSON.stringify(msgs));
          const st = await storeState(page, me);
          a.ok(st.theirEntry.isFollowing === true && st.myEntry.isFollowing === true && st.theirConnectionsEdge && st.myConnectionsEdge && !st.blocks.length && !st.marker, 'active entry: Firestore unchanged: ' + JSON.stringify(st));
          a.equal(st.writes.filter((w) => /blk_bob|:blocks\//.test(w)).length, 0, 'active entry: no write about B or the block list landed: ' + JSON.stringify(st.writes));
          const loc = await localState(page);
          a.ok(!loc.blocked && loc.entryOn && loc.connected && loc.followersRaw.includes(T), 'active entry: nothing changed on this device: ' + JSON.stringify(loc));
        } finally {
          await restorePage(page);
        }
        // 2) B has no active entry for me (B never connected back): the block works on today's rules.
        await snapshotPage(page);
        try {
          const me = await seedConnectedPair(page);
          await page.evaluate(() => { window.__pfs.docs['users/blk_bob/content/profile'] = { following: [{ username: 'zed', isFollowing: true, updatedAt: 1 }] }; delete window.__pfs.docs['users/blk_bob/followers/' + normalizeUsername(state.currentUser.username)]; });
          for (const s of liveRules) await failWrite(page, s);
          await captureToasts(page);
          await openProfileMenuItem(page, T, 'btn-menu-block');
          const msgs = await waitToast(page, /Blocked @blk_bob|Could not block/);
          a.ok(msgs.some((m) => /^Blocked @blk_bob/.test(m)), 'no entry for me: Blocked: ' + JSON.stringify(msgs));
          const st = await storeState(page, me);
          a.ok(st.blocks.includes(T) && !st.myConnectionsEdge && !st.theirConnectionsEdge && st.myEntry.isFollowing === false && !st.marker, 'no entry for me: block saved, my side severed: ' + JSON.stringify(st));
          const loc = await localState(page);
          a.ok(loc.blocked && !loc.entryOn && !loc.followersRaw.includes(T), 'no entry for me: this device severed');
        } finally {
          await restorePage(page);
        }
      }
    },
    {
      name: 'Mute: the post detail view hides the muted account\'s replies (top level and nested); other replies stay; unmuted they show',
      accounts: ['personal'],
      covers: ['el:#modal-comments-list'],
      async run({ page, a }) {
        await snapshotPage(page);
        try {
          const read = async (muted) => page.evaluate(({ M, muted }) => {
            const me = normalizeUsername(state.currentUser.username);
            window._privacyLists.mutes = muted ? [M] : [];
            state.posts = (state.posts || []).filter((x) => x && x.id !== 't85_own_p1').concat([{ id: 't85_own_p1', author: me, authorName: me, authorAvatar: '', image: '', caption: 'Mine', tags: [], likes: 0, isLiked: false, createdAtMs: Date.now(), timestamp: '1m ago', audience: 'everyone',
              comments: [{ id: 1, user: M, text: 'Mia top reply' }, { id: 2, user: 'connected_user', text: 'Connected reply', replies: [{ id: 21, user: M, text: 'Mia nested reply' }, { id: 22, user: 'other_fan', text: 'Fan nested reply' }] }] }]);
            openPostDetailModal('t85_own_p1');
            const m = document.getElementById('modal-post-detail');
            const t = (document.getElementById('modal-comments-list') || {}).innerText || '';
            const out = { open: !!(m && !m.classList.contains('hidden')), miaTop: /Mia top reply/.test(t), miaNested: /Mia nested reply/.test(t), connected: /Connected reply/.test(t), fan: /Fan nested reply/.test(t) };
            try { closePostDetailModal(); } catch (e) {}
            return out;
          }, { M, muted });
          const mutedView = await read(true);
          a.ok(mutedView.open, 'post detail opens');
          a.ok(!mutedView.miaTop && !mutedView.miaNested, 'muted: Mia\'s replies are hidden: ' + JSON.stringify(mutedView));
          a.ok(mutedView.connected && mutedView.fan, 'muted: other replies stay');
          const plain = await read(false);
          a.ok(plain.miaTop && plain.miaNested && plain.connected && plain.fan, 'not muted: every reply shows: ' + JSON.stringify(plain));
        } finally {
          await page.evaluate(() => { state.posts = (state.posts || []).filter((x) => x && x.id !== 't85_own_p1'); });
          await restorePage(page);
        }
      }
    },
    {
      name: 'Block: offline (Firebase not ready) changes nothing and says so; Blocked list add follows the same rules',
      accounts: ['personal'],
      covers: ['el:#ac-blocked-search', 'listener:#ac-blocked-search:input'],
      async run({ page, a }) {
        await snapshotPage(page);
        try {
          const me = await seedConnectedPair(page);
          await page.evaluate(() => { window.firebaseReady = false; });
          await captureToasts(page);
          const res = await page.evaluate((T) => blockUser(T), T);
          a.ok(res && res.ok === false && res.error === 'offline', 'offline block resolves as a failure: ' + JSON.stringify(res));
          const loc = await localState(page);
          a.ok(!loc.blocked && loc.entryOn && loc.followersRaw.includes(T), 'offline: nothing changed on this device: ' + JSON.stringify(loc));
          await page.evaluate(() => { window.firebaseReady = true; });
          const st = await storeState(page, me);
          a.ok(st.myConnectionsEdge && st.theirConnectionsEdge && !st.blocks.length, 'offline: nothing changed in Firestore');
          // Privacy and safety > Blocked: add through the list, success and failure.
          const r2 = await page.evaluate((T) => blockUser(T).then((r) => { privacyChangeToast('blocks', true, T, r); return r; }), T);
          a.ok(r2.ok === true, 'online block from the Blocked list path succeeds');
          a.ok((await waitToast(page, /^Blocked @blk_bob/)).some((m) => /^Blocked @blk_bob/.test(m)), 'success toast');
        } finally {
          await restorePage(page);
        }
      }
    },
    {
      name: 'Block: a private account the blocker cannot read gets a marker; that account\'s app switches the entry off on load',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a }) {
        await snapshotPage(page);
        try {
          const me = await seedConnectedPair(page, { privateTarget: true });
          await failWrite(page, { op: 'txset', read: true, path: '^users/blk_bob/content/profile$' });
          await captureToasts(page);
          await openProfileMenuItem(page, T, 'btn-menu-block');
          const msgs = await waitToast(page, /Blocked @blk_bob|Could not block/);
          a.ok(msgs.some((m) => /^Blocked @blk_bob/.test(m)), 'block succeeds through the marker: ' + JSON.stringify(msgs));
          const st = await storeState(page, me);
          a.ok(st.marker && st.marker.username === me, 'marker users/B/severedConnections/A written: ' + JSON.stringify(st.marker));
          a.ok(!st.myConnectionsEdge && !st.theirConnectionsEdge && st.myEntry.isFollowing === false, 'the other three references are removed');
        } finally {
          await restorePage(page);
        }
        // An older account with no following list in content/profile yet also gets the marker.
        await snapshotPage(page);
        try {
          const me = await seedConnectedPair(page);
          await page.evaluate(() => { delete window.__pfs.docs['users/blk_bob/content/profile']; });
          await captureToasts(page);
          await openProfileMenuItem(page, T, 'btn-menu-block');
          const msgs = await waitToast(page, /Blocked @blk_bob|Could not block/);
          a.ok(msgs.some((m) => /^Blocked @blk_bob/.test(m)), 'older account: block succeeds: ' + JSON.stringify(msgs));
          const st = await storeState(page, me);
          a.ok(st.marker && st.marker.username === me && !st.theirConnectionsEdge && !st.myConnectionsEdge, 'older account: marker written, edges removed');
        } finally {
          await restorePage(page);
        }
        // The blocked account's side: a marker for someone in my Connected list.
        await snapshotPage(page);
        try {
          const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
          await page.evaluate((PNG) => {
            const now = Date.now();
            state.following = [{ username: 'blocker_bea', fullName: 'Bea', avatar: PNG, isFollowing: true, explicit: true, followedAt: now, updatedAt: now },
              { username: 'connected_user', fullName: 'Connected User', avatar: PNG, isFollowing: true, explicit: true, followedAt: now, updatedAt: now }];
          }, PNG);
          const seed = {};
          seed['users/' + me + '/content/profile'] = { following: [on('blocker_bea'), on('connected_user')] };
          seed['users/' + me + '/severedConnections/blocker_bea'] = { username: 'blocker_bea', at: 2 };
          await page.evaluate(installPixlyMockFirestore, seed);
          const done = await page.evaluate((me) => applyIncomingConnectionSevers(me), me);
          a.equal(JSON.stringify(done), JSON.stringify(['blocker_bea']), 'marker applied');
          const after = await page.evaluate((me) => ({
            entry: ((window.__pfs.docs['users/' + me + '/content/profile'] || {}).following || []).find((x) => x.username === 'blocker_bea'),
            other: ((window.__pfs.docs['users/' + me + '/content/profile'] || {}).following || []).find((x) => x.username === 'connected_user'),
            marker: !!window.__pfs.docs['users/' + me + '/severedConnections/blocker_bea'],
            local: getActiveConnectedEntries(state.following, me).map((f) => f.username)
          }), me);
          a.ok(after.entry.isFollowing === false && after.other.isFollowing === true, 'their entry is off in my Connected list, others untouched');
          a.ok(!after.marker, 'marker removed after it was applied');
          a.ok(!after.local.includes('blocker_bea') && after.local.includes('connected_user'), 'this device: Connected list updated');
          // Failure: the write is refused -> the marker stays for the next try.
          await page.evaluate((me) => { window.__pfs.docs['users/' + me + '/severedConnections/blocker_bea'] = { username: 'blocker_bea', at: 3 }; window.__pfs.docs['users/' + me + '/content/profile'].following[0].isFollowing = true; }, me);
          await failWrite(page, { op: 'txset', path: '/content/profile$' });
          const done2 = await page.evaluate((me) => applyIncomingConnectionSevers(me), me);
          a.equal(done2.length, 0, 'nothing reported done when the write failed');
          a.ok(await page.evaluate((me) => !!window.__pfs.docs['users/' + me + '/severedConnections/blocker_bea'], me), 'marker kept for a retry');
        } finally {
          await restorePage(page);
        }
      }
    },
    {
      name: 'Unblock: removes only the block; the severed connection stays gone (no reconnect, even after the self-heal runs)',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a }) {
        await snapshotPage(page);
        try {
          const me = await seedConnectedPair(page);
          await captureToasts(page);
          await openProfileMenuItem(page, T, 'btn-menu-block');
          await waitToast(page, /Blocked @blk_bob/);
          const label = await openProfileMenuItem(page, T, 'btn-menu-block');
          a.equal(label, 'Unblock', 'menu offers Unblock');
          const msgs = await waitToast(page, /^Unblocked @blk_bob$/);
          a.ok(msgs.includes('Unblocked @blk_bob'), 'unblock toast after the save: ' + JSON.stringify(msgs));
          await page.evaluate(async () => { window._connReconciledFor = null; await reconcileMyConnectionEdges(); });
          await page.waitForTimeout(100);
          const st = await storeState(page, me);
          a.ok(!st.blocks.includes(T), 'block removed from blocks/{A}');
          a.ok(!st.myConnectionsEdge && !st.theirConnectionsEdge, 'Connections edges NOT restored');
          a.ok(st.myEntry.isFollowing === false && st.theirEntry.isFollowing === false, 'Connected entries NOT restored');
          const loc = await localState(page);
          a.ok(!loc.blocked && !loc.connected && !loc.followersShown.includes(T), 'this device: not blocked, still not connected: ' + JSON.stringify(loc));
        } finally {
          await restorePage(page);
        }
        // Unblock failure: stays blocked and says so.
        await snapshotPage(page);
        try {
          const me = await seedConnectedPair(page);
          await captureToasts(page);
          await openProfileMenuItem(page, T, 'btn-menu-block');
          await waitToast(page, /Blocked @blk_bob/);
          await failWrite(page, { op: 'setDoc', path: '^blocks/' });
          await openProfileMenuItem(page, T, 'btn-menu-block');
          const msgs = await waitToast(page, /Could not unblock|Unblocked/);
          a.ok(msgs.includes('Could not unblock @blk_bob. Please try again.') && !msgs.includes('Unblocked @blk_bob'), 'honest unblock error: ' + JSON.stringify(msgs));
          a.ok((await localState(page)).blocked, 'still blocked on this device');
          a.ok((await storeState(page, me)).blocks.includes(T), 'still blocked in Firestore');
        } finally {
          await restorePage(page);
        }
      }
    },
    {
      name: 'Block: the blocked account is hidden from the blocker\'s Connections and Connected lists, profile view, feed and replies',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        await snapshotPage(page);
        try {
          const me = await seedConnectedPair(page);
          await page.evaluate(({ T, PNG }) => {
            const me = normalizeUsername(state.currentUser.username);
            const now = Date.now();
            const mk = (id, author, caption, extra) => Object.assign({ id, author, authorName: author, authorAvatar: PNG, image: PNG, caption, tags: ['#t'], likes: 0, isLiked: false, createdAtMs: now, timestamp: '1m ago', comments: [], audience: 'everyone' }, extra || {});
            state.posts = [mk(8501, T, 'BLOCKEDPOSTCAP'), mk(8502, me, 'MYPOSTCAP', { comments: [{ id: 1, user: T, text: 'BLOCKEDREPLYTXT' }, { id: 2, user: 'connected_user', text: 'OKREPLYTXT' }] })];
            state.explorePosts = [];
          }, { T, PNG });
          await captureToasts(page);
          await page.evaluate((T) => blockUser(T), T);
          await h.gotoMainTab(page, 'feed');
          await page.evaluate(() => renderFeed());
          await page.waitForTimeout(150);
          const feed = await page.evaluate(() => document.getElementById('posts-stream').innerText);
          a.ok(!feed.includes('BLOCKEDPOSTCAP') && feed.includes('MYPOSTCAP'), 'blocked account\'s post is not in the feed');
          const replies = await page.evaluate(() => state.posts.find((p) => p.id === 8502).comments.filter(isCommentVisibleToViewer).map((c) => c.text));
          a.equal(JSON.stringify(replies), JSON.stringify(['OKREPLYTXT']), 'blocked account\'s reply is hidden');
          // Own Connections and Connected modals
          await page.evaluate(() => { openFollowersModal(); });
          await page.waitForTimeout(150);
          const fol = await page.evaluate(() => document.getElementById('modal-followers').innerText);
          a.ok(!fol.includes('blk_bob') && fol.includes('other_fan'), 'Connections list does not show B: ' + fol.slice(0, 200));
          await page.evaluate(() => { document.getElementById('modal-followers').classList.add('hidden'); if (typeof openFollowingModal === 'function') openFollowingModal(); });
          await page.waitForTimeout(150);
          const fing = await page.evaluate(() => { const m = document.getElementById('modal-following'); return m ? m.innerText : ''; });
          a.ok(!fing.includes('blk_bob'), 'Connected list does not show B');
          await page.evaluate(() => { const m = document.getElementById('modal-following'); if (m) m.classList.add('hidden'); });
          // Profile view: banner, no posts
          await page.evaluate((T) => viewUserProfile(T), T);
          await page.waitForTimeout(200);
          const prof = await page.evaluate(() => ({ banner: (document.getElementById('user-profile-block-banner') || {}).textContent || '', bannerShown: !document.getElementById('user-profile-block-banner').classList.contains('hidden') }));
          a.ok(prof.bannerShown && /You blocked @blk_bob/.test(prof.banner), 'profile view says it is blocked: ' + JSON.stringify(prof));
          const stories = await page.evaluate(() => buildConnectedStoryEntries().map((e) => e.username));
          a.ok(!stories.includes(T), 'not in the story bar');
          a.ok(!(await localState(page)).followersShown.includes(T), 'not in Connections');
          void me;
        } finally {
          await restorePage(page);
        }
      }
    },
    {
      name: 'Block: when the database refuses a Connect (for example the other account blocked you), Connected is undone and an error shows',
      accounts: ['personal'],
      covers: [],
      async run({ page, a }) {
        await snapshotPage(page);
        try {
          const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
          const seed = {};
          seed['users/blocker_bea'] = { username: 'blocker_bea', uid: 'uid-bea' };
          await page.evaluate(installPixlyMockFirestore, seed);
          await page.evaluate(() => { state.isLoggedIn = true; state.following = (state.following || []).filter((f) => f.username !== 'blocker_bea'); });
          await failWrite(page, { op: 'setDoc', path: '^users/blocker_bea/followers/' });
          await captureToasts(page);
          const res = await page.evaluate(() => applyLocalFollowToggle('blocker_bea', true));
          a.ok(res && res.nowFollowing === true, 'the tap is applied optimistically');
          const msgs = await waitToast(page, /Could not connect with @blocker_bea/);
          a.ok(msgs.includes('Could not connect with @blocker_bea.'), 'error toast: ' + JSON.stringify(msgs));
          const st = await page.evaluate((me) => ({
            on: (state.following || []).some((f) => f.username === 'blocker_bea' && f.isFollowing !== false),
            edge: !!window.__pfs.docs['users/blocker_bea/followers/' + me]
          }), me);
          a.ok(!st.on && !st.edge, 'not left showing Connected, no edge: ' + JSON.stringify(st));
          // Control: an allowed Connect stays.
          const ok = await page.evaluate(() => applyLocalFollowToggle('connect_ok_carl', true));
          await page.waitForTimeout(150);
          a.ok(ok && (await page.evaluate(() => (state.following || []).some((f) => f.username === 'connect_ok_carl' && f.isFollowing !== false))), 'an allowed Connect is unaffected');
        } finally {
          await restorePage(page);
        }
      }
    },
    {
      name: 'Mute: hides posts, replies and notes in the feed, search and notifications; stays connected; writes nothing to them',
      accounts: ['personal', 'business'],
      covers: COVERS,
      async run({ page, h, a }) {
        await snapshotPage(page);
        try {
          const me = await page.evaluate(({ M, PNG }) => {
            const me = normalizeUsername(state.currentUser.username);
            const now = Date.now();
            state.following = [{ username: M, fullName: 'Mia Muted', avatar: PNG, isFollowing: true, explicit: true, followedAt: now, updatedAt: now },
              { username: 'other_ola', fullName: 'Ola Other', avatar: PNG, isFollowing: true, explicit: true, followedAt: now, updatedAt: now }];
            const dir = new Map();
            const rec = (u, name, extra) => Object.assign({ username: u, fullName: name, avatar: PNG, accountType: 'personal', deactivated: false, isPrivate: false, following: [], likedPostIds: [], likedNoteIds: [], deletedNoteIds: new Set(), followersCount: 0, followingCount: 0, bio: '', lastUpdated: 0 }, extra || {});
            dir.set(M, rec(M, 'Mia Muted', { userStories: [{ id: 'ms1', image: PNG, createdAt: now, timestamp: now }] }));
            dir.set('other_ola', rec('other_ola', 'Ola Other', { userStories: [{ id: 'os1', image: PNG, createdAt: now, timestamp: now }] }));
            const mk = (id, author, caption, extra) => Object.assign({ id, author, authorName: author, authorAvatar: PNG, image: PNG, caption, tags: ['#t'], likes: 0, isLiked: false, createdAtMs: now, timestamp: '1m ago', comments: [], audience: 'everyone' }, extra || {});
            state.posts = [mk(8601, M, 'MUTEDPOSTCAP'), mk(8602, 'other_ola', 'OLAPOSTCAP'), mk(8603, me, 'MYPOSTCAP', { comments: [{ id: 1, user: M, text: 'MUTEDREPLYTXT' }, { id: 2, user: 'other_ola', text: 'OLAREPLYTXT' }] })];
            state.explorePosts = [];
            window._exploreCloudPosts = [['8601', state.posts[0]], ['8602', state.posts[1]]];
            const notes = [{ id: 8611, author: M, authorName: 'Mia Muted', text: 'MUTEDNOTETXT quote', time: '1m', likes: 0, comments: [], createdAtMs: now },
              { id: 8612, author: 'other_ola', authorName: 'Ola Other', text: 'OLANOTETXT quote', time: '1m', likes: 0, comments: [], createdAtMs: now }];
            window._exploreUserDir = { at: now, users: dir, notes: notes, likesByPost: new Map(), likesByNote: new Map() };
            state.exploreNotes = [];
            state.notifications = [{ id: now, type: 'like_post', fromUser: M, text: 'MUTEDNOTIFTXT', timestamp: now, read: false },
              { id: now + 1, type: 'like_post', fromUser: 'other_ola', text: 'OLANOTIFTXT', timestamp: now, read: false }];
            window._privacyLists.mutes = (window._privacyLists.mutes || []).filter((u) => u !== M);
            return me;
          }, { M, PNG });
          const seed = {};
          seed['users/' + me + '/followers/' + M] = { username: M, followedAt: 1 };
          seed['users/' + M + '/followers/' + me] = { username: me, followedAt: 1 };
          seed['users/' + me + '/content/profile'] = { following: [on(M), on('other_ola')] };
          await page.evaluate(installPixlyMockFirestore, seed);
          const surfaces = async () => {
            await h.gotoMainTab(page, 'feed');
            await page.evaluate(() => renderFeed());
            await page.waitForTimeout(120);
            const feed = await page.evaluate(() => document.getElementById('posts-stream').innerText);
            await page.evaluate(() => renderNotifications(true));
            const notif = await page.evaluate(() => document.getElementById('notifications-list').innerText);
            const notifData = await page.evaluate(() => notificationsForDisplay(state.notifications).map((n) => n.text));
            await h.gotoMainTab(page, 'explore');
            await page.fill('#explore-search-input', 'mia');
            await page.waitForTimeout(350);
            const exAcct = await page.evaluate(() => document.getElementById('explore-creators-container').innerText);
            await page.fill('#explore-search-input', 'quote');
            await page.waitForTimeout(350);
            const exNotes = await page.evaluate(() => document.getElementById('explore-notes-list').innerText);
            await page.fill('#explore-search-input', '#t');
            await page.waitForTimeout(350);
            const exGrid = await page.evaluate(() => Array.from(document.querySelectorAll('#explore-grid [data-author], #explore-grid [data-post-author]')).map((e) => e.getAttribute('data-author') || e.getAttribute('data-post-author')).join(',') + ' ' + document.getElementById('explore-grid').innerText);
            await page.fill('#explore-search-input', '');
            const replies = await page.evaluate(() => state.posts.find((p) => p.id === 8603).comments.filter(isCommentVisibleToViewer).map((c) => c.text));
            const stories = await page.evaluate(() => buildConnectedStoryEntries().map((e) => e.username));
            return { feed, notif, notifData, exAcct, exNotes, exGrid, replies, stories };
          };
          const before = await surfaces();
          a.ok(before.feed.includes('MUTEDPOSTCAP') && before.notif.includes('MUTEDNOTIFTXT') && before.exAcct.includes('Mia Muted')
            && before.exNotes.includes('MUTEDNOTETXT') && before.replies.includes('MUTEDREPLYTXT') && before.stories.includes(M),
            'control: everything shows before the mute: ' + JSON.stringify(Object.assign({}, before, { feed: before.feed.slice(0, 80) })));
          await captureToasts(page);
          const label = await openProfileMenuItem(page, M, 'btn-menu-mute');
          a.equal(label, 'Mute', 'menu offers Mute');
          const msgs = await waitToast(page, /Muted @mute_mia|Could not mute/);
          a.ok(msgs.some((m) => /^Muted @mute_mia\. Their posts, replies and notes are hidden/.test(m)), 'mute toast after the save: ' + JSON.stringify(msgs));
          const after = await surfaces();
          a.ok(!after.feed.includes('MUTEDPOSTCAP') && after.feed.includes('OLAPOSTCAP'), 'home feed: muted post hidden, others stay');
          a.ok(!after.notif.includes('MUTEDNOTIFTXT') && after.notif.includes('OLANOTIFTXT') && !after.notifData.includes('MUTEDNOTIFTXT'), 'notifications: muted account hidden');
          a.ok(!after.exAcct.includes('Mia Muted'), 'search: muted account not in account results');
          a.ok(!after.exNotes.includes('MUTEDNOTETXT') && after.exNotes.includes('OLANOTETXT'), 'search: muted notes (quotes) hidden');
          a.ok(!/mute_mia/.test(after.exGrid), 'search: muted posts hidden: ' + after.exGrid.slice(0, 120));
          a.equal(JSON.stringify(after.replies), JSON.stringify(['OLAREPLYTXT']), 'replies: muted reply hidden');
          a.ok(!after.stories.includes(M) && after.stories.includes('other_ola'), 'story bar: muted account hidden');
          const st = await page.evaluate(({ me, M }) => ({
            stillConnected: getActiveConnectedEntries(state.following, me).some((f) => f.username === M),
            edges: !!window.__pfs.docs['users/' + me + '/followers/' + M] && !!window.__pfs.docs['users/' + M + '/followers/' + me],
            entry: ((window.__pfs.docs['users/' + me + '/content/profile'] || {}).following || []).find((x) => x.username === M),
            mutes: ((window.__pfs.docs['mutes/' + me] || {}).users || []),
            writes: window.__pfs.writes.map((w) => w.kind + ':' + w.path)
          }), { me, M });
          a.ok(st.stillConnected && st.edges && st.entry.isFollowing === true, 'still connected both ways (mute does not disconnect)');
          a.ok(st.mutes.includes(M), 'mute saved to mutes/{A}');
          a.ok(st.writes.every((w) => !w.includes(M)), 'nothing written to the muted account (no notification): ' + JSON.stringify(st.writes));
          // Unmute shows them again.
          await openProfileMenuItem(page, M, 'btn-menu-mute');
          await waitToast(page, /^Unmuted @mute_mia$/);
          const back = await surfaces();
          a.ok(back.feed.includes('MUTEDPOSTCAP') && back.notif.includes('MUTEDNOTIFTXT') && back.replies.includes('MUTEDREPLYTXT'), 'unmute shows them again');
        } finally {
          await restorePage(page);
        }
      }
    },
    {
      name: 'Mute: a failed save says so, never "Muted", and the content shows again; unmute failure stays muted',
      accounts: ['personal'],
      covers: ['el:#ac-muted-search', 'listener:#ac-muted-search:input'],
      async run({ page, a }) {
        await snapshotPage(page);
        try {
          const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
          await page.evaluate((M) => { window._privacyLists.mutes = (window._privacyLists.mutes || []).filter((u) => u !== M); }, M);
          await page.evaluate(installPixlyMockFirestore, {});
          await failWrite(page, { op: 'setDoc', path: '^mutes/' });
          await captureToasts(page);
          const res = await page.evaluate((M) => muteUser(M).then((r) => { privacyChangeToast('mutes', true, M, r); return r; }), M);
          a.ok(res.ok === false, 'mute resolves as a failure');
          const msgs = await waitToast(page, /Could not mute/);
          a.ok(msgs.includes('Could not mute @mute_mia. Please try again.') && !msgs.some((m) => /^Muted/.test(m)), 'honest error: ' + JSON.stringify(msgs));
          a.ok(await page.evaluate((M) => !isMuted(M) && !shouldHideAuthorInFeedExplore(M), M), 'not muted on this device; content shows again');
          a.ok(await page.evaluate((me) => !window.__pfs.docs['mutes/' + me], me), 'nothing saved');
          // offline
          await page.evaluate(() => { window.firebaseReady = false; });
          const off = await page.evaluate((M) => muteUser(M), M);
          a.ok(off.ok === false && off.error === 'offline', 'offline mute is a failure');
          await page.evaluate(() => { window.firebaseReady = true; });
          // unmute failure
          await page.evaluate((M) => { window._privacyLists.mutes = [M]; }, M);
          const un = await page.evaluate((M) => unmuteUser(M).then((r) => { privacyChangeToast('mutes', false, M, r); return r; }), M);
          a.ok(un.ok === false && (await page.evaluate((M) => isMuted(M), M)), 'unmute failure: stays muted');
          a.ok((await waitToast(page, /Could not unmute/)).includes('Could not unmute @mute_mia. Please try again.'), 'unmute error toast');
        } finally {
          await page.evaluate((M) => { window._privacyLists.mutes = (window._privacyLists.mutes || []).filter((u) => u !== M); }, M).catch(() => {});
          await restorePage(page);
        }
      }
    },
    {
      name: 'Block and Mute: with no Firebase on the page (device-only mode) the change is local and the toast says it was not saved to the account',
      accounts: ['personal'],
      covers: [],
      async run({ page, a }) {
        await snapshotPage(page);
        try {
          await page.evaluate(() => { window.__t85fb = window.firebase; window.firebase = null; window.firebaseReady = false; });
          await page.evaluate(({ T, PNG }) => {
            const me = normalizeUsername(state.currentUser.username);
            state.following = [{ username: T, fullName: 'Bob', avatar: PNG, isFollowing: true, explicit: true, followedAt: 1 }];
            localStorage.setItem('pixly_followers_' + me, JSON.stringify([{ username: T }, { username: 'other_fan' }]));
          }, { T, PNG });
          await captureToasts(page);
          const r = await page.evaluate((T) => blockUser(T).then((x) => { privacyChangeToast('blocks', true, T, x); return x; }), T);
          a.ok(r.ok && r.local, 'local result: ' + JSON.stringify(r));
          const msgs = await waitToast(page, /Blocked @blk_bob on this device only/);
          a.ok(msgs.includes('Blocked @blk_bob on this device only. It was not saved to your account.'), 'toast is explicit: ' + JSON.stringify(msgs));
          const loc = await localState(page);
          a.ok(loc.blocked && !loc.entryOn && !loc.followersRaw.includes(T), 'device lists severed: ' + JSON.stringify(loc));
        } finally {
          await page.evaluate(() => { window.firebase = window.__t85fb; window.__t85fb = undefined; }).catch(() => {});
          await restorePage(page);
        }
      }
    }
  ]
};
