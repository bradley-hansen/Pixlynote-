'use strict';

/**
 * Associate invite: Accept / Decline on the notification updates THAT notification to Accepted / Declined and
 * persists it on the account's notifications (users/{me}.notifications), like the Privileged Access invite.
 *  - The account's live notifications listener replaces state.notifications with fresh objects when the account's own
 *    doc changes; the change must land on the current list and in the cloud, so a refresh still shows Accepted.
 *  - The button's index is a display index (a connect-request row or a hidden author shifts it); the handler must act
 *    on the invite that was tapped, never on another notification.
 *  - One strict write: if it fails, nothing shows Accepted / Declined, the association is not saved and the business
 *    is not notified.
 * Firestore is the in-page mock only, installed per test and removed in finally.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const BIZ = 'harbor_coffee_93';
const OTHER = 'other_liker_93';
const COVERS = ['handler:respondToBusinessAssociateInvite', 'handler:associateInviteActionsHtml', 'el:#notifications-list'];

function invite(id) {
  return { id: id || 93001, type: 'business_associate_invite', status: 'pending', fromUser: BIZ, fromAvatar: '', fromFullName: 'Harbor Coffee 93',
    text: 'invited you to associate with their business.', time: '17h ago', timestamp: Date.now() - 17 * 3600 * 1000, read: false };
}
function like() {
  return { id: 93002, type: 'like', fromUser: OTHER, fromFullName: 'Other Liker', text: 'liked your post.', time: 'Just now', timestamp: Date.now() - 1000, read: false };
}

// Seed the account's cloud doc, mirror it locally, attach the app's own per-account notifications listener.
async function setup(page, { notifs, connectRequest }) {
  const me0 = await page.evaluate(() => normalizeUsername(state.currentUser.username));
  await page.evaluate(installPixlyMockFirestore, { ['users/' + me0]: { username: me0, notifications: JSON.parse(JSON.stringify(notifs)) } });
  return page.evaluate(({ notifs, connectRequest, biz }) => {
    const me = normalizeUsername(state.currentUser.username);
    window.__t93 = { me, prevAssoc: state.currentUser.associatedBusiness || null, prevNotifs: state.notifications, prevCr: window._incomingConnectRequests, toasts: [], origToast: window.showToast };
    window.showToast = function (m) { window.__t93.toasts.push(String(m || '')); };
    state.currentUser.associatedBusiness = null;
    try { localStorage.removeItem('pixly_associated_business_' + me); } catch (e) {}
    try { localStorage.removeItem('pixly_business_associates_' + biz); } catch (e) {}
    state.notifications = JSON.parse(JSON.stringify(notifs));
    window.__pfs.syncSnapshots = true; // real Firestore timing: own-write snapshot arrives before setDoc resolves
    if (connectRequest) {
      window._incomingConnectRequests = { owner: privacyViewer(), list: [{ username: 'cr_user_93', fullName: 'CR User', avatar: '', requestedAt: Date.now() }] };
    }
    let realListener = false;
    if (typeof window.attachAccountNotificationsListener === 'function') {
      window._notifUnsubMap = window._notifUnsubMap || {};
      window.__t93.prevUnsub = window._notifUnsubMap[me];
      delete window._notifUnsubMap[me];
      window.attachAccountNotificationsListener(me);
      realListener = !!window._notifUnsubMap[me];
    }
    return { me, realListener };
  }, { notifs, connectRequest: !!connectRequest, biz: BIZ });
}
async function teardown(page) {
  await page.evaluate(() => {
    const t = window.__t93; if (!t) return;
    try { if (window._notifUnsubMap && window._notifUnsubMap[t.me]) { window._notifUnsubMap[t.me](); delete window._notifUnsubMap[t.me]; } } catch (e) {}
    if (t.prevUnsub) window._notifUnsubMap[t.me] = t.prevUnsub;
    window.showToast = t.origToast;
    window._incomingConnectRequests = t.prevCr;
    if (typeof saveAssociatedBusiness === 'function') saveAssociatedBusiness(t.me, null);
    state.currentUser.associatedBusiness = t.prevAssoc;
    try { localStorage.removeItem('pixly_associated_business_' + t.me); } catch (e) {}
    state.notifications = [];
    try { localStorage.setItem('pixly_notifications_' + t.me, '[]'); } catch (e) {}
    window._assocRespondBusy = false;
    window.__t93 = null;
  }).catch(() => {});
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
  await page.evaluate(() => { try { renderNotifications(true); } catch (e) {} }).catch(() => {});
}
// Render the panel and tap the invite's button (the real button, with its real data-idx).
async function tap(page, which) {
  await page.waitForTimeout(60); // the listener's first snapshot
  const r = await page.evaluate((which) => {
    renderNotifications(true);
    const btn = document.querySelector('#notifications-list .notif-assoc-' + which);
    if (!btn) return { clicked: false };
    btn.click();
    return { clicked: true, idx: btn.getAttribute('data-idx') };
  }, which);
  await page.waitForTimeout(700); // writes, the snapshot they trigger, and the save queue
  return r;
}
async function read(page) {
  return page.evaluate(({ biz, other }) => {
    const me = window.__t93.me;
    const cloud = (window.__pfs.docs['users/' + me] || {});
    const cloudInv = (cloud.notifications || []).find((n) => n && n.type === 'business_associate_invite') || null;
    const cloudLike = (cloud.notifications || []).find((n) => n && n.type === 'like') || null;
    const liveInv = (state.notifications || []).find((n) => n && n.type === 'business_associate_invite') || null;
    renderNotifications(true);
    const row = Array.from(document.querySelectorAll('#notifications-list .notif-item')).find((el) => /associate with/.test(el.innerText)) || null;
    const bizDoc = window.__pfs.docs['users/' + biz] || {};
    // A refresh: the app loads the account's notifications from the cloud doc.
    const saved = state.notifications;
    state.notifications = JSON.parse(JSON.stringify(cloud.notifications || []));
    renderNotifications(true);
    const rowAfterRefresh = Array.from(document.querySelectorAll('#notifications-list .notif-item')).find((el) => /associate with/.test(el.innerText)) || null;
    const refresh = rowAfterRefresh ? { text: rowAfterRefresh.innerText.replace(/\s+/g, ' ').trim(), buttons: rowAfterRefresh.querySelectorAll('.notif-assoc-accept, .notif-assoc-decline').length } : null;
    state.notifications = saved;
    renderNotifications(true);
    return {
      cloudStatus: cloudInv && cloudInv.status, cloudRead: cloudInv && cloudInv.read,
      cloudLikeStatus: cloudLike ? (cloudLike.status || '') : null,
      liveStatus: liveInv && liveInv.status, liveRead: liveInv && liveInv.read,
      rowText: row ? row.innerText.replace(/\s+/g, ' ').trim() : '',
      rowButtons: row ? row.querySelectorAll('.notif-assoc-accept, .notif-assoc-decline').length : -1,
      rowLabel: row ? ((row.querySelector('.notif-assoc-resolved') || {}).textContent || '') : '',
      cloudAssoc: (cloud.associatedBusiness && cloud.associatedBusiness.username) || '',
      localAssoc: ((typeof getAssociatedBusiness === 'function' ? getAssociatedBusiness(me) : null) || {}).username || '',
      bizAccepted: (bizDoc.notifications || []).filter((n) => n && n.type === 'business_associate_accepted').length,
      bizList: (bizDoc.businessAssociates || []).map((g) => g.username + ':' + g.status),
      refresh,
      toasts: window.__t93.toasts.slice()
    };
  }, { biz: BIZ, other: OTHER });
}

module.exports = {
  name: 'Associate invite status persists',
  tests: [
    {
      name: 'Accept on the notification shows Accepted right away and persists it (live listener attached); a refresh still shows Accepted; the business is notified once',
      accounts: ['personal', 'business'],
      covers: COVERS,
      async run({ page, a }) {
        try {
          const s = await setup(page, { notifs: [invite()] });
          a.ok(s.realListener, 'the app\'s own per-account notifications listener is attached');
          const t = await tap(page, 'accept');
          a.ok(t.clicked, 'Accept button was on the invite');
          const r = await read(page);
          a.equal(r.cloudStatus, 'accepted', 'cloud invite row is accepted');
          a.equal(r.cloudRead, true, 'cloud invite row is read (no unread dot)');
          a.equal(r.liveStatus, 'accepted', 'the current list shows accepted');
          a.equal(r.rowButtons, 0, 'no Accept / Decline on the row');
          a.equal(r.rowLabel, 'Accepted', 'row says Accepted');
          a.ok(/You accepted the invitation to associate with @harbor_coffee_93/.test(r.rowText), 'row text: ' + r.rowText);
          a.ok(r.refresh && r.refresh.buttons === 0 && /Accepted/.test(r.refresh.text), 'after a refresh the row still says Accepted: ' + JSON.stringify(r.refresh));
          a.equal(r.cloudAssoc, BIZ, 'association saved in the cloud'); a.equal(r.localAssoc, BIZ, 'association shown locally');
          a.equal(r.bizAccepted, 1, 'business notified exactly once');
          a.ok(r.bizList.includes(s.me + ':accepted'), 'business list shows accepted: ' + JSON.stringify(r.bizList));
          a.ok(r.toasts.some((m) => /now associated with @harbor_coffee_93/.test(m)), 'success toast: ' + JSON.stringify(r.toasts));
        } finally { await teardown(page); }
      }
    },
    {
      name: 'Decline on the notification shows Declined right away and persists it; no association; a refresh still shows Declined',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a }) {
        try {
          await setup(page, { notifs: [invite()] });
          const t = await tap(page, 'decline');
          a.ok(t.clicked, 'Decline button was on the invite');
          const r = await read(page);
          a.equal(r.cloudStatus, 'declined', 'cloud invite row is declined'); a.equal(r.cloudRead, true, 'cloud row read');
          a.equal(r.rowButtons, 0, 'no Accept / Decline'); a.equal(r.rowLabel, 'Declined', 'row says Declined');
          a.ok(r.refresh && r.refresh.buttons === 0 && /Declined/.test(r.refresh.text), 'after a refresh: ' + JSON.stringify(r.refresh));
          a.equal(r.cloudAssoc, '', 'no association in the cloud'); a.equal(r.localAssoc, '', 'no association locally');
          a.equal(r.bizAccepted, 0, 'business not told it was accepted');
        } finally { await teardown(page); }
      }
    },
    {
      name: 'Accept acts on the tapped invite even when a connect-request row shifts the list (never on another notification)',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a }) {
        try {
          await setup(page, { notifs: [invite(), like()], connectRequest: true });
          const t = await tap(page, 'accept');
          a.ok(t.clicked && t.idx === '1', 'the invite is display row 1 behind the connect-request row: ' + JSON.stringify(t));
          const r = await read(page);
          a.equal(r.cloudAssoc, BIZ, 'associated with the business that sent the invite (not @' + OTHER + ')');
          a.equal(r.cloudStatus, 'accepted', 'the invite is accepted');
          a.equal(r.cloudLikeStatus, '', 'the other notification was not touched');
          a.equal(r.rowLabel, 'Accepted', 'row says Accepted');
        } finally { await teardown(page); }
      }
    },
    {
      name: 'Double tap on Accept saves once and notifies the business once',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a }) {
        try {
          await setup(page, { notifs: [invite()] });
          await page.waitForTimeout(60);
          await page.evaluate(() => {
            renderNotifications(true);
            const btn = document.querySelector('#notifications-list .notif-assoc-accept');
            const idx = parseInt(btn.getAttribute('data-idx'), 10);
            respondToBusinessAssociateInvite(idx, true); respondToBusinessAssociateInvite(idx, true);
          });
          await page.waitForTimeout(800);
          const r = await read(page);
          a.equal(r.bizAccepted, 1, 'business notified once'); a.equal(r.cloudStatus, 'accepted', 'accepted');
        } finally { await teardown(page); }
      }
    },
    {
      name: 'Double tap on the Accept button: disabled while the call is in flight; one save, one business notification',
      accounts: ['personal', 'business'],
      covers: COVERS,
      async run({ page, a }) {
        try {
          await setup(page, { notifs: [invite()] });
          await page.waitForTimeout(60);
          const d = await page.evaluate(() => {
            renderNotifications(true);
            const btn = document.querySelector('#notifications-list .notif-assoc-accept');
            const dec = document.querySelector('#notifications-list .notif-assoc-decline');
            btn.click();
            const disabledAfterFirst = btn.disabled === true && dec.disabled === true;
            btn.click(); btn.click();
            return { disabledAfterFirst };
          });
          await page.waitForTimeout(900);
          const r = await read(page);
          const saves = await page.evaluate(() => (window.__pfs.writes || []).filter((w) => w.path === 'users/' + window.__t93.me && w.data && w.data.associatedBusiness && Array.isArray(w.data.notifications)).length);
          a.ok(d.disabledAfterFirst, 'Accept and Decline are disabled right after the first tap');
          a.equal(saves, 1, 'one save of the association + invite row');
          a.equal(r.bizAccepted, 1, 'business notified once');
          a.equal(r.cloudStatus, 'accepted', 'accepted'); a.equal(r.rowLabel, 'Accepted', 'row says Accepted');
          a.equal(r.toasts.filter((m) => /now associated/.test(m)).length, 1, 'one success toast');
        } finally { await teardown(page); }
      }
    },
    {
      name: 'A second Accept is a no-op: the invite was already accepted (other tap or device) -> nothing written, business not notified again, row shows Accepted',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a }) {
        try {
          await setup(page, { notifs: [Object.assign(invite(), { status: 'accepted', read: true })] });
          await page.waitForTimeout(80);
          // This device still has the stale pending copy (e.g. it loaded before the other accept).
          await page.evaluate(() => {
            const u = window._notifUnsubMap && window._notifUnsubMap[window.__t93.me]; if (u) { u(); delete window._notifUnsubMap[window.__t93.me]; }
            state.notifications = state.notifications.map((n) => n && n.type === 'business_associate_invite' ? Object.assign({}, n, { status: 'pending', read: false }) : n);
            window.__pfs.writes.length = 0;
          });
          const t = await tap(page, 'accept');
          a.ok(t.clicked, 'stale Accept button was there');
          const writes = await page.evaluate(() => (window.__pfs.writes || []).map((w) => w.path));
          const r = await read(page);
          a.ok(!writes.includes('users/' + (await page.evaluate(() => window.__t93.me))), 'nothing written to the account doc: ' + JSON.stringify(writes));
          a.equal(r.bizAccepted, 0, 'business not notified again');
          a.equal(r.liveStatus, 'accepted', 'shows the existing answer'); a.equal(r.rowLabel, 'Accepted', 'row says Accepted'); a.equal(r.rowButtons, 0, 'no buttons');
          a.ok(!r.toasts.some((m) => /now associated/.test(m)), 'no second success toast');
        } finally { await teardown(page); }
      }
    },
    {
      name: 'FAIL SAFE: if the save fails, Accept never shows Accepted, saves no association and does not notify the business; Decline never shows Declined',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a }) {
        for (const which of ['accept', 'decline']) {
          try {
            await setup(page, { notifs: [invite()] });
            await page.waitForTimeout(60);
            await page.evaluate(() => { window.__pfs.failWrites = true; });
            const t = await tap(page, which);
            a.ok(t.clicked, which + ': button was there');
            const r = await read(page);
            a.equal(r.cloudStatus, 'pending', which + ': cloud row still pending');
            a.equal(r.liveStatus, 'pending', which + ': the list still shows pending');
            a.equal(r.rowLabel, '', which + ': no Accepted / Declined label');
            a.equal(r.rowButtons, 2, which + ': Accept and Decline still there to retry');
            a.equal(r.cloudAssoc, '', which + ': no association in the cloud'); a.equal(r.localAssoc, '', which + ': no association locally');
            a.equal(r.bizAccepted, 0, which + ': business not notified');
            a.ok(r.toasts.some((m) => new RegExp('could not ' + which + ' the invitation', 'i').test(m)), which + ': says it failed: ' + JSON.stringify(r.toasts));
            a.ok(!r.toasts.some((m) => /now associated|Declined the business/i.test(m)), which + ': no success toast');
          } finally { await teardown(page); }
        }
      }
    }
  ]
};
