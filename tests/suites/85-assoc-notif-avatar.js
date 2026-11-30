'use strict';

/**
 * Associate-accept notification names the accepter, and the associated business
 * avatar uses the business's live photo to the right of the check.
 * Firestore is the in-page mock only, installed around write tests and removed in finally.
 */

const fs = require('fs');
const path = require('path');
const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const SHOT_DIR = '/workspace/pixlynote/assoc-notif-avatar-shots';
const INVITEE_AVATAR = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMDAgMTAwIj48cmVjdCB3aWR0aD0iMTAwIiBoZWlnaHQ9IjEwMCIgZmlsbD0iIzc5MjZlMiIvPjwvc3ZnPg==';
const BIZ = 'harbor_coffee_85';
const COVERS = [
  'handler:respondToBusinessAssociateInvite',
  'handler:addNotificationForUser',
  'handler:paintStatusBadgesForUser',
  'handler:creatorStatusBadgesHtml',
  'handler:authorStatusBadgesHtml',
  'handler:businessAssociateInviteDisplayText',
  'handler:associatedBusinessLiveAvatar',
  'handler:compactAssociatedBusinessAvatarRef',
  'el:#profile-associated-avatar',
  'el:#profile-verified-badge',
  'el:#user-profile-associated-avatar',
  'el:#user-profile-header-associated-avatar',
  'el:#note-modal-associated-avatar',
  'el:#note-modal-verified-badge',
  'el:#notifications-list'
];

async function clearAssociation(page) {
  await page.evaluate(() => {
    const me = (state.currentUser && state.currentUser.username) ? normalizeUsername(state.currentUser.username) : '';
    if (me && typeof saveAssociatedBusiness === 'function') saveAssociatedBusiness(me, null);
    else if (state.currentUser) state.currentUser.associatedBusiness = null;
    if (me) {
      try { localStorage.removeItem('pixly_associated_business_' + me); } catch (e) {}
      if (window._remoteUserProfilesCache && window._remoteUserProfilesCache[me]) window._remoteUserProfilesCache[me].associatedBusiness = null;
    }
  });
}

async function captureToasts(page) {
  await page.evaluate(() => {
    window.__t85 = [];
    if (!window.__t85orig) window.__t85orig = window.showToast;
    const orig = window.__t85orig;
    window.showToast = function (m) { window.__t85.push(String(m || '')); try { return orig && orig.apply(this, arguments); } catch (e) {} };
  });
  return () => page.evaluate(() => (window.__t85 || []).slice());
}

async function restore(page) {
  await page.evaluate(() => {
    if (window.__t85orig) { window.showToast = window.__t85orig; window.__t85orig = null; }
    if (window.__addNotif85) {
      window.addNotificationForUser = window.__addNotif85;
      try { addNotificationForUser = window.__addNotif85; } catch (e) {}
      window.__addNotif85 = null;
    }
    if (state.currentUser) {
      const me = normalizeUsername(state.currentUser.username);
      state.currentUser.associatedBusiness = null;
      state.currentUser.isPlus = false;
      state.currentUser.isVerified = false;
      try { localStorage.removeItem('pixly_associated_business_' + me); } catch (e) {}
      try {
        if (window._pixlyAccounts && window._pixlyAccounts[me]) {
          window._pixlyAccounts[me].isPlus = false;
          window._pixlyAccounts[me].isVerified = false;
        }
        const accts = JSON.parse(localStorage.getItem('pixly_accounts') || '{}');
        if (accts[me]) { accts[me].isPlus = false; accts[me].isVerified = false; localStorage.setItem('pixly_accounts', JSON.stringify(accts)); }
        const one = JSON.parse(localStorage.getItem('pixly_account_' + me) || 'null');
        if (one) { one.isPlus = false; one.isVerified = false; localStorage.setItem('pixly_account_' + me, JSON.stringify(one)); }
      } catch (e) {}
    }
    state.notifications = [];
    try { if (typeof renderNotifications === 'function') renderNotifications(true); } catch (e) {}
  });
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
}

function seedBusinessAvatar(page, inviteeAvatar) {
  return page.evaluate(({ biz, inviteeAvatar }) => {
    const dap = (typeof DIGITAL_ASSET_PRO_AVATAR === 'string') ? DIGITAL_ASSET_PRO_AVATAR : '';
    window._remoteUserProfilesCache = window._remoteUserProfilesCache || {};
    window._remoteUserProfilesCache[biz] = {
      username: biz,
      accountType: 'business',
      isBusinessPlus: true,
      businessVerificationStatus: 'approved',
      avatar: dap,
      photoURL: dap
    };
    const me = normalizeUsername(state.currentUser.username);
    if (inviteeAvatar) {
      state.currentUser.avatar = inviteeAvatar;
      state.currentUser.isPlus = true;
      state.currentUser.isVerified = true;
      window._remoteUserProfilesCache[me] = Object.assign({}, window._remoteUserProfilesCache[me] || {}, {
        username: me,
        avatar: inviteeAvatar,
        photoURL: inviteeAvatar,
        isPlus: true,
        isVerified: true,
        accountType: 'personal'
      });
      window._pixlyAccounts = window._pixlyAccounts || {};
      window._pixlyAccounts[me] = Object.assign({}, window._pixlyAccounts[me] || {}, {
        username: me, avatar: inviteeAvatar, isPlus: true, isVerified: true, accountType: 'personal'
      });
      try {
        const accts = JSON.parse(localStorage.getItem('pixly_accounts') || '{}');
        accts[me] = Object.assign({}, accts[me] || {}, { username: me, avatar: inviteeAvatar, isPlus: true, isVerified: true, accountType: 'personal' });
        localStorage.setItem('pixly_accounts', JSON.stringify(accts));
        const one = JSON.parse(localStorage.getItem('pixly_account_' + me) || '{}');
        localStorage.setItem('pixly_account_' + me, JSON.stringify(Object.assign(one, { username: me, avatar: inviteeAvatar, isPlus: true, isVerified: true, accountType: 'personal' })));
      } catch (e) {}
    }
    return { hasDap: !!(dap && dap.length > 20), me };
  }, { biz: BIZ, inviteeAvatar });
}

function pendingInvite(fromAvatar) {
  return {
    id: 85001,
    type: 'business_associate_invite',
    status: 'pending',
    fromUser: BIZ,
    fromAvatar: fromAvatar || '',
    fromFullName: 'Harbor Coffee 85',
    text: 'invited you to associate with their business.',
    time: 'Just now',
    timestamp: Date.now(),
    read: false
  };
}

module.exports = {
  name: 'Associate accept notification and associated avatar',
  tests: [
    {
      name: 'Existing accepted invite row is display-fixed so the invitee does not see the business as the accepter',
      accounts: ['personal', 'empty'],
      covers: COVERS,
      async run({ page, a }) {
        await clearAssociation(page);
        const r = await page.evaluate((biz) => {
          const me = normalizeUsername(state.currentUser.username);
          state.notifications = [{
            id: 85999,
            type: 'business_associate_invite',
            status: 'accepted',
            fromUser: biz,
            fromAvatar: '',
            fromFullName: 'Harbor Coffee 85',
            text: 'accepted your invitation to associate with @' + biz + '.',
            time: '3m ago',
            timestamp: Date.now() - 180000,
            read: true
          }];
          if (typeof renderNotifications === 'function') renderNotifications(true);
          const row = document.querySelector('#notifications-list .notif-item');
          const text = row ? row.innerText.replace(/\s+/g, ' ').trim() : '';
          const display = (typeof businessAssociateInviteDisplayText === 'function')
            ? businessAssociateInviteDisplayText(state.notifications[0])
            : '';
          return { me, text, display, html: row ? row.innerHTML : '' };
        }, BIZ);
        a.ok(r.display === 'You accepted the invitation to associate with @' + BIZ + '.', 'Display text is first-person: ' + r.display);
        a.ok(new RegExp('@' + BIZ).test(r.text), 'The business is still shown as the inviter');
        a.ok(/You accepted the invitation to associate with @/.test(r.text), 'Invitee row says the viewer accepted: ' + r.text);
        a.ok(!new RegExp('@' + BIZ + '\\s+accepted your invitation').test(r.text), 'Does not read as the business accepting its own invite: ' + r.text);
        a.ok(!/accepted your invitation to associate/.test(r.text), 'Old "accepted your invitation" wording is not shown to the invitee');
      }
    },
    {
      name: 'Accept notifies the business as the accepter (name + their avatar + their check), and the invitee does not see the business as the accepter',
      accounts: ['personal', 'empty'],
      covers: COVERS,
      async run({ page, a }) {
        await clearAssociation(page);
        const t = await captureToasts(page);
        try {
          await page.evaluate(installPixlyMockFirestore, {});
          await seedBusinessAvatar(page, INVITEE_AVATAR);
          const r = await page.evaluate(async ({ biz, inviteeAv }) => {
            const me = normalizeUsername(state.currentUser.username);
            state.currentUser.isPlus = true;
            state.currentUser.isVerified = true;
            state.currentUser.avatar = inviteeAv;
            state.notifications = [{
              id: 85001,
              type: 'business_associate_invite',
              status: 'pending',
              fromUser: biz,
              fromAvatar: (typeof DIGITAL_ASSET_PRO_AVATAR === 'string') ? DIGITAL_ASSET_PRO_AVATAR : '',
              fromFullName: 'Harbor Coffee 85',
              text: 'invited you to associate with their business.',
              time: 'Just now',
              timestamp: Date.now(),
              read: false
            }];
            await respondToBusinessAssociateInvite(0, true);
            if (typeof renderNotifications === 'function') renderNotifications(true);
            const inviteeRow = document.querySelector('#notifications-list .notif-item');
            const inviteeText = inviteeRow ? inviteeRow.innerText.replace(/\s+/g, ' ').trim() : '';
            const assoc = (typeof getAssociatedBusiness === 'function' ? getAssociatedBusiness(me) : state.currentUser.associatedBusiness) || {};
            const storedDataUrl = !!(assoc.avatar && String(assoc.avatar).indexOf('data:') === 0);
            const bizDoc = (window.__pfs && window.__pfs.docs['users/' + biz]) || {};
            const notifs = Array.isArray(bizDoc.notifications) ? bizDoc.notifications : [];
            const accepted = notifs.filter((n) => n && n.type === 'business_associate_accepted');
            const n = accepted[0] || null;
            const dap = (typeof DIGITAL_ASSET_PRO_AVATAR === 'string') ? DIGITAL_ASSET_PRO_AVATAR : '';

            // Render the business's inbox as the business would see it.
            const savedUser = state.currentUser;
            const savedNotifs = state.notifications.slice();
            state.currentUser = { username: biz, fullName: 'Harbor Coffee 85', accountType: 'business', isBusinessPlus: true, businessVerificationStatus: 'approved', avatar: dap, isPlus: false, isVerified: false };
            state.notifications = accepted;
            if (typeof renderNotifications === 'function') renderNotifications(true);
            const bizRow = document.querySelector('#notifications-list .notif-item');
            const bizText = bizRow ? bizRow.innerText.replace(/\s+/g, ' ').trim() : '';
            const bizImg = bizRow ? bizRow.querySelector('img') : null;
            const bizImgSrc = bizImg ? bizImg.getAttribute('src') : '';
            const bizHtml = bizRow ? bizRow.innerHTML : '';
            state.currentUser = savedUser;
            state.notifications = savedNotifs;
            if (typeof renderNotifications === 'function') renderNotifications(true);

            return {
              me,
              inviteeText,
              storedAvatar: assoc.avatar || '',
              storedDataUrl,
              assocUser: assoc.username,
              acceptedCount: accepted.length,
              fromUser: n && n.fromUser,
              fromAvatarStored: n && n.fromAvatar,
              notifText: n && n.text,
              bizText,
              bizImgSrc,
              bizHasInviteePhoto: bizImgSrc === inviteeAv,
              bizHasDap: !!(dap && bizImgSrc === dap),
              bizHasCommunity: typeof COMMUNITY_IMAGES !== 'undefined' && bizImgSrc === COMMUNITY_IMAGES[0],
              bizHasBlank: typeof NEUTRAL_BLANK_AVATAR !== 'undefined' && bizImgSrc === NEUTRAL_BLANK_AVATAR,
              bizHasAccepterCheck: /text-sky-500/.test(bizHtml),
              bizHasBusinessCheck: /text-emerald-500/.test(bizHtml)
            };
          }, { biz: BIZ, inviteeAv: INVITEE_AVATAR });
          const msgs = await t();
          a.ok(r.assocUser === BIZ, 'Association is saved to the business');
          a.ok(!r.storedDataUrl && r.storedAvatar === '', 'Data-URL business photo is not stored; display looks it up (stored=' + JSON.stringify(r.storedAvatar) + ')');
          a.ok(r.acceptedCount === 1, 'Business received one accepted notification');
          a.ok(r.fromUser === r.me, 'Business notif actor is the accepter, not the business');
          a.ok(r.notifText === 'accepted your invitation to associate with @' + BIZ + '.', 'Business notif text: ' + r.notifText);
          a.ok(new RegExp('@' + r.me).test(r.bizText) && /accepted your invitation to associate with @/.test(r.bizText), 'Business row reads as the accepter accepted: ' + r.bizText);
          a.ok(!new RegExp('@' + BIZ + '\\s+accepted your invitation').test(r.bizText), 'Business row is not attributed to the business');
          a.ok(r.bizHasInviteePhoto && !r.bizHasDap && !r.bizHasCommunity && !r.bizHasBlank, 'Business row uses the accepter photo, not the business logo, COMMUNITY_IMAGES, or silhouette');
          a.ok(r.bizHasAccepterCheck && !r.bizHasBusinessCheck, 'Business row shows the accepter check, not the business check');
          a.ok(/You accepted the invitation to associate with @/.test(r.inviteeText), 'Invitee row is first-person after accept: ' + r.inviteeText);
          a.ok(!/accepted your invitation to associate/.test(r.inviteeText), 'Invitee does not see "accepted your invitation" attributed to anyone');
          a.ok(msgs.some((m) => m === 'You are now associated with @' + BIZ + ' ✓'), 'Association success toast after a successful save');
          a.ok(!msgs.some((m) => /notified|invite sent/i.test(m)), 'Toast does not talk about a notification send');

          const httpAv = 'https://cdn.example.test/harbor-85-logo.png';
          const compact = await page.evaluate(async ({ biz, httpAv, inviteeAv }) => {
            const me = normalizeUsername(state.currentUser.username);
            if (typeof leaveAssociatedBusiness === 'function') await leaveAssociatedBusiness();
            const community = (typeof COMMUNITY_IMAGES !== 'undefined' && COMMUNITY_IMAGES[0]) ? COMMUNITY_IMAGES[0] : '';
            window._remoteUserProfilesCache[biz] = Object.assign({}, window._remoteUserProfilesCache[biz] || {}, {
              username: biz, avatar: httpAv, photoURL: httpAv
            });
            const fromLive = compactAssociatedBusinessAvatarRef(biz, '');
            const fromDap = compactAssociatedBusinessAvatarRef(biz, (typeof DIGITAL_ASSET_PRO_AVATAR === 'string') ? DIGITAL_ASSET_PRO_AVATAR : '');
            const fromInviteeSnap = compactAssociatedBusinessAvatarRef(biz, inviteeAv);
            state.notifications = [{
              id: 85011, // a new invite after leaving (a new invite always has a new id; 85001 was already accepted above)
              type: 'business_associate_invite',
              status: 'pending',
              fromUser: biz,
              fromAvatar: inviteeAv,
              fromFullName: 'Harbor Coffee 85',
              text: 'invited you to associate with their business.',
              time: 'Just now',
              timestamp: Date.now(),
              read: false
            }];
            await respondToBusinessAssociateInvite(0, true);
            const assoc = (typeof getAssociatedBusiness === 'function' ? getAssociatedBusiness(me) : state.currentUser.associatedBusiness) || {};
            // No compact ref when the only live photo is a data URL
            window._remoteUserProfilesCache[biz] = Object.assign({}, window._remoteUserProfilesCache[biz] || {}, {
              username: biz,
              avatar: (typeof DIGITAL_ASSET_PRO_AVATAR === 'string') ? DIGITAL_ASSET_PRO_AVATAR : '',
              photoURL: (typeof DIGITAL_ASSET_PRO_AVATAR === 'string') ? DIGITAL_ASSET_PRO_AVATAR : ''
            });
            const dataOnly = compactAssociatedBusinessAvatarRef(biz, '');
            const communityRef = compactAssociatedBusinessAvatarRef({ username: biz, avatar: community } && biz, community);
            return {
              stored: assoc.avatar || '',
              user: assoc.username,
              fromLive, fromDap, fromInviteeSnap, dataOnly,
              communityIsHttp: communityRef === httpAv || communityRef === '',
              communityIsCommunity: communityRef === community,
              storedIsData: String(assoc.avatar || '').indexOf('data:') === 0
            };
          }, { biz: BIZ, httpAv, inviteeAv: INVITEE_AVATAR });
          a.ok(compact.user === BIZ && compact.stored === httpAv && !compact.storedIsData, 'Going forward, accept stores the compact http(s) business photo: ' + compact.stored);
          a.ok(compact.fromLive === httpAv && compact.fromDap === httpAv && compact.fromInviteeSnap === httpAv, 'Compact ref uses the business live photo, not the invite snapshot or the invitee photo');
          a.ok(compact.dataOnly === '', 'If the only usable business photo is a data URL, store empty and let display look it up');
          a.ok(!compact.communityIsCommunity, 'COMMUNITY_IMAGES is never stored as the associated avatar ref');
        } finally {
          await restore(page);
        }
      }
    },
    {
      name: 'Failure: if the business notification write fails, the UI does not claim it was sent',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a }) {
        await clearAssociation(page);
        const t = await captureToasts(page);
        try {
          await page.evaluate(installPixlyMockFirestore, {});
          await seedBusinessAvatar(page, INVITEE_AVATAR);
          const r = await page.evaluate(async ({ biz }) => {
            const me = normalizeUsername(state.currentUser.username);
            window.__addNotif85 = window.addNotificationForUser;
            window.addNotificationForUser = function () { return Promise.resolve(false); };
            try { addNotificationForUser = window.addNotificationForUser; } catch (e) {}
            state.notifications = [{
              id: 85002,
              type: 'business_associate_invite',
              status: 'pending',
              fromUser: biz,
              fromAvatar: '',
              fromFullName: 'Harbor Coffee 85',
              text: 'invited you to associate with their business.',
              time: 'Just now',
              timestamp: Date.now(),
              read: false
            }];
            await respondToBusinessAssociateInvite(0, true);
            const assoc = (typeof getAssociatedBusiness === 'function' ? getAssociatedBusiness(me) : state.currentUser.associatedBusiness) || {};
            const bizDoc = (window.__pfs && window.__pfs.docs['users/' + biz]) || {};
            const notifs = Array.isArray(bizDoc.notifications) ? bizDoc.notifications : [];
            window.addNotificationForUser = window.__addNotif85;
            try { addNotificationForUser = window.__addNotif85; } catch (e) {}
            window.__addNotif85 = null;
            return {
              assocUser: assoc.username,
              notifTypes: notifs.map((n) => n && n.type),
              inviteStatus: state.notifications[0] && state.notifications[0].status
            };
          }, { biz: BIZ });
          const msgs = await t();
          a.ok(r.assocUser === BIZ, 'Association can still be saved when only the business notif write fails');
          a.ok(r.inviteStatus === 'accepted', 'Invitee row is marked accepted');
          a.ok(!r.notifTypes.includes('business_associate_accepted'), 'No accepted notification was written to the business');
          a.ok(msgs.some((m) => m === 'You are now associated with @' + BIZ + ' ✓'), 'Association success is still reported');
          a.ok(!msgs.some((m) => /notified|notification sent|told @|invite sent/i.test(m)), 'No toast claims the business was notified: ' + JSON.stringify(msgs));
        } finally {
          await restore(page);
        }
      }
    },
    {
      name: 'Failure: if the association write itself fails, accept is not reported as successful and the business is not notified',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a }) {
        await clearAssociation(page);
        const t = await captureToasts(page);
        try {
          await page.evaluate(installPixlyMockFirestore, {});
          await seedBusinessAvatar(page, INVITEE_AVATAR);
          const r = await page.evaluate(async ({ biz }) => {
            const me = normalizeUsername(state.currentUser.username);
            window.__pfs.failWrites = true;
            state.currentUser.associatedBusiness = null;
            state.notifications = [{
              id: 85003,
              type: 'business_associate_invite',
              status: 'pending',
              fromUser: biz,
              fromAvatar: '',
              fromFullName: 'Harbor Coffee 85',
              text: 'invited you to associate with their business.',
              time: 'Just now',
              timestamp: Date.now(),
              read: false
            }];
            await respondToBusinessAssociateInvite(0, true);
            const assoc = (typeof getAssociatedBusiness === 'function' ? getAssociatedBusiness(me) : state.currentUser.associatedBusiness) || {};
            const bizDoc = (window.__pfs && window.__pfs.docs['users/' + biz]) || {};
            const notifs = Array.isArray(bizDoc.notifications) ? bizDoc.notifications : [];
            return {
              assocUser: assoc.username || '',
              inviteStatus: state.notifications[0] && state.notifications[0].status,
              notifCount: notifs.length,
              writes: (window.__pfs.writes || []).length
            };
          }, { biz: BIZ });
          const msgs = await t();
          a.ok(!r.assocUser, 'Association was not saved locally after a failed write');
          a.ok(r.inviteStatus === 'pending' || r.inviteStatus === undefined, 'Invite stays pending so they can retry: ' + r.inviteStatus);
          a.ok(r.notifCount === 0 && r.writes === 0, 'Business was not notified and nothing was written');
          a.ok(msgs.some((m) => /could not accept the invitation/i.test(m)), 'Failure is reported: ' + JSON.stringify(msgs));
          a.ok(!msgs.some((m) => /now associated/i.test(m)), 'No success toast');
        } finally {
          await restore(page);
        }
      }
    },
    {
      name: 'Associated business avatar uses the live usable business photo when the stored avatar is empty; never COMMUNITY_IMAGES, the invitee photo, or the silhouette; order is name, check, assoc avatar',
      accounts: ['personal', 'empty'],
      covers: COVERS,
      async run({ page, h, a }) {
        await clearAssociation(page);
        try {
          await seedBusinessAvatar(page, INVITEE_AVATAR);
          const r = await page.evaluate(async ({ biz, inviteeAv }) => {
            const me = normalizeUsername(state.currentUser.username);
            const dap = (typeof DIGITAL_ASSET_PRO_AVATAR === 'string') ? DIGITAL_ASSET_PRO_AVATAR : '';
            const community = (typeof COMMUNITY_IMAGES !== 'undefined' && COMMUNITY_IMAGES[0]) ? COMMUNITY_IMAGES[0] : '';
            const blank = (typeof NEUTRAL_BLANK_AVATAR === 'string') ? NEUTRAL_BLANK_AVATAR : '';
            state.currentUser.isPlus = true;
            state.currentUser.isVerified = true;
            state.currentUser.avatar = inviteeAv;
            state.currentUser.associatedBusiness = { username: biz, avatar: '', acceptedAt: Date.now() };
            if (typeof switchMainTab === 'function') switchMainTab('profile');
            if (typeof renderProfile === 'function') renderProfile();
            if (typeof paintStatusBadgesForUser === 'function') {
              paintStatusBadgesForUser(state.currentUser, ['profile-verified-badge'], ['profile-associated-avatar']);
            }
            const name = document.getElementById('profile-page-username');
            const check = document.getElementById('profile-verified-badge');
            const assoc = document.getElementById('profile-associated-avatar');
            const showcase = document.getElementById('profile-showcase-pill');
            const label = document.getElementById('profile-label-pill');
            const follows = (a, b) => !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
            const vName = document.getElementById('user-profile-username');
            const vCheck = document.getElementById('user-profile-verified-badge');
            const vAssoc = document.getElementById('user-profile-associated-avatar');
            const vShowcase = document.getElementById('user-profile-showcase-pill');
            const vLabel = document.getElementById('user-profile-label-pill');
            const hName = document.getElementById('user-profile-header-username');
            const hCheck = document.getElementById('user-profile-header-verified-badge');
            const hAssoc = document.getElementById('user-profile-header-associated-avatar');
            paintStatusBadgesForUser(state.currentUser, ['user-profile-verified-badge', 'user-profile-header-verified-badge'], ['user-profile-associated-avatar', 'user-profile-header-associated-avatar']);
            const live = (typeof associatedBusinessLiveAvatar === 'function')
              ? associatedBusinessLiveAvatar(state.currentUser.associatedBusiness)
              : '';
            const badgeHtml = (typeof creatorStatusBadgesHtml === 'function') ? creatorStatusBadgesHtml(state.currentUser) : '';
            const checkIdx = badgeHtml.indexOf('text-sky-500');
            const assocIdx = badgeHtml.indexOf('associated-business-avatar');

            const post = {
              id: 'assoc85_post',
              author: me,
              image: inviteeAv,
              caption: 'Assoc avatar order',
              tags: [],
              comments: [{ id: 'assoc85_c', user: me, text: 'assoc comment', isSpam: false, replies: [] }],
              likes: 0,
              createdAtMs: Date.now()
            };
            state.posts = (state.posts || []).filter((p) => String(p.id) !== post.id).concat([post]);
            if (typeof renderFeed === 'function') renderFeed();
            const card = document.querySelector('.post-card[data-post-id="assoc85_post"]');
            const postHtml = (card && card.innerHTML) || '';
            const postCheckIdx = postHtml.indexOf('text-sky-500');
            const postAssocIdx = postHtml.indexOf('associated-business-avatar');
            const postAssoc = card && card.querySelector('.associated-business-avatar');
            const postAssocSrc = postAssoc ? postAssoc.getAttribute('src') : '';

            const note = { id: 'assoc85_note', author: me, authorName: state.currentUser.fullName || me, text: 'Assoc note', time: 'Just now', likes: 0, comments: [] };
            state.notes = (state.notes || []).filter((n) => String(n.id) !== note.id).concat([note]);
            if (typeof renderNotes === 'function') renderNotes();
            const noteCard = document.querySelector('.profile-note-card[data-note-id="assoc85_note"]') || document.querySelector('[data-note-id="assoc85_note"]');
            const noteHtml = (noteCard && noteCard.innerHTML) || (document.getElementById('notes-list') || {}).innerHTML || '';
            if (typeof openNoteDetailModal === 'function') openNoteDetailModal('assoc85_note');
            const nName = document.getElementById('note-modal-author-name');
            const nCheck = document.getElementById('note-modal-verified-badge');
            const nAssoc = document.getElementById('note-modal-associated-avatar');
            const nShowcase = document.getElementById('note-modal-showcase-pill');
            const nAssocSrc = nAssoc ? nAssoc.getAttribute('src') : '';
            const nHidden = !nAssoc || nAssoc.classList.contains('hidden');

            // Hidden when the business has no usable photo
            const prev = window._remoteUserProfilesCache[biz];
            window._remoteUserProfilesCache[biz] = { username: biz, avatar: '', photoURL: '' };
            const hiddenLive = associatedBusinessLiveAvatar({ username: biz, avatar: '' });
            const hiddenHtml = creatorStatusBadgesHtml(Object.assign({}, state.currentUser, { associatedBusiness: { username: biz, avatar: '' } }));
            paintStatusBadgesForUser(state.currentUser, ['profile-verified-badge'], ['profile-associated-avatar']);
            const hiddenShown = assoc && !assoc.classList.contains('hidden') && assoc.getAttribute('src');
            window._remoteUserProfilesCache[biz] = prev;
            state.currentUser.associatedBusiness = { username: biz, avatar: '', acceptedAt: Date.now() };
            paintStatusBadgesForUser(state.currentUser, ['profile-verified-badge'], ['profile-associated-avatar']);

            // No assoc avatar when not associated (clear live flags too; lookup prefers currentUser/cache).
            const savedAssoc = state.currentUser.associatedBusiness;
            const savedCacheAssoc = window._remoteUserProfilesCache && window._remoteUserProfilesCache[me] && window._remoteUserProfilesCache[me].associatedBusiness;
            state.currentUser.associatedBusiness = null;
            if (window._remoteUserProfilesCache && window._remoteUserProfilesCache[me]) window._remoteUserProfilesCache[me].associatedBusiness = null;
            const noneHtml = creatorStatusBadgesHtml(state.currentUser);
            paintStatusBadgesForUser(state.currentUser, ['profile-verified-badge'], ['profile-associated-avatar']);
            const noneShown = assoc && !assoc.classList.contains('hidden');
            state.currentUser.associatedBusiness = savedAssoc;
            if (window._remoteUserProfilesCache && window._remoteUserProfilesCache[me]) window._remoteUserProfilesCache[me].associatedBusiness = savedCacheAssoc;
            paintStatusBadgesForUser(state.currentUser, ['profile-verified-badge'], ['profile-associated-avatar']);

            return {
              src: assoc ? assoc.getAttribute('src') : '',
              assocHidden: !assoc || assoc.classList.contains('hidden'),
              checkHidden: !check || check.classList.contains('hidden'),
              liveIsDap: live === dap,
              srcIsDap: assoc && assoc.getAttribute('src') === dap,
              srcIsInvitee: assoc && assoc.getAttribute('src') === inviteeAv,
              srcIsCommunity: assoc && assoc.getAttribute('src') === community,
              srcIsBlank: assoc && assoc.getAttribute('src') === blank,
              orderNameCheck: follows(name, check),
              orderCheckAssoc: follows(check, assoc),
              orderAssocShowcase: follows(assoc, showcase),
              orderShowcaseLabel: follows(showcase, label),
              viewedNameCheck: follows(vName, vCheck),
              viewedCheckAssoc: follows(vCheck, vAssoc),
              viewedAssocShowcase: follows(vAssoc, vShowcase),
              viewedShowcaseLabel: follows(vShowcase, vLabel),
              headerNameCheck: follows(hName, hCheck),
              headerCheckAssoc: follows(hCheck, hAssoc),
              noteModalNameCheck: follows(nName, nCheck),
              noteModalCheckAssoc: follows(nCheck, nAssoc),
              noteModalAssocShowcase: follows(nAssoc, nShowcase),
              noteModalSrcIsDap: nAssocSrc === dap,
              noteModalHidden: nHidden,
              badgeCheckBeforeAssoc: checkIdx >= 0 && assocIdx > checkIdx,
              badgeHasDap: badgeHtml.indexOf(dap) !== -1,
              badgeHasCommunity: !!(community && badgeHtml.indexOf(community) !== -1),
              badgeHasInvitee: badgeHtml.indexOf(inviteeAv) !== -1,
              postCheckBeforeAssoc: postCheckIdx >= 0 && postAssocIdx > postCheckIdx,
              postSrcIsDap: postAssocSrc === dap,
              postHasCommunity: !!(community && postHtml.indexOf(community) !== -1 && postAssocSrc === community),
              noteHasAssoc: /associated-business-avatar/.test(noteHtml) && noteHtml.indexOf(biz) !== -1,
              noteCheckBeforeAssoc: noteHtml.indexOf('text-sky-500') >= 0 && noteHtml.indexOf('associated-business-avatar') > noteHtml.indexOf('text-sky-500'),
              hiddenLive: hiddenLive || '',
              hiddenHasImg: /associated-business-avatar/.test(hiddenHtml),
              hiddenShown: hiddenShown || '',
              noneHasImg: /associated-business-avatar/.test(noneHtml),
              noneShown: !!noneShown
            };
          }, { biz: BIZ, inviteeAv: INVITEE_AVATAR });
          a.ok(r.srcIsDap && r.liveIsDap, 'Empty stored avatar still shows the business live photo');
          a.ok(!r.assocHidden && !r.checkHidden, 'Check and associated avatar are visible on the profile header');
          a.ok(!r.srcIsInvitee && !r.srcIsCommunity && !r.srcIsBlank, 'Never the invitee photo, COMMUNITY_IMAGES[0], or the grey silhouette');
          a.ok(r.orderNameCheck && r.orderCheckAssoc && r.orderAssocShowcase && r.orderShowcaseLabel, 'Own profile: username, check, associated avatar, showcase, profile-label');
          a.ok(r.headerNameCheck && r.headerCheckAssoc, 'Viewed profile header: username, check, associated avatar');
          a.ok(r.viewedNameCheck && r.viewedCheckAssoc && r.viewedAssocShowcase && r.viewedShowcaseLabel, 'Viewed profile name row: username, check, associated avatar, showcase, profile-label');
          a.ok(r.noteModalNameCheck && r.noteModalCheckAssoc && r.noteModalAssocShowcase && r.noteModalSrcIsDap && !r.noteModalHidden, 'Note modal: name, check, associated avatar, showcase, with the live business photo');
          a.ok(r.badgeCheckBeforeAssoc && r.badgeHasDap && !r.badgeHasCommunity && !r.badgeHasInvitee, 'Badge HTML is check then business photo, not community or invitee');
          a.ok(r.postCheckBeforeAssoc && r.postSrcIsDap && !r.postHasCommunity, 'Feed post uses the same order and the business live photo');
          a.ok(r.noteHasAssoc && r.noteCheckBeforeAssoc, 'Notes use the same check-then-assoc order');
          a.ok(!r.hiddenLive && !r.hiddenHasImg && !r.hiddenShown, 'If the business has no usable photo, the assoc image is hidden rather than a stock image');
          a.ok(!r.noneHasImg && !r.noneShown, 'No associated avatar when the account is not associated');
        } finally {
          await page.evaluate(() => {
            try { if (typeof closeNoteDetailModal === 'function') closeNoteDetailModal(); } catch (e) {}
            if (state.currentUser) state.currentUser.associatedBusiness = null;
            try { localStorage.removeItem('pixly_associated_business_' + normalizeUsername(state.currentUser.username)); } catch (e) {}
          });
        }
      }
    },
    {
      name: 'Decline wording does not make the business look like the one who declined',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a }) {
        await clearAssociation(page);
        const r = await page.evaluate(async (biz) => {
          state.notifications = [{
            id: 85004,
            type: 'business_associate_invite',
            status: 'pending',
            fromUser: biz,
            fromAvatar: '',
            fromFullName: 'Harbor Coffee 85',
            text: 'invited you to associate with their business.',
            time: 'Just now',
            timestamp: Date.now(),
            read: false
          }];
          await respondToBusinessAssociateInvite(0, false);
          if (typeof renderNotifications === 'function') renderNotifications(true);
          const row = document.querySelector('#notifications-list .notif-item');
          const text = row ? row.innerText.replace(/\s+/g, ' ').trim() : '';
          const stored = state.notifications[0] || {};
          const display = businessAssociateInviteDisplayText(stored);
          return { text, display, storedText: stored.text, status: stored.status, fromUser: stored.fromUser };
        }, BIZ);
        a.ok(r.status === 'declined' && r.fromUser === BIZ, 'Decline keeps the business as the inviter on the stored row');
        a.ok(r.display === 'You declined the invitation to associate with @' + BIZ + '.', 'Display text is first-person decline');
        a.ok(/You declined the invitation to associate with @/.test(r.text), 'Row says the viewer declined: ' + r.text);
        a.ok(new RegExp('@' + BIZ).test(r.text), 'Business is still shown as the inviter');
        a.ok(!new RegExp('@' + BIZ + '\\s+declined').test(r.text), 'Does not read as the business declining: ' + r.text);
      }
    },
    {
      name: 'Phone widths 375 and 390: invitee row, business accepted row, profile header and a post show the fix',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        await clearAssociation(page);
        fs.mkdirSync(SHOT_DIR, { recursive: true });
        try {
          await seedBusinessAvatar(page, INVITEE_AVATAR);
          await page.evaluate(({ biz, inviteeAv }) => {
            const me = normalizeUsername(state.currentUser.username);
            const dap = DIGITAL_ASSET_PRO_AVATAR;
            state.currentUser.isPlus = true;
            state.currentUser.isVerified = true;
            state.currentUser.avatar = inviteeAv;
            state.currentUser.associatedBusiness = { username: biz, avatar: '', acceptedAt: Date.now() };
            state.notifications = [{
              id: 85010,
              type: 'business_associate_invite',
              status: 'accepted',
              fromUser: biz,
              fromAvatar: '',
              text: 'accepted your invitation to associate with @' + biz + '.',
              time: 'Just now',
              timestamp: Date.now(),
              read: true
            }];
            window.__t85bizNotif = [{
              id: 85011,
              type: 'business_associate_accepted',
              fromUser: me,
              fromFullName: state.currentUser.fullName || me,
              fromAvatar: '',
              text: 'accepted your invitation to associate with @' + biz + '.',
              time: 'Just now',
              timestamp: Date.now(),
              read: false
            }];
            const post = {
              id: 'assoc85_shot_post',
              author: me,
              image: dap,
              caption: 'Associated photo order',
              tags: [],
              comments: [{ id: 'assoc85_shot_c', user: me, text: 'Nice check', isSpam: false, replies: [] }],
              likes: 0,
              createdAtMs: Date.now()
            };
            state.posts = (state.posts || []).filter((p) => String(p.id) !== post.id).concat([post]);
            const note = { id: 'assoc85_shot_note', author: me, authorName: state.currentUser.fullName || me, text: 'Associated note order', time: 'Just now', likes: 0, comments: [] };
            state.notes = (state.notes || []).filter((n) => String(n.id) !== note.id).concat([note]);
          }, { biz: BIZ, inviteeAv: INVITEE_AVATAR });
          const prevVp = page.viewportSize();
          const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
          for (const width of [375, 390]) {
            await page.setViewportSize({ width, height: 740 });
            await page.waitForTimeout(120);
            await page.evaluate(() => {
              if (typeof renderNotifications === 'function') renderNotifications(true);
              if (typeof toggleNotificationsDropdown === 'function') {
                const dd = document.getElementById('notifications-dropdown');
                if (dd && dd.classList.contains('hidden') && typeof toggleNotificationsDropdown === 'function') toggleNotificationsDropdown();
                if (dd) { dd.classList.remove('hidden'); dd.style.display = 'block'; }
              }
            });
            await page.waitForTimeout(80);
            const inviteeRow = page.locator('#notifications-list .notif-item').first();
            await inviteeRow.screenshot({ path: path.join(SHOT_DIR, width + '-invitee-accepted.png') });

            await page.evaluate(({ biz, me, inviteeAv }) => {
              const dap = DIGITAL_ASSET_PRO_AVATAR;
              window.__t85savedUser = state.currentUser;
              window.__t85savedNotifs = state.notifications.slice();
              state.currentUser = { username: biz, fullName: 'Harbor Coffee 85', accountType: 'business', isBusinessPlus: true, businessVerificationStatus: 'approved', avatar: dap, isPlus: false, isVerified: false };
              window._remoteUserProfilesCache = window._remoteUserProfilesCache || {};
              window._remoteUserProfilesCache[me] = Object.assign({}, window._remoteUserProfilesCache[me] || {}, { username: me, avatar: inviteeAv, isPlus: true, isVerified: true, accountType: 'personal' });
              state.notifications = window.__t85bizNotif;
              renderNotifications(true);
              const dd = document.getElementById('notifications-dropdown');
              if (dd) { dd.classList.remove('hidden'); dd.style.display = 'block'; }
            }, { biz: BIZ, me, inviteeAv: INVITEE_AVATAR });
            await page.waitForTimeout(80);
            await page.locator('#notifications-list .notif-item').first().screenshot({ path: path.join(SHOT_DIR, width + '-business-accepted.png') });
            await page.evaluate(() => {
              state.currentUser = window.__t85savedUser;
              state.notifications = window.__t85savedNotifs;
              const dd = document.getElementById('notifications-dropdown');
              if (dd) { dd.classList.add('hidden'); dd.style.display = ''; }
            });

            if (h.gotoMainTab) await h.gotoMainTab(page, 'profile');
            await page.evaluate(() => {
              if (typeof renderProfile === 'function') renderProfile();
              paintStatusBadgesForUser(state.currentUser, ['profile-verified-badge'], ['profile-associated-avatar']);
            });
            await page.waitForTimeout(80);
            const header = page.locator('#profile-page-username').locator('xpath=ancestor::div[contains(@class,"flex items-center")][1]');
            await header.screenshot({ path: path.join(SHOT_DIR, width + '-profile-header.png') });

            if (h.gotoMainTab) await h.gotoMainTab(page, 'feed');
            await page.evaluate(() => { if (typeof renderFeed === 'function') renderFeed(); });
            await page.waitForTimeout(80);
            const card = page.locator('.post-card[data-post-id="assoc85_shot_post"]').first();
            await card.screenshot({ path: path.join(SHOT_DIR, width + '-feed-post.png') });
            a.ok(await card.count(), width + 'px: feed post is on screen');

            await page.evaluate(() => {
              if (typeof renderNotes === 'function') renderNotes();
              if (typeof openNoteDetailModal === 'function') openNoteDetailModal('assoc85_shot_note');
            });
            await page.waitForTimeout(80);
            const noteRow = page.locator('#note-modal-author-name').locator('xpath=ancestor::div[contains(@class,"flex items-center")][1]');
            await noteRow.screenshot({ path: path.join(SHOT_DIR, width + '-note-modal.png') });
            await page.evaluate(() => { try { if (typeof closeNoteDetailModal === 'function') closeNoteDetailModal(); } catch (e) {} });
          }
          if (prevVp) await page.setViewportSize(prevVp);
          const files = [
            '375-invitee-accepted.png', '390-invitee-accepted.png',
            '375-business-accepted.png', '390-business-accepted.png',
            '375-profile-header.png', '390-profile-header.png',
            '375-feed-post.png', '390-feed-post.png',
            '375-note-modal.png', '390-note-modal.png'
          ];
          files.forEach((f) => a.ok(fs.existsSync(path.join(SHOT_DIR, f)) && fs.statSync(path.join(SHOT_DIR, f)).size > 400, 'Shot exists: ' + f));
        } finally {
          await restore(page);
        }
      }
    }
  ]
};
