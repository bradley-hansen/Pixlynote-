'use strict';

/**
 * Profile Replies tab Delete: confirm before deleting.
 * Cancel, Escape and backdrop keep the comment; Confirm removes it from the
 * Replies tab and from the post's comments with immediate feedback;
 * a failed cloud write shows an error and keeps the comment.
 * Firestore is the in-page mock (tests/helpers/mock-firestore.js); nothing reaches production.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

async function openRepliesTab(page, h) {
  await page.evaluate(() => {
    document.querySelectorAll('[role="dialog"]').forEach((el) => {
      el.classList.add('hidden');
      if (el.style) el.style.display = 'none';
    });
    if (typeof switchMainTab === 'function') switchMainTab('profile');
    const profile = document.getElementById('tab-profile');
    if (profile) {
      profile.classList.remove('hidden');
      if (profile.style) profile.style.display = '';
    }
    const replies = document.getElementById('profile-replies-container');
    const btn = document.getElementById('tab-btn-replies');
    if (typeof window.activateOwnerProfileSubTab === 'function') {
      window.activateOwnerProfileSubTab(btn, replies);
    } else if (btn) {
      btn.click();
    }
    if (replies) {
      replies.classList.remove('hidden');
      if (replies.style) replies.style.display = '';
    }
  });
  await page.waitForTimeout(150);
  const opened = await page.evaluate(() => {
    const profile = document.getElementById('tab-profile');
    const tab = document.getElementById('profile-replies-container');
    const list = document.getElementById('replies-list');
    const profileOk = !!(profile && !profile.classList.contains('hidden') && (profile.style.display || '') !== 'none');
    const tabOk = !!(tab && !tab.classList.contains('hidden') && (tab.style.display || '') !== 'none');
    const cs = tab ? getComputedStyle(tab) : null;
    const shown = !!(cs && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0');
    return !!(list && profileOk && tabOk && shown);
  });
  if (!opened) throw new Error('Profile Replies tab did not open');
}

async function seedOtherPostComment(page, text) {
  return page.evaluate((t) => {
    const me = (typeof normalizeUsername === 'function')
      ? normalizeUsername(state.currentUser.username)
      : String((state.currentUser && state.currentUser.username) || '').toLowerCase().replace(/^@/, '');
    const postId = 'prd_' + Date.now();
    const commentId = 'prc_' + Date.now();
    const post = {
      id: postId,
      author: 'sushi_artisan',
      authorName: 'Sushi Artisan',
      authorPrivate: false,
      audience: 'public',
      image: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
      caption: 'Lunch set',
      comments: [{
        id: commentId,
        user: me,
        text: t,
        timestamp: 'Just now',
        createdAtMs: Date.now(),
        likedBy: [],
        replies: []
      }]
    };
    window.__prdSnap = {
      posts: (state.posts || []).slice(),
      explorePosts: (state.explorePosts || []).slice(),
      exploreArchiveHad: !!(state.explorePostsArchive instanceof Map),
      deletedReplyIds: state.deletedReplyIds ? new Set(Array.from(state.deletedReplyIds)) : new Set(),
      lastMap: window._lastRemoteCommentsMap ? JSON.parse(JSON.stringify(window._lastRemoteCommentsMap)) : null,
      toast: window.showToast
    };
    window.__prdToasts = [];
    const orig = window.showToast;
    window.showToast = function (m) { window.__prdToasts.push(String(m || '')); try { return orig.apply(this, arguments); } catch (e) {} };
    // Put the post only in the explore archive — not state.posts / state.explorePosts —
    // which is the path where the old handler never redrew the list.
    if (!(state.explorePostsArchive instanceof Map)) state.explorePostsArchive = new Map();
    state.explorePostsArchive.set(String(postId), post);
    window._lastRemoteCommentsMap = window._lastRemoteCommentsMap || {};
    window._lastRemoteCommentsMap['post:' + String(postId)] = post.comments.slice();
    if (typeof renderReplies === 'function') renderReplies();
    return { me, postId, commentId, text: t };
  }, text);
}

async function restoreSeed(page) {
  await page.evaluate(() => {
    const s = window.__prdSnap;
    if (!s) return;
    state.posts = s.posts;
    state.explorePosts = s.explorePosts;
    state.deletedReplyIds = s.deletedReplyIds;
    if (s.lastMap) window._lastRemoteCommentsMap = s.lastMap;
    window.showToast = s.toast;
    try { if (typeof persistState === 'function') persistState(); } catch (e) {}
    try { if (typeof renderReplies === 'function') renderReplies(); } catch (e) {}
  }).catch(() => {});
  try { await page.evaluate(uninstallPixlyMockFirestore); } catch (e) {}
}

async function clickDelete(page, postId, commentId) {
  const clicked = await page.evaluate(({ postId, commentId }) => {
    const btn = document.querySelector(
      '#replies-list .btn-delete-profile-reply[data-target-id="' + postId + '"][data-comment-id="' + commentId + '"]'
    );
    if (!btn) return false;
    try { btn.closest('.reply-item') && btn.closest('.reply-item').scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) {}
    btn.click();
    return true;
  }, { postId: String(postId), commentId: String(commentId) });
  if (!clicked) throw new Error('Delete button for comment ' + commentId + ' was not in the Replies list');
  await page.waitForTimeout(120);
}

async function modalCopy(page) {
  return page.evaluate(() => {
    const m = document.getElementById('modal-delete-comment-confirm');
    const open = !!(m && !m.classList.contains('hidden') && getComputedStyle(m).display !== 'none');
    const confirmBtn = document.getElementById('btn-confirm-delete-comment');
    return {
      open,
      title: ((document.getElementById('delete-comment-confirm-title') || {}).textContent || '').trim(),
      body: ((document.getElementById('delete-comment-confirm-body') || {}).textContent || '').trim(),
      cancel: !!(document.getElementById('btn-cancel-delete-comment')),
      del: !!confirmBtn,
      confirmLabel: confirmBtn ? String(confirmBtn.textContent || '').trim() : '',
      confirmDisabled: !!(confirmBtn && confirmBtn.disabled),
      pending: window._pendingDeleteProfileReply || null
    };
  });
}

const cardVisible = (page, postId, commentId) => page.evaluate(({ postId, commentId }) => {
  const card = document.querySelector('#replies-list .reply-item[data-target-id="' + postId + '"][data-comment-id="' + commentId + '"]');
  if (!card) return false;
  const cs = getComputedStyle(card);
  return cs.display !== 'none' && cs.visibility !== 'hidden';
}, { postId: String(postId), commentId: String(commentId) });

const hasLocalComment = (page, postId, commentId) => page.evaluate(({ postId, commentId }) => {
  const lists = [];
  (state.posts || []).forEach((p) => lists.push(p));
  (state.explorePosts || []).forEach((p) => lists.push(p));
  if (state.explorePostsArchive instanceof Map) state.explorePostsArchive.forEach((p) => lists.push(p));
  const post = lists.find((p) => p && String(p.id) === String(postId));
  const inPost = !!(post && Array.isArray(post.comments) && post.comments.some((c) => String(c.id) === String(commentId)));
  const map = window._lastRemoteCommentsMap || {};
  const mapped = map['post:' + String(postId)] || [];
  const inMap = mapped.some((c) => String(c.id) === String(commentId));
  const tombstoned = !!(state.deletedReplyIds && (state.deletedReplyIds.has(String(commentId)) || state.deletedReplyIds.has(Number(commentId))));
  return { inPost, inMap, tombstoned, local: inPost || inMap };
}, { postId: String(postId), commentId: String(commentId) });

const readCloud = (page, postId, commentId, me) => page.evaluate(({ postId, commentId, me }) => {
  const cloudPost = (window.__pfs && window.__pfs.docs['posts/' + postId]) || {};
  const comments = cloudPost.comments || [];
  return {
    cloud: comments.some((c) => String(c.id) === String(commentId)),
    writes: (window.__pfs && window.__pfs.writes || []).length,
    commentWrites: ((window.__pfs && window.__pfs.writes) || []).filter((w) => w.path === 'posts/' + postId).length,
    toasts: (window.__prdToasts || []).slice(),
    tombstoneCloud: !!(window.__pfs && window.__pfs.docs['users/' + me] && Array.isArray(window.__pfs.docs['users/' + me].deletedReplyIds)
      && window.__pfs.docs['users/' + me].deletedReplyIds.map(String).includes(String(commentId)))
  };
}, { postId: String(postId), commentId: String(commentId), me });

// --- Missing / demo post cases (posts/{id} does not exist in Firestore) ---
// Production rules (checked in the emulator): reading a posts/{id} doc that does not exist is
// permission-denied, and writing one would be a denied create.
async function seedDemoPostComment(page, postId, text) {
  return page.evaluate(({ postId, t }) => {
    const me = normalizeUsername(state.currentUser.username);
    const post = getPostById(postId);
    if (!post) throw new Error('demo post ' + postId + ' not found');
    const commentId = 'dmc_' + Date.now();
    const c = { id: commentId, user: me, text: t, timestamp: 'Nov 13', createdAtMs: Date.now(), likedBy: [], replies: [] };
    post.comments = [c];
    if (!(state.explorePostsArchive instanceof Map)) state.explorePostsArchive = new Map();
    state.explorePostsArchive.set(String(post.id), post);
    window.__prdSnap = window.__prdSnap || {
      posts: (state.posts || []).slice(),
      explorePosts: (state.explorePosts || []).slice(),
      deletedReplyIds: state.deletedReplyIds ? new Set(Array.from(state.deletedReplyIds)) : new Set(),
      lastMap: window._lastRemoteCommentsMap ? JSON.parse(JSON.stringify(window._lastRemoteCommentsMap)) : null,
      toast: window.showToast
    };
    window._lastRemoteCommentsMap = window._lastRemoteCommentsMap || {};
    window._lastRemoteCommentsMap['post:' + String(post.id)] = [c];
    window.__prdToasts = [];
    const orig = window.__prdSnap.toast;
    window.showToast = function (m) { window.__prdToasts.push(String(m || '')); try { return orig.apply(this, arguments); } catch (e) {} };
    renderReplies();
    return { me, postId: String(post.id), commentId, text: t, author: post.author };
  }, { postId: String(postId), t: text });
}

// mode: 'deny' = getDoc on a missing post throws permission-denied (production rules);
//       'absent' = getDoc on a missing post resolves with exists() === false;
//       'unavailable' = getDoc throws unavailable (offline).
async function installRulesLikeMock(page, seed, mode) {
  await page.evaluate(installPixlyMockFirestore, seed);
  await page.evaluate((mode) => {
    const fb = window.firebase;
    const g = fb.getDoc;
    const sd = fb.setDoc;
    const err = (code) => { const e = new Error('mock ' + code); e.code = code; return e; };
    const missingPost = (ref) => ref && /^posts\//.test(ref.path) && window.__pfs.docs[ref.path] === undefined;
    fb.getDoc = async (ref) => {
      if (missingPost(ref)) {
        if (mode === 'deny') throw err('permission-denied');
        if (mode === 'unavailable') throw err('unavailable');
      }
      return g(ref);
    };
    fb.setDoc = (ref, data, opts) => {
      if (missingPost(ref)) return Promise.reject(err('permission-denied'));
      if (window.__pfs.failUserTombstone && ref && /^users\/[^/]+$/.test(ref.path) && data && Object.prototype.hasOwnProperty.call(data, 'deletedReplyIds')) {
        return Promise.reject(err('permission-denied'));
      }
      return sd(ref, data, opts);
    };
  }, mode);
}

const readMissingPostCloud = (page, postId, commentId, me) => page.evaluate(({ postId, commentId, me }) => {
  const pfs = window.__pfs || { docs: {}, writes: [] };
  const user = pfs.docs['users/' + me] || {};
  return {
    postDocCreated: pfs.docs['posts/' + postId] !== undefined,
    postWrites: pfs.writes.filter((w) => w.path === 'posts/' + postId).length,
    tombstoneCloud: Array.isArray(user.deletedReplyIds) && user.deletedReplyIds.map(String).includes(String(commentId)),
    toasts: (window.__prdToasts || []).slice()
  };
}, { postId: String(postId), commentId: String(commentId), me });

// Simulated reload: keep the mock "cloud" docs, reload the page (localStorage survives),
// sign back in, reinstall the same cloud, hydrate deletedReplyIds + commentsMap from it, redraw.
async function simulatedReload(page, h, account, seeded, mode) {
  const cloud = await page.evaluate(() => JSON.parse(JSON.stringify(window.__pfs.docs)));
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.renderReplies === 'function' && typeof window.getPostById === 'function', null, { timeout: 45000 });
  await h.loginAs(page, account);
  await page.waitForTimeout(500);
  await installRulesLikeMock(page, cloud, mode);
  await page.evaluate(({ postId, commentId, text, me }) => {
    // The demo post itself is rebuilt by the app; re-attach the comment the way the saved
    // comments overlay does, then apply what the cloud has for this account.
    const post = getPostById(postId);
    const user = (window.__pfs.docs['users/' + me]) || {};
    if (typeof applyCloudTombstones === 'function') applyCloudTombstones(user);
    if (user.commentsMap && typeof applyCommentsMap === 'function') applyCommentsMap(JSON.parse(JSON.stringify(user.commentsMap)));
    // Worst case for the reload: the comment is back in the saved comments copy (e.g. a stale
    // cloud commentsMap), so only deletedReplyIds can keep it hidden.
    if (post) {
      const saved = (window._lastRemoteCommentsMap || {})['post:' + postId] || [];
      if (!saved.some((c) => String(c.id) === String(commentId))) {
        window._lastRemoteCommentsMap = window._lastRemoteCommentsMap || {};
        window._lastRemoteCommentsMap['post:' + postId] = saved.concat([{ id: commentId, user: me, text, timestamp: 'Nov 13', replies: [] }]);
      }
    }
  }, seeded);
  await openRepliesTab(page, h);
}

module.exports = {
  name: 'Confirm before deleting a Replies-tab comment',
  tests: [
    {
      name: 'Delete reply: Cancel keeps the comment',
      accounts: ['personal'],
      covers: [
        'el:#modal-delete-comment-confirm',
        'el:#btn-cancel-delete-comment',
        'el:#btn-confirm-delete-comment',
        'el:#delete-comment-confirm-title',
        'el:#delete-comment-confirm-body',
        'handler:requestDeleteProfileReplyConfirm',
        'handler:cancelDeleteProfileReplyConfirm',
        'listener:#btn-cancel-delete-comment:click'
      ],
      async run({ page, h, a }) {
        await openRepliesTab(page, h);
        const seeded = await seedOtherPostComment(page, 'Cancel-delete-reply 🙏 ' + Date.now());
        try {
          a.ok(await cardVisible(page, seeded.postId, seeded.commentId), 'Seeded comment is on the Replies tab');
          await clickDelete(page, seeded.postId, seeded.commentId);
          const copy = await modalCopy(page);
          a.ok(copy.open, 'Confirm modal opens');
          a.ok(/delete this comment/i.test(copy.title), 'Title asks to delete this comment: ' + copy.title);
          a.ok(/can.t be undone/i.test(copy.body), 'Body says this cannot be undone');
          a.ok(copy.cancel && copy.del, 'Cancel and Delete buttons are present');
          a.ok(await cardVisible(page, seeded.postId, seeded.commentId), 'Comment is not deleted before confirming');
          await page.click('#btn-cancel-delete-comment');
          await page.waitForTimeout(80);
          a.ok(!(await h.isVisible(page, '#modal-delete-comment-confirm')), 'Cancel closes the modal');
          a.ok(await cardVisible(page, seeded.postId, seeded.commentId), 'Cancel keeps the comment on the Replies tab');
          const local = await hasLocalComment(page, seeded.postId, seeded.commentId);
          a.ok(local.local && !local.tombstoned, 'Cancel does not remove the comment from the post');
        } finally {
          await restoreSeed(page);
        }
      }
    },
    {
      name: 'Delete reply: Confirm removes it from the Replies tab and the post',
      accounts: ['personal'],
      covers: [
        'handler:confirmDeleteProfileReplyConfirm',
        'handler:deleteProfileReplyItem',
        'listener:#btn-confirm-delete-comment:click'
      ],
      async run({ page, h, a }) {
        await openRepliesTab(page, h);
        const seeded = await seedOtherPostComment(page, 'Confirm-delete-reply 🙏 ' + Date.now());
        try {
          await page.evaluate(installPixlyMockFirestore, {
            ['posts/' + seeded.postId]: {
              id: seeded.postId,
              author: 'sushi_artisan',
              authorPrivate: false,
              comments: [{ id: seeded.commentId, user: seeded.me, text: seeded.text, replies: [] }]
            },
            ['users/' + seeded.me]: { username: seeded.me, deletedReplyIds: [] }
          });
          await clickDelete(page, seeded.postId, seeded.commentId);
          a.ok(await h.isVisible(page, '#modal-delete-comment-confirm'), 'Confirm modal opens');
          const during = await page.evaluate(() => new Promise((resolve) => {
            const btn = document.getElementById('btn-confirm-delete-comment');
            const labelBefore = btn ? String(btn.textContent || '').trim() : '';
            let resolved = false;
            const finish = () => {
              if (resolved) return;
              resolved = true;
              resolve({
                labelBefore,
                labelAfter: btn ? String(btn.textContent || '').trim() : '',
                disabled: !!(btn && btn.disabled),
                cardDeleting: Array.from(document.querySelectorAll('#replies-list .btn-delete-profile-reply')).some((b) => /deleting/i.test(String(b.textContent || '')))
              });
            };
            const obs = new MutationObserver(() => {
              if ((btn && btn.disabled) || (btn && /deleting/i.test(String(btn.textContent || '')))) finish();
            });
            if (btn) obs.observe(btn, { childList: true, characterData: true, subtree: true, attributes: true });
            setTimeout(finish, 400);
            btn.click();
          }));
          a.ok(/deleting/i.test(during.labelAfter) || during.disabled, 'Confirm shows a deleting state: ' + JSON.stringify(during));
          await page.waitForTimeout(400);
          a.ok(!(await cardVisible(page, seeded.postId, seeded.commentId)), 'Confirm removes the card from the Replies tab');
          const local = await hasLocalComment(page, seeded.postId, seeded.commentId);
          a.ok(!local.inPost && !local.inMap, 'Comment is gone from the post locally: ' + JSON.stringify(local));
          a.ok(local.tombstoned, 'The comment id is recorded as deleted');
          const r = await readCloud(page, seeded.postId, seeded.commentId, seeded.me);
          a.ok(!r.cloud && r.commentWrites >= 1, 'The cloud post no longer has the comment: ' + JSON.stringify(r));
          a.ok(!(await h.isVisible(page, '#modal-delete-comment-confirm')), 'Modal closes after Delete');
          a.ok(r.toasts.some((t) => /reply deleted/i.test(t)), 'Says Reply deleted: ' + JSON.stringify(r.toasts));
        } finally {
          await restoreSeed(page);
        }
      }
    },
    {
      name: 'Delete reply: Escape and backdrop cancel without deleting',
      accounts: ['personal'],
      covers: ['listener:#modal-delete-comment-confirm:click'],
      async run({ page, h, a }) {
        await openRepliesTab(page, h);
        const seeded = await seedOtherPostComment(page, 'Escape-delete-reply ' + Date.now());
        try {
          await clickDelete(page, seeded.postId, seeded.commentId);
          a.ok(await h.isVisible(page, '#modal-delete-comment-confirm'), 'Confirm modal opens');
          await page.keyboard.press('Escape');
          await page.waitForTimeout(80);
          a.ok(!(await h.isVisible(page, '#modal-delete-comment-confirm')) && await cardVisible(page, seeded.postId, seeded.commentId), 'Escape closes and keeps the comment');

          await clickDelete(page, seeded.postId, seeded.commentId);
          a.ok(await h.isVisible(page, '#modal-delete-comment-confirm'), 'Confirm modal reopens');
          await page.mouse.click(5, 5);
          await page.waitForTimeout(80);
          a.ok(!(await h.isVisible(page, '#modal-delete-comment-confirm')) && await cardVisible(page, seeded.postId, seeded.commentId), 'Backdrop click closes and keeps the comment');
        } finally {
          await restoreSeed(page);
        }
      }
    },
    {
      name: 'Delete reply: when the delete fails, the app shows an error and keeps the comment',
      accounts: ['personal'],
      covers: ['handler:deleteProfileReplyItem'],
      async run({ page, h, a }) {
        await openRepliesTab(page, h);
        const seeded = await seedOtherPostComment(page, 'Fail-delete-reply ' + Date.now());
        try {
          await page.evaluate(installPixlyMockFirestore, {
            ['posts/' + seeded.postId]: {
              id: seeded.postId,
              author: 'sushi_artisan',
              authorPrivate: false,
              comments: [{ id: seeded.commentId, user: seeded.me, text: seeded.text, replies: [] }]
            },
            ['users/' + seeded.me]: { username: seeded.me, deletedReplyIds: [] }
          });
          await page.evaluate(() => { window.__pfs.failWrites = true; });
          await clickDelete(page, seeded.postId, seeded.commentId);
          await page.click('#btn-confirm-delete-comment');
          await page.waitForTimeout(400);
          const r = await readCloud(page, seeded.postId, seeded.commentId, seeded.me);
          if (!r.cloud) throw new Error('PRECONDITION (not the bug): the mock was told to fail writes but the cloud copy changed: ' + JSON.stringify(r));
          a.ok(!r.toasts.some((t) => /reply deleted/i.test(t) && !/couldn.t delete/i.test(t)), 'Must not say Reply deleted when the cloud still has it, got ' + JSON.stringify(r.toasts));
          a.ok(r.toasts.some((t) => /couldn.t delete the comment/i.test(t)), 'Shows an error: ' + JSON.stringify(r.toasts));
          const local = await hasLocalComment(page, seeded.postId, seeded.commentId);
          a.ok(local.local, 'The comment is still on this device: ' + JSON.stringify(local));
          a.ok(await cardVisible(page, seeded.postId, seeded.commentId), 'The comment is still visible after a failed delete');
        } finally {
          await restoreSeed(page);
        }
      }
    },
    {
      name: 'Delete reply: comment on a built-in demo post (2061 @aurora_hunter) deletes cleanly when the missing post read is denied',
      accounts: ['personal'],
      covers: ['handler:deleteProfileReplyItem', 'handler:persistProfileReplyDeleteToCloud'],
      async run({ page, h, a, account }) {
        await openRepliesTab(page, h);
        const seeded = await seedDemoPostComment(page, 2061, '🙏 demo ' + Date.now());
        try {
          a.ok(seeded.author === 'aurora_hunter', 'Demo post 2061 is @aurora_hunter: ' + seeded.author);
          a.ok(await cardVisible(page, seeded.postId, seeded.commentId), 'Demo post comment shows on the Replies tab');
          await installRulesLikeMock(page, { ['users/' + seeded.me]: { username: seeded.me, deletedReplyIds: [] } }, 'deny');
          await clickDelete(page, seeded.postId, seeded.commentId);
          await page.click('#btn-confirm-delete-comment');
          await page.waitForTimeout(600);
          const r = await readMissingPostCloud(page, seeded.postId, seeded.commentId, seeded.me);
          a.ok(!(await cardVisible(page, seeded.postId, seeded.commentId)), 'Comment disappears from the Replies tab');
          await page.waitForTimeout(1500);
          a.ok(!(await cardVisible(page, seeded.postId, seeded.commentId)), 'Comment stays gone (does not reappear a second later)');
          a.ok(r.tombstoneCloud, 'deletedReplyIds is saved to users/{me}: ' + JSON.stringify(r));
          a.ok(!r.postDocCreated && r.postWrites === 0, 'No posts/{id} doc is created or written for the demo post: ' + JSON.stringify(r));
          a.ok(!r.toasts.some((t) => /couldn.t delete/i.test(t)), 'No error toast: ' + JSON.stringify(r.toasts));
          a.ok(r.toasts.some((t) => /reply deleted/i.test(t)), 'Says Reply deleted: ' + JSON.stringify(r.toasts));
          const local = await hasLocalComment(page, seeded.postId, seeded.commentId);
          a.ok(local.tombstoned, 'The comment id is recorded as deleted on this device');
          await simulatedReload(page, h, account, seeded, 'deny');
          const after = await page.evaluate((cid) => ({
            tomb: !!(state.deletedReplyIds && (state.deletedReplyIds.has(String(cid)))),
            collected: collectProfileReplies(normalizeUsername(state.currentUser.username)).some((i) => String(i.commentId) === String(cid) || String(i.replyId) === String(cid))
          }), seeded.commentId);
          const srcBack = await page.evaluate((pid) => JSON.stringify((window._lastRemoteCommentsMap || {})['post:' + pid] || []), seeded.postId);
          a.ok(srcBack.includes(String(seeded.commentId)), 'Reload check precondition: the comment is back in the saved comments copy, so only deletedReplyIds hides it: ' + srcBack);
          a.ok(after.tomb, 'After a simulated reload, deletedReplyIds still has the comment (from local save or cloud): ' + JSON.stringify(after));
          a.ok(!after.collected && !(await cardVisible(page, seeded.postId, seeded.commentId)), 'After a simulated reload, the comment is still gone from the Replies tab: ' + JSON.stringify(after));
        } finally {
          await restoreSeed(page);
        }
      }
    },
    {
      name: 'Delete reply: comment on a missing post (read returns not found) deletes cleanly and saves deletedReplyIds',
      accounts: ['personal'],
      covers: ['handler:persistProfileReplyDeleteToCloud'],
      async run({ page, h, a }) {
        await openRepliesTab(page, h);
        const seeded = await seedOtherPostComment(page, 'Missing-post-delete ' + Date.now());
        try {
          await installRulesLikeMock(page, { ['users/' + seeded.me]: { username: seeded.me, deletedReplyIds: [] } }, 'absent');
          await clickDelete(page, seeded.postId, seeded.commentId);
          await page.click('#btn-confirm-delete-comment');
          await page.waitForTimeout(1500);
          const r = await readMissingPostCloud(page, seeded.postId, seeded.commentId, seeded.me);
          a.ok(!(await cardVisible(page, seeded.postId, seeded.commentId)), 'Comment is gone from the Replies tab');
          a.ok(r.tombstoneCloud, 'deletedReplyIds is saved to users/{me}: ' + JSON.stringify(r));
          a.ok(!r.postDocCreated && r.postWrites === 0, 'No posts/{id} doc is created: ' + JSON.stringify(r));
          a.ok(!r.toasts.some((t) => /couldn.t delete/i.test(t)), 'No error toast: ' + JSON.stringify(r.toasts));
          const local = await hasLocalComment(page, seeded.postId, seeded.commentId);
          a.ok(local.tombstoned && !local.local, 'Removed locally and recorded as deleted: ' + JSON.stringify(local));
        } finally {
          await restoreSeed(page);
        }
      }
    },
    {
      name: 'Delete reply: comment on an existing real post still updates the post doc and saves deletedReplyIds',
      accounts: ['personal'],
      covers: ['handler:persistProfileReplyDeleteToCloud'],
      async run({ page, h, a }) {
        await openRepliesTab(page, h);
        const seeded = await seedOtherPostComment(page, 'Real-post-delete ' + Date.now());
        try {
          await installRulesLikeMock(page, {
            ['posts/' + seeded.postId]: { id: seeded.postId, author: 'sushi_artisan', authorPrivate: false, comments: [{ id: seeded.commentId, user: seeded.me, text: seeded.text, replies: [] }] },
            ['users/' + seeded.me]: { username: seeded.me, deletedReplyIds: [] }
          }, 'deny');
          await clickDelete(page, seeded.postId, seeded.commentId);
          await page.click('#btn-confirm-delete-comment');
          await page.waitForTimeout(800);
          const r = await readCloud(page, seeded.postId, seeded.commentId, seeded.me);
          a.ok(!(await cardVisible(page, seeded.postId, seeded.commentId)), 'Comment is gone from the Replies tab');
          a.ok(!r.cloud && r.commentWrites >= 1, 'The cloud post doc was updated and no longer has the comment: ' + JSON.stringify(r));
          a.ok(r.tombstoneCloud, 'deletedReplyIds is saved to users/{me}: ' + JSON.stringify(r));
          a.ok(!r.toasts.some((t) => /couldn.t delete/i.test(t)), 'No error toast: ' + JSON.stringify(r.toasts));
        } finally {
          await restoreSeed(page);
        }
      }
    },
    {
      name: 'Delete reply: when reading the post fails offline (unavailable), the app rolls back and shows an error',
      accounts: ['personal'],
      covers: ['handler:deleteProfileReplyItem', 'handler:persistProfileReplyDeleteToCloud'],
      async run({ page, h, a }) {
        await openRepliesTab(page, h);
        const seeded = await seedDemoPostComment(page, 2061, 'Offline-delete ' + Date.now());
        try {
          await installRulesLikeMock(page, { ['users/' + seeded.me]: { username: seeded.me, deletedReplyIds: [] } }, 'unavailable');
          await clickDelete(page, seeded.postId, seeded.commentId);
          await page.click('#btn-confirm-delete-comment');
          await page.waitForTimeout(800);
          const r = await readMissingPostCloud(page, seeded.postId, seeded.commentId, seeded.me);
          a.ok(r.toasts.some((t) => /couldn.t delete the comment/i.test(t)), 'Shows an error: ' + JSON.stringify(r.toasts));
          a.ok(!r.toasts.some((t) => /^reply deleted/i.test(t)), 'Does not say Reply deleted: ' + JSON.stringify(r.toasts));
          a.ok(await cardVisible(page, seeded.postId, seeded.commentId), 'The comment is back on the Replies tab');
          const local = await hasLocalComment(page, seeded.postId, seeded.commentId);
          a.ok(!local.tombstoned, 'deletedReplyIds is restored (comment not marked deleted): ' + JSON.stringify(local));
          a.ok(!r.tombstoneCloud, 'Nothing was saved to users/{me} deletedReplyIds');
        } finally {
          await restoreSeed(page);
        }
      }
    },
    {
      name: 'Delete reply: when saving deletedReplyIds to users/{me} fails, the app rolls back and shows an error',
      accounts: ['personal'],
      covers: ['handler:deleteProfileReplyItem'],
      async run({ page, h, a }) {
        await openRepliesTab(page, h);
        const seeded = await seedDemoPostComment(page, 2021, 'Tombstone-save-fails ' + Date.now());
        try {
          await installRulesLikeMock(page, { ['users/' + seeded.me]: { username: seeded.me, deletedReplyIds: [] } }, 'deny');
          await page.evaluate(() => { window.__pfs.failUserTombstone = true; });
          await clickDelete(page, seeded.postId, seeded.commentId);
          await page.click('#btn-confirm-delete-comment');
          await page.waitForTimeout(800);
          const r = await readMissingPostCloud(page, seeded.postId, seeded.commentId, seeded.me);
          a.ok(r.toasts.some((t) => /couldn.t delete the comment/i.test(t)), 'Shows an error: ' + JSON.stringify(r.toasts));
          a.ok(await cardVisible(page, seeded.postId, seeded.commentId), 'The comment is back on the Replies tab');
          const local = await hasLocalComment(page, seeded.postId, seeded.commentId);
          a.ok(!local.tombstoned, 'deletedReplyIds is restored: ' + JSON.stringify(local));
        } finally {
          await restoreSeed(page);
        }
      }
    }
  ]
};
