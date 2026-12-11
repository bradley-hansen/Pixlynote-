'use strict';

/**
 * Block back from the Blocked search box (Bradley 2026-12-11).
 * If User B blocked me, B is usually not in anything this device has loaded (blocking removes B from my Connections,
 * feed and Explore). Typing B's username in Account Center > Privacy and safety > Blocked ("Search accounts to
 * block", #ac-blocked-search) must still find B (exact Firestore users/{username} lookup, which anyone may read) so
 * I can block B back. Local matches still work at once; failures are honest and never fake a match or a block.
 * Firestore is the in-page mock only (installed and removed in try/finally). Nothing here touches production.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const B = 'blkback_bea';
const LOCAL = 'blkback_local';

async function openAcYourAccount(page, h) {
  await h.openOwnerMenu(page);
  await page.evaluate(() => {
    if (typeof toggleDrawerSettingsInfo === 'function') toggleDrawerSettingsInfo();
    if (typeof handleDrawerAccountCenterClick === 'function') handleDrawerAccountCenterClick();
    else if (typeof openAccountCenterModal === 'function') openAccountCenterModal();
  });
  await page.waitForTimeout(250);
  await page.click('#btn-ac-open-your-account');
  await page.waitForTimeout(150);
  await page.click('#btn-ac-tab-privacy-safety', { timeout: 4000 });
  await page.waitForTimeout(120);
  await page.click('#btn-ac-tab-blocked', { timeout: 4000 });
  await page.waitForTimeout(150);
}

async function closeAc(page) {
  await page.evaluate(() => { if (typeof closeAccountCenterModal === 'function') { try { closeAccountCenterModal(); } catch (e) {} } });
}

// B has blocked me and exists in Firestore; B is NOT in any list this device holds. LOCAL is a known, unblocked account.
async function setup(page) {
  await page.evaluate(({ LOCAL }) => {
    const me = normalizeUsername(state.currentUser.username);
    window.__t137 = {
      blocks: (window._privacyLists.blocks || []).slice(),
      ls: { ['pixly_blocks_' + me]: localStorage.getItem('pixly_blocks_' + me) },
      toast: window.showToast,
      following: JSON.parse(JSON.stringify(state.following || []))
    };
    window._privacyLists.blocks = [];
    state.following = (state.following || []).filter((f) => f && normalizeUsername(f.username) !== LOCAL).concat([{ username: LOCAL, fullName: 'Local Lou', avatar: '', isFollowing: true, explicit: true, followedAt: 1, updatedAt: 1 }]);
    window.__t137toasts = [];
    const orig = window.__t137.toast;
    window.showToast = function (m) { window.__t137toasts.push(String(m || '')); try { return orig && orig.apply(this, arguments); } catch (e) {} };
    try { showToast = window.showToast; } catch (e) {}
  }, { LOCAL });
  const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
  const seed = {};
  seed['users/' + me] = { username: me, uid: 'uid-' + me };
  seed['users/' + B] = { username: B, uid: 'uid-' + B, fullName: 'Bea Blocker', isPrivate: false };
  seed['users/' + LOCAL] = { username: LOCAL, uid: 'uid-' + LOCAL, fullName: 'Local Lou' };
  seed['blocks/' + B] = { users: [me] };                      // B blocked me
  await page.evaluate(installPixlyMockFirestore, seed);
  // The app's Explore directory load would read the whole mock users collection and make B "known locally".
  // Freeze it (fresh and empty) so only the Blocked box's own lookup can find B.
  await page.evaluate((B) => {
    window.__t137.dir = window._exploreUserDir;
    window.__t137.remote = window._remoteUserProfilesCache;
    window._exploreUserDir = { at: Date.now() + 3600000, users: new Map(), notes: [], likesByPost: new Map(), likesByNote: new Map() };
    window._remoteUserProfilesCache = {};
  }, B);
  // Count and optionally control lookups of users/{x}.
  await page.evaluate(() => {
    const fb = window.firebase;
    const orig = fb.getDoc;
    window.__t137 = window.__t137 || {};
    window.__t137.lookups = [];
    window.__t137.mode = {};
    fb.getDoc = function (r) {
      if (/^users\/[^/]+$/.test(r.path)) {
        window.__t137.lookups.push(r.path);
        const m = window.__t137.mode;
        if (m.error) return Promise.reject(Object.assign(new Error('unavailable'), { code: 'unavailable' }));
        if (m.hold && m.hold[r.path]) return new Promise((res) => { m.hold[r.path] = () => res(orig.apply(fb, arguments)); window.__t137.held = r.path; });
      }
      return orig.apply(this, arguments);
    };
  });
  return me;
}

async function teardown(page) {
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
  await page.evaluate(() => { try { acctLookupReset(); } catch (e) {} const i = document.getElementById('ac-blocked-search'); if (i) i.value = ''; const m = document.getElementById('ac-muted-search'); if (m) m.value = ''; }).catch(() => {});
  await page.evaluate(() => {
    const s = window.__t137;
    if (!s) return;
    const me = normalizeUsername(state.currentUser.username);
    window._privacyLists.blocks = s.blocks;
    Object.keys(s.ls).forEach((k) => { if (s.ls[k] === null) localStorage.removeItem(k); else localStorage.setItem(k, s.ls[k]); });
    state.following = s.following;
    window._exploreUserDir = s.dir; window._remoteUserProfilesCache = s.remote;
    window.showToast = s.toast; try { showToast = s.toast; } catch (e) {}
    window.__t137 = null;
    try { localStorage.removeItem('pixly_blocks_' + me); if (s.ls['pixly_blocks_' + me] !== null) localStorage.setItem('pixly_blocks_' + me, s.ls['pixly_blocks_' + me]); } catch (e) {}
  }).catch(() => {});
  await closeAc(page).catch(() => {});
}

const sugText = (page) => page.evaluate(() => {
  const el = document.getElementById('ac-blocked-suggestions');
  return { shown: !!(el && !el.classList.contains('hidden')), text: el ? el.textContent : '', users: el ? Array.from(el.querySelectorAll('.btn-privacy-suggest')).map((b) => b.dataset.user) : [] };
});
const lookups = (page) => page.evaluate(() => (window.__t137.lookups || []).slice());
const clearLookups = (page) => page.evaluate(() => { window.__t137.lookups = []; });
async function typeIn(page, text) {
  await page.fill('#ac-blocked-search', text);
  await page.waitForTimeout(500);   // debounce (250ms) + lookup
}
async function waitFor(page, fn, arg, ms) {
  const end = Date.now() + (ms || 4000);
  while (Date.now() < end) {
    if (await page.evaluate(fn, arg)) return true;
    await page.waitForTimeout(60);
  }
  return false;
}

module.exports = {
  name: 'Block back from the Blocked search box',
  tests: [
    {
      name: 'Blocked search: an account that blocked me (not in anything loaded here) is found by exact username, with or without @, and tapping it blocks it back',
      accounts: ['personal'],
      covers: ['el:#ac-blocked-search', 'listener:#ac-blocked-search:input'],
      async run({ page, h, a }) {
        try {
          const me = await setup(page);
          a.ok(await page.evaluate((B) => !collectKnownUsernames().includes(B), B), 'precondition: ' + B + ' is not in collectKnownUsernames()');
          await openAcYourAccount(page, h);
          // Typing @ form
          a.ok(await page.evaluate((B) => !collectKnownUsernames().includes(B), B), 'still not known locally when the box is opened');
          await clearLookups(page);
          await typeIn(page, '@' + B.toUpperCase());
          let s = await sugText(page);
          a.ok(s.shown && s.users.includes(B), 'typing @' + B.toUpperCase() + ' offers @' + B + ': ' + JSON.stringify(s));
          a.ok((await lookups(page)).includes('users/' + B), 'it asked Firestore for exactly users/' + B + ': ' + JSON.stringify(await lookups(page)));
          a.equal((await lookups(page)).filter((p) => p === 'users/' + B).length, 1, 'one lookup (typing in one fill, debounced), not a scan of every account');
          a.ok(!(await lookups(page)).some((p) => p.endsWith('/') || /^users\/blkback/.test(p) && p !== 'users/' + B), 'no prefix/collection scan');
          // Plain form (also clears the previous text first)
          await typeIn(page, '');
          a.ok((await sugText(page)).shown === false, 'clearing the box hides suggestions');
          await typeIn(page, B);
          s = await sugText(page);
          a.ok(s.users.includes(B), 'typing ' + B + ' offers it: ' + JSON.stringify(s));
          // Tap it: blocks back
          await page.click('#ac-blocked-suggestions .btn-privacy-suggest[data-user="' + B + '"]');
          a.ok(await waitFor(page, (u) => isBlocked(u), B), 'B is blocked on this device');
          a.ok(await waitFor(page, ({ me, B }) => ((window.__pfs.docs['blocks/' + me] || {}).users || []).includes(B), { me, B }), 'B is saved to my block list in Firestore');
          const st = await page.evaluate(({ me, B }) => ({
            mine: (window.__pfs.docs['blocks/' + me] || {}).users || [],
            theirs: (window.__pfs.docs['blocks/' + B] || {}).users || [],
            toasts: (window.__t137toasts || []).slice(),
            listed: Array.from(document.querySelectorAll('#ac-blocked-users-list [data-user]')).map((e) => e.dataset.user),
            box: document.getElementById('ac-blocked-search').value
          }), { me, B });
          a.ok(st.mine.includes(B), 'my blocks/{me} lists B: ' + JSON.stringify(st.mine));
          a.ok(st.theirs.includes(me), 'B\'s own block of me is untouched (mutual block): ' + JSON.stringify(st.theirs));
          a.ok(st.toasts.some((m) => /^Blocked @blkback_bea/.test(m)), 'success toast: ' + JSON.stringify(st.toasts));
          a.ok(st.listed.includes(B), 'B shows in the Blocked list: ' + JSON.stringify(st.listed));
          a.equal(st.box, '', 'the box is cleared after blocking');
          // Already blocked now: not offered again
          await typeIn(page, B);
          s = await sugText(page);
          a.ok(!s.users.includes(B) && /No matching accounts/.test(s.text), 'an already blocked account is not offered again: ' + JSON.stringify(s));
        } finally {
          await teardown(page);
        }
      }
    },
    {
      name: 'Blocked search: a local match still shows at once (no Firestore lookup needed) and blocks as before',
      accounts: ['personal'],
      covers: ['listener:#ac-blocked-search:input'],
      async run({ page, h, a }) {
        try {
          const me = await setup(page);
          await openAcYourAccount(page, h);
          await page.fill('#ac-blocked-search', '@' + LOCAL);
          await page.waitForTimeout(60);    // well under the lookup debounce
          let s = await sugText(page);
          a.ok(s.users.includes(LOCAL), 'local account is offered immediately: ' + JSON.stringify(s));
          await page.waitForTimeout(450);
          a.equal((await lookups(page)).length, 0, 'no Firestore lookup for an account already matched locally');
          await page.fill('#ac-blocked-search', 'local lou');   // by name, like before
          await page.waitForTimeout(80);
          s = await sugText(page);
          a.ok(s.users.includes(LOCAL), 'matching by full name still works: ' + JSON.stringify(s));
          await page.fill('#ac-blocked-search', LOCAL);
          await page.waitForTimeout(80);
          await page.click('#ac-blocked-suggestions .btn-privacy-suggest[data-user="' + LOCAL + '"]');
          a.ok(await waitFor(page, ({ me, LOCAL }) => ((window.__pfs.docs['blocks/' + me] || {}).users || []).includes(LOCAL), { me, LOCAL }), 'local account saved as blocked');
          a.ok(await page.evaluate((u) => isBlocked(u), LOCAL), 'local account is blocked');
        } finally {
          await teardown(page);
        }
      }
    },
    {
      name: 'Blocked search: nonexistent username says No matching accounts; my own username and an already blocked one are not offered or looked up',
      accounts: ['personal'],
      covers: ['listener:#ac-blocked-search:input'],
      async run({ page, h, a }) {
        try {
          const me = await setup(page);
          await page.evaluate(() => { window._privacyLists.blocks = ['already_blocked_zed']; });
          await page.evaluate(() => { window.firebase.setDoc(window.firebase.doc(window.firebase.db, 'users', 'already_blocked_zed'), { username: 'already_blocked_zed', uid: 'u-z', fullName: 'Zed' }); });
          await openAcYourAccount(page, h);
          await typeIn(page, 'nobody_here_123');
          let s = await sugText(page);
          a.ok(s.shown && s.users.length === 0 && /No matching accounts\./.test(s.text), 'nonexistent: shows No matching accounts: ' + JSON.stringify(s));
          a.ok((await lookups(page)).includes('users/nobody_here_123'), 'nonexistent: it really asked Firestore');
          await clearLookups(page);
          await typeIn(page, '@' + me);
          s = await sugText(page);
          a.ok(!s.users.includes(me) && /No matching accounts\./.test(s.text), 'own username is not offered: ' + JSON.stringify(s));
          await typeIn(page, 'already_blocked_zed');
          s = await sugText(page);
          a.ok(!s.users.includes('already_blocked_zed') && /No matching accounts\./.test(s.text), 'already blocked is not offered: ' + JSON.stringify(s));
          const l = await lookups(page);
          a.ok(!l.includes('users/' + me) && !l.includes('users/already_blocked_zed'), 'own and already-blocked names are never looked up: ' + JSON.stringify(l));
          // A bare notification placeholder doc and a mismatched doc are not accounts
          await page.evaluate(() => {
            const d = window.__pfs.docs;
            d['users/placeholder_pat'] = { notifications: [{ id: 1 }], lastUpdated: 1 };
          });
          await typeIn(page, 'placeholder_pat');
          s = await sugText(page);
          a.ok(!s.users.length && /No matching accounts\./.test(s.text), 'a notification-only placeholder doc is not offered: ' + JSON.stringify(s));
          // Weird input is not sent to Firestore
          const before = (await lookups(page)).length;
          await typeIn(page, 'a/b<script>');
          s = await sugText(page);
          a.ok(!s.users.length && /No matching accounts\./.test(s.text), 'invalid characters: no match');
          a.equal((await lookups(page)).length, before, 'invalid characters are never sent to Firestore');
        } finally {
          await teardown(page);
        }
      }
    },
    {
      name: 'Blocked search: a Firestore lookup failure shows an honest message, no fake match, no crash; retyping tries again',
      accounts: ['personal'],
      covers: ['listener:#ac-blocked-search:input'],
      async run({ page, h, a }) {
        const errors = [];
        const onErr = (e) => errors.push(String(e && e.message || e));
        page.on('pageerror', onErr);
        try {
          const me = await setup(page);
          await openAcYourAccount(page, h);
          await page.evaluate(() => { window.__t137.mode.error = true; });
          await typeIn(page, B);
          let s = await sugText(page);
          a.ok(s.shown && !s.users.length && /Couldn't search accounts right now/.test(s.text), 'failure message shown: ' + JSON.stringify(s));
          a.ok(!(await page.evaluate((B) => isBlocked(B), B)), 'nothing blocked by a failed lookup');
          const n1 = (await lookups(page)).length;
          await page.waitForTimeout(400);
          a.equal((await lookups(page)).length, n1, 'a failed lookup is not retried in a loop');
          // Network back: retype -> works
          await page.evaluate(() => { window.__t137.mode.error = false; });
          await typeIn(page, '');
          await typeIn(page, B);
          s = await sugText(page);
          a.ok(s.users.includes(B), 'after the network is back, searching again finds B: ' + JSON.stringify(s));
          // Offline (Firebase not ready): honest message, and blocking says it failed
          await typeIn(page, '');
          await page.evaluate(() => { window.firebaseReady = false; });
          await typeIn(page, B);
          s = await sugText(page);
          a.ok(!s.users.length && /Couldn't search accounts right now/.test(s.text), 'offline: honest message: ' + JSON.stringify(s));
          await page.evaluate(() => { window.firebaseReady = true; });
          a.equal(errors.length, 0, 'no uncaught page errors: ' + JSON.stringify(errors));
        } finally {
          page.off('pageerror', onErr);
          await teardown(page);
        }
      }
    },
    {
      name: 'Blocked search: a slow lookup never overwrites newer or cleared input',
      accounts: ['personal'],
      covers: ['listener:#ac-blocked-search:input'],
      async run({ page, h, a }) {
        try {
          const me = await setup(page);
          await openAcYourAccount(page, h);
          // Hold the lookup for B, then clear the box before it answers.
          await page.evaluate((B) => { window.__t137.mode.hold = { ['users/' + B]: true }; }, B);
          await page.fill('#ac-blocked-search', B);
          a.ok(await waitFor(page, () => window.__t137.held, null), 'the lookup for B is in flight');
          await page.fill('#ac-blocked-search', '');
          await page.evaluate((B) => { const rel = window.__t137.mode.hold['users/' + B]; if (typeof rel === 'function') rel(); }, B);
          await page.waitForTimeout(300);
          let s = await sugText(page);
          a.ok(!s.shown && !s.users.length, 'cleared input: late answer paints nothing: ' + JSON.stringify(s));
          // Hold again, type something else, then release the old one.
          await page.evaluate((B) => { window.__t137.held = null; window.__t137.mode.hold = { ['users/' + B]: true }; }, B);
          await page.fill('#ac-blocked-search', B);
          a.ok(await waitFor(page, () => window.__t137.held, null), 'second lookup for B in flight');
          await page.fill('#ac-blocked-search', 'nobody_else_77');
          await page.evaluate((B) => { const rel = window.__t137.mode.hold['users/' + B]; if (typeof rel === 'function') rel(); }, B);
          await page.waitForTimeout(700);
          s = await sugText(page);
          a.ok(!s.users.includes(B) && /No matching accounts\./.test(s.text), 'newer input wins: the stale answer for B is ignored: ' + JSON.stringify(s));
        } finally {
          await teardown(page);
        }
      }
    },
    {
      name: 'Blocked search: a lookup that never answers turns into the honest failure message after 8 seconds (never stuck on Searching)',
      accounts: ['personal'],
      covers: ['listener:#ac-blocked-search:input'],
      async run({ page, h, a }) {
        try {
          await setup(page);
          await openAcYourAccount(page, h);
          await page.evaluate((B) => { window.__t137.mode.hold = { ['users/' + B]: true }; }, B);
          await page.fill('#ac-blocked-search', B);
          await page.waitForTimeout(700);
          let s = await sugText(page);
          a.ok(/Searching/.test(s.text) && !s.users.length, 'while waiting it says Searching: ' + JSON.stringify(s));
          await page.waitForTimeout(8200);
          s = await sugText(page);
          a.ok(/Couldn't search accounts right now/.test(s.text) && !s.users.length, 'after the timeout: honest failure message, no fake match: ' + JSON.stringify(s));
        } finally {
          await teardown(page);
        }
      }
    },
    {
      name: 'Blocked search: if blocking back fails the write is undone, an error toast shows, and the account is not listed as blocked',
      accounts: ['personal'],
      covers: ['listener:#ac-blocked-search:input'],
      async run({ page, h, a }) {
        try {
          const me = await setup(page);
          await openAcYourAccount(page, h);
          await page.evaluate(() => {
            const fb = window.firebase;
            const orig = fb.setDoc;
            fb.setDoc = function (r) {
              if (r && /^blocks\//.test(r.path)) { const e = new Error('Missing or insufficient permissions.'); e.code = 'permission-denied'; return Promise.reject(e); }
              return orig.apply(this, arguments);
            };
          });
          await typeIn(page, B);
          a.ok((await sugText(page)).users.includes(B), 'B is found');
          await page.click('#ac-blocked-suggestions .btn-privacy-suggest[data-user="' + B + '"]');
          a.ok(await waitFor(page, () => (window.__t137toasts || []).some((m) => /^Could not block @blkback_bea/.test(m)), null), 'error toast: ' + JSON.stringify(await page.evaluate(() => window.__t137toasts)));
          const st = await page.evaluate(({ me, B }) => ({
            blocked: isBlocked(B),
            store: ((window.__pfs.docs['blocks/' + me] || {}).users || []),
            toasts: (window.__t137toasts || []).slice(),
            listed: Array.from(document.querySelectorAll('#ac-blocked-users-list [data-user]')).map((e) => e.dataset.user)
          }), { me, B });
          a.ok(!st.blocked && !st.store.includes(B) && !st.listed.includes(B), 'B is not blocked, not stored, not listed: ' + JSON.stringify(st));
          a.ok(!st.toasts.some((m) => /^Blocked @blkback_bea/.test(m)), 'no false success toast: ' + JSON.stringify(st.toasts));
        } finally {
          await teardown(page);
        }
      }
    },
    {
      name: 'Muted search stays local-only (no Firestore lookup), as before',
      accounts: ['personal'],
      covers: ['listener:#ac-muted-search:input'],
      async run({ page, h, a }) {
        try {
          await setup(page);
          await openAcYourAccount(page, h);
          await page.click('#btn-ac-back');
          await page.waitForTimeout(100);
          await page.click('#btn-ac-tab-muted', { timeout: 4000 });
          await page.waitForTimeout(120);
          await page.fill('#ac-muted-search', B);
          await page.waitForTimeout(600);
          const r = await page.evaluate(() => ({ text: document.getElementById('ac-muted-suggestions').textContent, lookups: window.__t137.lookups.slice() }));
          a.ok(/No matching accounts\./.test(r.text) && !r.lookups.includes('users/' + B), 'muted search does not look anyone up: ' + JSON.stringify(r));
        } finally {
          await teardown(page);
        }
      }
    }
  ]
};
