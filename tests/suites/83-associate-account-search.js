'use strict';

/**
 * Associate an account: live user search (to-do #18, Bradley 2026-11-28).
 * "When you type a name you need to see who you're searching for and click the user and then invite them."
 *  - Typing shows matching accounts from the public users directory (avatar, public name / DBA, @username),
 *    matched the same way Explore account search matches.
 *  - Loading shows "Searching", a failed directory shows an honest error, no matches says so.
 *  - Invite goes only to an account the business tapped; no selection = no invite and no success toast.
 *  - "Association invite sent ... ✓" only after the notification write to Firestore succeeded; a failed write
 *    leaves no pending invite.
 *  - Self, personal sender, pending and already associated rules are unchanged; deactivated and blocked
 *    accounts are not listed.
 * Firestore is the in-page mock only. Nothing here touches production.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const DIR_USERS = [
  { username: 'ava_photo', fullName: 'Ava Stone', avatar: PNG, accountType: 'personal', bio: 'Film photos' },
  { username: 'brightlane_llc', fullName: 'Owner Legal Name', dbaName: 'Bright Lane Studio', avatar: '', accountType: 'business', bio: '' },
  { username: 'gone_ava', fullName: 'Ava Gone', avatar: PNG, accountType: 'personal', deactivated: true },
  { username: 'blocked_ava', fullName: 'Ava Blocked', avatar: PNG, accountType: 'personal' },
  { username: 'xss_user', fullName: '<img src=x onerror="window.__assocXss=1">Zed', avatar: '', accountType: 'personal' }
];

const COVERS = [
  'el:#ac-assoc-invite-picker',
  'el:#ac-assoc-selected-chip',
  'el:#ac-assoc-user-list',
  'el:#ac-associate-username-input',
  'el:#btn-ac-invite-associate',
  'el:#btn-ac-tab-associate',
  'el:#ac-view-associate',
  'listener:#btn-ac-invite-associate:click',
  'listener:#ac-associate-username-input:input',
  'listener:#ac-associate-username-input:focus',
  'listener:#ac-associate-username-input:keydown',
  'listener:#ac-assoc-user-list:click',
  'listener:#ac-assoc-selected-chip:click',
  'handler:inviteBusinessAssociate',
  'handler:handleAssociateInviteTap',
  'handler:filterAssociateInviteUsers',
  'handler:paintAssociateInviteList',
  'handler:searchAssociateInviteCandidates',
  'handler:lookupAssociateInviteUser',
  'handler:selectAssociateInviteUser',
  'handler:clearAssociateInviteUser',
  'handler:resetAssociateInvitePicker',
  'handler:associateDirectoryState',
  'handler:addNotificationForUser'
];

async function seedDirectory(page, users) {
  await page.evaluate((users) => {
    window.__assocPrevDir = window._exploreUserDir;
    window.__assocPrevFail = window._exploreUserDirLastFail;
    const map = new Map();
    const me = normalizeUsername(state.currentUser.username);
    map.set(me, { username: me, fullName: state.currentUser.fullName || me, dbaName: '', avatar: '', accountType: state.currentUser.accountType || 'personal', deactivated: false, likedPostIds: [], likedNoteIds: [], deletedNoteIds: new Set(), following: [], followersCount: 0, followingCount: 0, lastUpdated: 0 });
    users.forEach((u) => map.set(u.username, Object.assign({ dbaName: '', bio: '', category: '', deactivated: false, likedPostIds: [], likedNoteIds: [], deletedNoteIds: new Set(), following: [], followersCount: 0, followingCount: 0, lastUpdated: 0 }, u)));
    window._exploreUserDir = { at: Date.now(), users: map, notes: [], likesByPost: new Map(), likesByNote: new Map() };
    window._exploreUserDirLastFail = 0;
    window._exploreUserDirPromise = null;
  }, users || DIR_USERS);
}

async function restore(page) {
  await page.evaluate(() => {
    try { if (typeof resetAssociateInvitePicker === 'function') resetAssociateInvitePicker(); } catch (e) {}
    if (window.__assocPrevDir !== undefined) window._exploreUserDir = window.__assocPrevDir;
    window._exploreUserDirLastFail = window.__assocPrevFail || 0;
    window._exploreUserDirWaitingForFirebase = null;
    window.__assocPrevDir = undefined;
    window._assocInviteBusy = false;
    ['ava_photo', 'brightlane_llc', 'xss_user', 'gone_ava', 'blocked_ava'].forEach((u) => { try { localStorage.removeItem('pixly_notifications_' + u); } catch (e) {} });
    ASSOC_SEARCH_WAIT_MS = 15000;
    try { unblockUser && unblockUser('blocked_ava'); } catch (e) {}
    const me = normalizeUsername(state.currentUser.username);
    try { saveBusinessAssociatesList(me, (getBusinessAssociatesList(me) || []).filter((g) => !/^(ava_photo|brightlane_llc|xss_user|gone_ava|blocked_ava)$/.test(g.username))); } catch (e) {}
    if (window.__t83orig) { window.showToast = window.__t83orig; try { showToast = window.__t83orig; } catch (e) {} window.__t83orig = null; }
    if (typeof closeAccountCenterModal === 'function') { try { closeAccountCenterModal(); } catch (e) {} }
  });
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
}

async function captureToasts(page) {
  await page.evaluate(() => {
    window.__t83 = [];
    if (!window.__t83orig) window.__t83orig = window.showToast;
    const orig = window.__t83orig;
    window.showToast = function (m) { window.__t83.push(String(m || '')); try { return orig && orig.apply(this, arguments); } catch (e) {} };
    try { showToast = window.showToast; } catch (e) {}
  });
  return () => page.evaluate(() => (window.__t83 || []).slice());
}

async function openAssociate(page, h) {
  await h.openOwnerMenu(page);
  await page.evaluate(() => {
    if (typeof toggleDrawerSettingsInfo === 'function') toggleDrawerSettingsInfo();
    if (typeof handleDrawerAccountCenterClick === 'function') handleDrawerAccountCenterClick();
    else if (typeof openAccountCenterModal === 'function') openAccountCenterModal();
  });
  await page.waitForTimeout(250);
  await page.click('#btn-ac-open-your-account');
  await page.waitForTimeout(150);
  await page.click('#btn-ac-tab-associate');
  await page.waitForTimeout(150);
}

async function typeQuery(page, q) {
  await page.fill('#ac-associate-username-input', '');
  await page.type('#ac-associate-username-input', q, { delay: 15 });
  await page.waitForTimeout(320);
}

function listState(page) {
  return page.evaluate(() => {
    const list = document.getElementById('ac-assoc-user-list');
    const rows = Array.from(document.querySelectorAll('#ac-assoc-user-list .ac-assoc-user-row')).map((r) => ({
      username: r.getAttribute('data-username'),
      name: ((r.querySelector('.ac-assoc-row-name') || {}).textContent || ''),
      handle: ((r.querySelector('.ac-assoc-row-handle') || {}).textContent || ''),
      avatar: ((r.querySelector('img.ac-assoc-row-avatar') || {}).getAttribute ? r.querySelector('img.ac-assoc-row-avatar').getAttribute('src') : ''),
      imgs: r.querySelectorAll('img').length
    }));
    return {
      shown: !!(list && !list.classList.contains('hidden')),
      state: list ? list.getAttribute('data-state') : null,
      text: (list && list.innerText) || '',
      rows
    };
  });
}

function storeState(page, target) {
  return page.evaluate((target) => {
    const me = normalizeUsername(state.currentUser.username);
    const docs = (window.__pfs && window.__pfs.docs) || {};
    const d = docs['users/' + target] || {};
    const notifs = (Array.isArray(d.notifications) ? d.notifications : []).filter((n) => n && n.type === 'business_associate_invite' && n.fromUser === me);
    const list = getBusinessAssociatesList(me) || [];
    return {
      notifCount: notifs.length,
      pending: list.some((g) => g && g.username === target && g.status === 'pending'),
      notifWrites: ((window.__pfs && window.__pfs.writes) || []).filter((w) => w.path === 'users/' + target && w.data && w.data.notifications).length
    };
  }, target);
}

module.exports = {
  name: 'Associate an account: live user search',
  tests: [
    {
      name: 'Success: typing shows matching accounts with avatar, public name / DBA and @username (username, name and DBA matches)',
      accounts: ['business'],
      covers: COVERS,
      async run({ page, h, a }) {
        await seedDirectory(page);
        try {
          await openAssociate(page, h);
          a.ok(await h.isVisible(page, '#ac-associate-username-input'), 'Search box is shown');
          const ph = await page.getAttribute('#ac-associate-username-input', 'placeholder');
          a.ok(/search/i.test(ph) && /@username/i.test(ph), 'Placeholder says to search a name or @username: ' + ph);
          let s = await listState(page);
          a.ok(!s.shown, 'Empty box: no dropdown');

          await typeQuery(page, 'ava');
          s = await listState(page);
          const ava = s.rows.find((r) => r.username === 'ava_photo');
          a.ok(s.shown && s.state === 'results', 'Typing a name opens the dropdown: ' + JSON.stringify(s));
          a.ok(ava && ava.name === 'Ava Stone' && ava.handle === '@ava_photo', 'Row shows display name and @username');
          a.ok(ava && ava.avatar === PNG, 'Row shows the real avatar');
          a.ok(!s.rows.some((r) => r.username === 'gone_ava'), 'Deactivated account is not listed');

          await typeQuery(page, '@brigh');
          s = await listState(page);
          const bl = s.rows.find((r) => r.username === 'brightlane_llc');
          a.ok(bl && bl.name === 'Bright Lane Studio', 'Partial @username matches and a business shows its DBA, not its legal name: ' + JSON.stringify(s.rows));
          const placeholder = await page.evaluate(() => NEUTRAL_BLANK_AVATAR);
          a.ok(bl && bl.avatar === placeholder, 'No photo: the neutral placeholder is shown for display');
          const stored = await page.evaluate(() => window._exploreUserDir.users.get('brightlane_llc').avatar);
          a.equal(stored, '', 'The placeholder is display-only and never written into the account record');

          await typeQuery(page, 'lane studio');
          s = await listState(page);
          a.ok(s.rows.some((r) => r.username === 'brightlane_llc'), 'DBA words match');

          await typeQuery(page, 'stone');
          s = await listState(page);
          a.ok(s.rows.some((r) => r.username === 'ava_photo'), 'Display name matches');

          const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
          await typeQuery(page, me);
          s = await listState(page);
          a.ok(!s.rows.some((r) => r.username === me), 'The business itself is not listed');

          await typeQuery(page, 'zed');
          s = await listState(page);
          const x = s.rows.find((r) => r.username === 'xss_user');
          const xss = await page.evaluate(() => window.__assocXss === 1);
          a.ok(x && x.name.includes('<img') && x.imgs === 1, 'HTML in a name is shown as text, not markup');
          a.ok(!xss, 'No script ran from a name');

          await page.fill('#ac-associate-username-input', '');
          await page.waitForTimeout(250);
          s = await listState(page);
          a.ok(!s.shown, 'Clearing the box hides the dropdown');
        } finally {
          await restore(page);
        }
      }
    },
    {
      name: 'Blocked accounts are not listed (same rule as Explore) and cannot be invited',
      accounts: ['business'],
      covers: ['handler:inviteBusinessAssociate', 'handler:searchAssociateInviteCandidates'],
      async run({ page, h, a }) {
        await seedDirectory(page);
        await page.evaluate(() => { if (typeof blockUser === 'function') blockUser('blocked_ava'); });
        const t = await captureToasts(page);
        try {
          const hidden = await page.evaluate(() => shouldHideAuthorEverywhere('blocked_ava'));
          a.ok(hidden, 'Test setup: blocked_ava is blocked');
          await openAssociate(page, h);
          await typeQuery(page, 'ava');
          const s = await listState(page);
          a.ok(s.rows.some((r) => r.username === 'ava_photo'), 'Other matches still show');
          a.ok(!s.rows.some((r) => r.username === 'blocked_ava'), 'A blocked account is not listed');
          await page.evaluate(installPixlyMockFirestore, {});
          const r1 = await page.evaluate(() => inviteBusinessAssociate('blocked_ava'));
          const r2 = await page.evaluate(() => inviteBusinessAssociate('gone_ava'));
          const msgs = await t();
          const st1 = await storeState(page, 'blocked_ava');
          const st2 = await storeState(page, 'gone_ava');
          a.ok(r1 === false && r2 === false, 'Invite to a blocked or deactivated account is refused');
          a.ok(msgs.filter((m) => /was not found/i.test(m)).length === 2, 'Clear message: ' + JSON.stringify(msgs));
          a.ok(!msgs.some((m) => /invite sent/i.test(m)), 'No success toast');
          a.ok(st1.notifWrites === 0 && st2.notifWrites === 0 && !st1.pending && !st2.pending, 'Nothing written and nothing pending');
        } finally {
          await restore(page);
        }
      }
    },
    {
      name: 'Failure: no matches shows an honest empty state',
      accounts: ['business'],
      covers: ['handler:paintAssociateInviteList'],
      async run({ page, h, a }) {
        await seedDirectory(page);
        try {
          await openAssociate(page, h);
          await typeQuery(page, 'qqqnobodyhere');
          const s = await listState(page);
          a.ok(s.shown && s.state === 'empty' && /No accounts found matching "qqqnobodyhere"/.test(s.text), 'Empty state names the search: ' + JSON.stringify(s));
          a.equal(s.rows.length, 0, 'No rows');
        } finally {
          await restore(page);
        }
      }
    },
    {
      name: 'Directory still loading: shows Searching (not "no results"), Invite refuses, then results appear when it loads',
      accounts: ['business'],
      covers: ['handler:associateDirectoryState', 'handler:filterAssociateInviteUsers'],
      async run({ page, h, a }) {
        await seedDirectory(page);
        const t = await captureToasts(page);
        try {
          await openAssociate(page, h);
          await page.evaluate(() => {
            window.__assocHeldDir = window._exploreUserDir;
            window._exploreUserDir = null;
            window._exploreUserDirLastFail = 0;
            window._exploreUserDirWaitingForFirebase = true; // do not queue a real load
          });
          await typeQuery(page, 'ava');
          let s = await listState(page);
          a.ok(s.shown && s.state === 'loading' && /Searching accounts/.test(s.text), 'Loading shows Searching: ' + JSON.stringify(s));
          a.ok(!/No accounts found/.test(s.text), 'Loading never claims there are no accounts');
          await page.evaluate(installPixlyMockFirestore, {});
          await page.evaluate(() => { window._exploreUserDirWaitingForFirebase = true; window.firebaseReady = false; });
          const r = await page.evaluate(() => inviteBusinessAssociate('ava_photo'));
          const st = await storeState(page, 'ava_photo');
          let msgs = await t();
          a.ok(r === false && msgs.some((m) => /still loading accounts/i.test(m)), 'Invite while loading is refused with a clear message: ' + JSON.stringify(msgs));
          a.ok(!st.pending && st.notifWrites === 0, 'No invite written or pending while loading');
          await page.evaluate(() => { window.__assocHeldDir.at = Date.now(); window._exploreUserDir = window.__assocHeldDir; });
          await page.waitForTimeout(900);
          s = await listState(page);
          a.ok(s.state === 'results' && s.rows.some((r) => r.username === 'ava_photo'), 'Results replace Searching once the directory arrives: ' + JSON.stringify(s));
        } finally {
          await restore(page);
        }
      }
    },
    {
      name: 'Failure: directory load error shows an honest error; Invite cannot succeed (also after the wait times out)',
      accounts: ['business'],
      covers: ['handler:associateDirectoryState', 'handler:handleAssociateInviteTap', 'listener:#btn-ac-invite-associate:click'],
      async run({ page, h, a }) {
        await seedDirectory(page);
        const t = await captureToasts(page);
        try {
          await openAssociate(page, h);
          await page.evaluate(installPixlyMockFirestore, {});
          await page.evaluate(() => {
            window.firebaseReady = false; // directory cannot reload
            window._exploreUserDir = null;
            window._exploreUserDirLastFail = Date.now();
          });
          await typeQuery(page, 'ava');
          let s = await listState(page);
          a.ok(s.shown && s.state === 'error' && /Could not load accounts/.test(s.text), 'Error state is honest: ' + JSON.stringify(s));
          a.ok(!/No accounts found/.test(s.text), 'An error is not shown as "no accounts"');
          await page.click('#btn-ac-invite-associate');
          await page.waitForTimeout(200);
          const r = await page.evaluate(() => inviteBusinessAssociate('ava_photo'));
          const msgs = await t();
          const st = await storeState(page, 'ava_photo');
          a.ok(r === false, 'Invite does not succeed while the directory failed');
          a.ok(msgs.filter((m) => /could not load accounts, so no invite was sent/i.test(m)).length === 2, 'Invite tap and direct invite both explain nothing was sent: ' + JSON.stringify(msgs));
          a.ok(!msgs.some((m) => /invite sent/i.test(m)), 'No success toast');
          a.ok(!st.pending && st.notifWrites === 0, 'Nothing pending, nothing written');

          // Firebase never arrives: after the wait the "Searching" turns into an error instead of spinning forever.
          await page.evaluate(() => {
            window._exploreUserDirLastFail = 0;
            window._exploreUserDirWaitingForFirebase = true;
            ASSOC_SEARCH_WAIT_MS = 400;
          });
          await typeQuery(page, 'avaa');
          s = await listState(page);
          a.ok(s.state === 'loading', 'First shows Searching');
          await page.waitForTimeout(1400);
          s = await listState(page);
          a.ok(s.state === 'error' && /Could not load accounts/.test(s.text), 'After the wait it says it could not load: ' + JSON.stringify(s));
        } finally {
          await restore(page);
        }
      }
    },
    {
      name: 'Success: tap a row to select it (chip with avatar, name, @username), tap Invite, the invite reaches that account',
      accounts: ['business'],
      covers: COVERS,
      async run({ page, h, a }) {
        await seedDirectory(page);
        const t = await captureToasts(page);
        try {
          await page.evaluate(installPixlyMockFirestore, { 'users/ava_photo': { username: 'ava_photo', notifications: [] } });
          await openAssociate(page, h);
          await typeQuery(page, 'ava');
          await page.click('#ac-assoc-user-list .ac-assoc-user-row[data-username="ava_photo"]');
          await page.waitForTimeout(120);
          const sel = await page.evaluate(() => {
            const chip = document.getElementById('ac-assoc-selected-chip');
            const inp = document.getElementById('ac-associate-username-input');
            const list = document.getElementById('ac-assoc-user-list');
            return {
              chipShown: !!(chip && !chip.classList.contains('hidden') && getComputedStyle(chip).display !== 'none'),
              name: ((chip && chip.querySelector('.ac-assoc-chip-name')) || {}).textContent || '',
              handle: ((chip && chip.querySelector('.ac-assoc-chip-handle')) || {}).textContent || '',
              avatar: ((chip && chip.querySelector('img')) || { getAttribute: () => '' }).getAttribute('src'),
              inputHidden: !!(inp && inp.classList.contains('hidden')),
              listHidden: !!(list && list.classList.contains('hidden')),
              picked: window._assocInviteSelected && window._assocInviteSelected.username
            };
          });
          a.ok(sel.chipShown && sel.name === 'Ava Stone' && sel.handle === '@ava_photo' && sel.avatar === PNG, 'Selected account is obvious: ' + JSON.stringify(sel));
          a.ok(sel.inputHidden && sel.listHidden && sel.picked === 'ava_photo', 'Dropdown closes and the pick is held');

          // Clear (X) restores the search box; pick again with the keyboard (Enter picks the top row).
          await page.click('#btn-ac-assoc-clear-pick');
          await page.waitForTimeout(80);
          const cleared = await page.evaluate(() => ({ picked: window._assocInviteSelected, inputShown: !document.getElementById('ac-associate-username-input').classList.contains('hidden') }));
          a.ok(!cleared.picked && cleared.inputShown, 'Clear removes the pick and shows the search box');
          await typeQuery(page, 'ava_ph');
          await page.press('#ac-associate-username-input', 'Enter');
          await page.waitForTimeout(80);
          const picked2 = await page.evaluate(() => window._assocInviteSelected && window._assocInviteSelected.username);
          a.equal(picked2, 'ava_photo', 'Enter picks the top match');

          await page.click('#btn-ac-invite-associate');
          await page.click('#btn-ac-invite-associate').catch(() => {}); // a double tap must not send twice
          await page.waitForTimeout(400);
          const st = await storeState(page, 'ava_photo');
          const msgs = await t();
          a.equal(st.notifCount, 1, 'Exactly one invite notification is written to @ava_photo');
          a.ok(st.pending, 'A pending invite is listed after the write succeeded');
          a.equal(msgs.filter((m) => m.includes('Association invite sent to @ava_photo')).length, 1, 'One success toast: ' + JSON.stringify(msgs));
          const after = await page.evaluate(() => ({
            picked: window._assocInviteSelected,
            inp: document.getElementById('ac-associate-username-input').value,
            listText: (document.getElementById('ac-associates-list') || {}).innerText || ''
          }));
          a.ok(!after.picked && after.inp === '', 'Picker resets after a successful invite');
          a.ok(/@ava_photo/.test(after.listText), 'The invite shows under Associated accounts');
        } finally {
          await restore(page);
        }
      }
    },
    {
      name: 'Failure: Invite with an empty box or typed text that was not tapped sends nothing and shows no success',
      accounts: ['business'],
      covers: ['listener:#btn-ac-invite-associate:click', 'handler:handleAssociateInviteTap'],
      async run({ page, h, a }) {
        await seedDirectory(page);
        const t = await captureToasts(page);
        try {
          await page.evaluate(installPixlyMockFirestore, {});
          await openAssociate(page, h);
          await page.click('#btn-ac-invite-associate');
          await page.waitForTimeout(150);
          await typeQuery(page, 'ava_photo');
          await page.click('#ac-view-associate', { position: { x: 5, y: 5 } }).catch(() => {});
          await page.click('#btn-ac-invite-associate');
          await page.waitForTimeout(200);
          const msgs = await t();
          const st = await storeState(page, 'ava_photo');
          a.ok(msgs.filter((m) => /tap the account you want to invite/i.test(m)).length >= 2, 'Clear message both times: ' + JSON.stringify(msgs));
          a.ok(!msgs.some((m) => /invite sent/i.test(m)), 'No success toast');
          a.ok(!st.pending && st.notifWrites === 0, 'Typed text alone sends nothing');
        } finally {
          await restore(page);
        }
      }
    },
    {
      name: 'Failure: if the notification write fails there is no success toast and no pending invite left behind',
      accounts: ['business'],
      covers: ['handler:addNotificationForUser', 'handler:inviteBusinessAssociate'],
      async run({ page, h, a }) {
        await seedDirectory(page);
        const t = await captureToasts(page);
        try {
          await page.evaluate(installPixlyMockFirestore, {});
          await page.evaluate(() => { window.__pfs.failWrites = true; localStorage.removeItem('pixly_notifications_ava_photo'); });
          await openAssociate(page, h);
          await typeQuery(page, 'ava');
          await page.click('#ac-assoc-user-list .ac-assoc-user-row[data-username="ava_photo"]');
          await page.click('#btn-ac-invite-associate');
          await page.waitForTimeout(400);
          let msgs = await t();
          let st = await storeState(page, 'ava_photo');
          const ui = await page.evaluate(() => ({
            listText: (document.getElementById('ac-associates-list') || {}).innerText || '',
            picked: window._assocInviteSelected && window._assocInviteSelected.username,
            btnEnabled: !document.getElementById('btn-ac-invite-associate').disabled,
            localCopy: localStorage.getItem('pixly_notifications_ava_photo') || ''
          }));
          a.ok(msgs.some((m) => /invite not sent to @ava_photo/i.test(m)), 'Failure is reported: ' + JSON.stringify(msgs));
          a.ok(!msgs.some((m) => /invite sent/i.test(m)), 'No success toast');
          a.ok(!st.pending && !/@ava_photo/.test(ui.listText), 'No pending invite that looks sent');
          a.ok(!/business_associate_invite/.test(ui.localCopy), 'No local-only copy pretending the invite was delivered');
          a.ok(ui.picked === 'ava_photo' && ui.btnEnabled, 'The pick stays so they can try again, and Invite is usable again');

          // Retry after the connection recovers succeeds.
          await page.evaluate(() => { window.__pfs.failWrites = false; });
          await page.click('#btn-ac-invite-associate');
          await page.waitForTimeout(400);
          msgs = await t();
          st = await storeState(page, 'ava_photo');
          a.ok(st.notifCount === 1 && st.pending, 'Retry delivers the invite');
          a.ok(msgs.some((m) => m.includes('Association invite sent to @ava_photo')), 'Success toast only after the write');

          // Firebase not connected at all: also not sent (no local-only fallback for this invite).
          await uninstallMock(page);
          await page.evaluate(() => {
            const me = normalizeUsername(state.currentUser.username);
            saveBusinessAssociatesList(me, getBusinessAssociatesList(me).filter((g) => g.username !== 'brightlane_llc'));
          });
          const r = await page.evaluate(() => inviteBusinessAssociate('brightlane_llc'));
          msgs = await t();
          const pendingBl = await page.evaluate(() => getBusinessAssociatesList(normalizeUsername(state.currentUser.username)).some((g) => g.username === 'brightlane_llc'));
          a.ok(r === false && !pendingBl, 'Offline: not sent and not pending');
          a.ok(msgs.some((m) => /invite not sent to @brightlane_llc/i.test(m)) && !msgs.some((m) => /invite sent to @brightlane_llc/i.test(m)), 'Offline: failure message, no success');

          // Other callers keep the old non-strict behavior.
          const legacy = await page.evaluate(async () => {
            const v = await addNotificationForUser('someone_else_83', { id: 1, type: 'like', fromUser: 'x', timestamp: Date.now() });
            const local = localStorage.getItem('pixly_notifications_someone_else_83') || '';
            localStorage.removeItem('pixly_notifications_someone_else_83');
            return { v: v === undefined ? 'undefined' : v, local: /"like"/.test(local) };
          });
          a.ok(legacy.v === 'undefined' && legacy.local, 'Non-strict callers are unchanged');
        } finally {
          await restore(page);
        }
      }
    },
    {
      name: 'Unchanged rules: personal cannot invite; self, already pending and already associated are blocked with the same messages',
      accounts: ['business', 'personal'],
      covers: ['handler:inviteBusinessAssociate'],
      async run({ page, h, a, account }) {
        await seedDirectory(page);
        const t = await captureToasts(page);
        try {
          await page.evaluate(installPixlyMockFirestore, {});
          const isBiz = await page.evaluate(() => isBusinessAccount(state.currentUser));
          if (!isBiz) {
            const r = await page.evaluate(() => inviteBusinessAssociate('ava_photo'));
            const msgs = await t();
            const st = await storeState(page, 'ava_photo');
            a.ok(r === false && msgs.some((m) => /only a business/i.test(m)), 'Personal sender is refused');
            a.ok(st.notifWrites === 0, 'Nothing written');
            return;
          }
          const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
          await page.evaluate((me) => {
            saveBusinessAssociatesList(me, [
              { username: 'ava_photo', status: 'pending', invitedAt: Date.now() },
              { username: 'brightlane_llc', status: 'accepted', invitedAt: Date.now() }
            ]);
          }, me);
          const r = await page.evaluate((me) => Promise.all([inviteBusinessAssociate(me), inviteBusinessAssociate('ava_photo'), inviteBusinessAssociate('brightlane_llc')]), me);
          const msgs = await t();
          const st1 = await storeState(page, 'ava_photo');
          const st2 = await storeState(page, 'brightlane_llc');
          a.ok(r.every((x) => x === false), 'All three refused');
          a.ok(msgs.includes('You cannot associate your business with itself'), 'Self message unchanged');
          a.ok(msgs.includes('Invite already pending for @ava_photo'), 'Pending message unchanged');
          a.ok(msgs.includes('@brightlane_llc is already associated'), 'Associated message unchanged');
          a.ok(st1.notifWrites === 0 && st2.notifWrites === 0, 'Nothing written');
          a.ok(!msgs.some((m) => /invite sent/i.test(m)), 'No success toast');
        } finally {
          await page.evaluate(() => { if (!isBusinessAccount(state.currentUser)) return; const me = normalizeUsername(state.currentUser.username); try { saveBusinessAssociatesList(me, []); } catch (e) {} });
          await restore(page);
        }
      }
    },
    {
      name: 'Phone widths 375 and 390: dropdown is inside the screen, not clipped, and rows are tappable',
      accounts: ['business'],
      covers: ['el:#ac-assoc-user-list', 'listener:#ac-assoc-user-list:click'],
      async run({ page, h, a }) {
        const prevVp = page.viewportSize();
        await seedDirectory(page);
        try {
          for (const width of [375, 390]) {
            await page.setViewportSize({ width, height: 740 });
            await page.waitForTimeout(150);
            await openAssociate(page, h);
            await typeQuery(page, 'a');
            const geo = await page.evaluate(() => {
              const list = document.getElementById('ac-assoc-user-list');
              const row = list.querySelector('.ac-assoc-user-row');
              row.scrollIntoView({ block: 'nearest' });
              const lr = list.getBoundingClientRect();
              const rr = row.getBoundingClientRect();
              const hit = document.elementFromPoint(rr.left + rr.width / 2, rr.top + rr.height / 2);
              return { left: lr.left, right: lr.right, vw: window.innerWidth, rowH: rr.height, rowTop: rr.top, rowBottom: rr.bottom, vh: window.innerHeight, hitIsRow: !!(hit && hit.closest && hit.closest('.ac-assoc-user-row') === row), username: row.getAttribute('data-username') };
            });
            a.ok(geo.left >= 0 && geo.right <= geo.vw, width + 'px: dropdown fits the screen width: ' + JSON.stringify(geo));
            a.ok(geo.rowTop >= 0 && geo.rowBottom <= geo.vh && geo.hitIsRow, width + 'px: first row is visible and not covered: ' + JSON.stringify(geo));
            a.ok(geo.rowH >= 40, width + 'px: rows are big enough to tap');
            await page.click('#ac-assoc-user-list .ac-assoc-user-row[data-username="' + geo.username + '"]');
            await page.waitForTimeout(80);
            const picked = await page.evaluate(() => window._assocInviteSelected && window._assocInviteSelected.username);
            a.equal(picked, geo.username, width + 'px: tapping a row selects it');
            await page.evaluate(() => { resetAssociateInvitePicker(); closeAccountCenterModal(); });
          }
        } finally {
          if (prevVp) await page.setViewportSize(prevVp);
          await restore(page);
        }
      }
    }
  ]
};

async function uninstallMock(page) {
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
}
