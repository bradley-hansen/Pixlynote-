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
    }
  ]
};
