'use strict';

/**
 * COS-137 Feed profile pictures: a post in the news feed must show the author's
 * CURRENT profile picture (the one on their profile page), not the picture saved
 * on the post when it was posted, and not an old copy kept in this browser.
 * Mock Firestore only; no production reads or writes.
 */

const fs = require('fs');
const path = require('path');
const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const SHOTS = process.env.FEED_AVATAR_SHOTS || path.resolve(__dirname, '../../../feed-avatars-notes/shots');
const AUTHOR = 'elena_eats';

function svg(fill, label) {
  return 'data:image/svg+xml;base64,' + Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="' + fill +
    '"/><text x="50" y="60" text-anchor="middle" font-size="22" fill="#fff">' + label + '</text></svg>'
  ).toString('base64');
}
const OLD = svg('#dc2626', 'OLD');
const NEW = svg('#16a34a', 'NEW');
const LOCAL = svg('#2563eb', 'LOCAL');

function covers() {
  return [
    'handler:getPostAuthorAvatar',
    'handler:liveAuthorAvatar',
    'handler:profileDocAvatar',
    'handler:refreshAuthorCurrentAvatar',
    'handler:refreshFeedAuthorAvatars',
    'handler:renderFeed',
    'handler:viewUserProfile'
  ];
}

async function seed(page, opts) {
  return page.evaluate(({ author, postId, stamped, localCopy }) => {
    try { localStorage.removeItem('pixly_account_' + author); } catch (e) {}
    try {
      const accts = JSON.parse(localStorage.getItem('pixly_accounts') || '{}');
      delete accts[author];
      localStorage.setItem('pixly_accounts', JSON.stringify(accts));
    } catch (e) {}
    if (localCopy) localStorage.setItem('pixly_account_' + author, JSON.stringify({ username: author, avatar: localCopy }));
    window._remoteUserProfilesCache = window._remoteUserProfilesCache || {};
    delete window._remoteUserProfilesCache[author];
    window._authorCurrentAvatars = {};
    window._authorAvatarHydrateRequested = {};
    const post = {
      id: postId,
      author,
      authorName: 'Elena Eats',
      authorAvatar: stamped,
      image: stamped,
      caption: 'Sunday brunch #feedavatars',
      tags: [],
      likes: 0,
      likedBy: [],
      comments: [],
      timestamp: 'JUST NOW',
      createdAtMs: postId,
      audience: 'public'
    };
    state.posts = (state.posts || []).filter((p) => String(p.id) !== String(postId));
    state.posts.unshift(post);
    if (typeof switchMainTab === 'function') switchMainTab('feed');
    if (typeof renderFeed === 'function') renderFeed();
    return true;
  }, Object.assign({ author: AUTHOR }, opts));
}

async function readFeedAndProfile(page, postId) {
  return page.evaluate(async ({ postId, author }) => {
    if (typeof switchMainTab === 'function') switchMainTab('feed');
    if (typeof renderFeed === 'function') renderFeed();
    const card = document.querySelector('.post-card[data-post-id="' + postId + '"]');
    const img = card && card.querySelector('.open-author-profile img');
    const feedSrc = img ? img.getAttribute('src') : null;
    const post = (state.posts || []).find((p) => String(p.id) === String(postId));
    // Profile page: open the author's profile and let its live doc listener apply.
    if (typeof viewUserProfile === 'function') viewUserProfile(author);
    await new Promise((r) => setTimeout(r, 400));
    const pImg = document.getElementById('user-profile-avatar');
    const profileSrc = pImg ? pImg.getAttribute('src') : null;
    if (typeof switchMainTab === 'function') switchMainTab('feed');
    if (typeof renderFeed === 'function') renderFeed();
    const card2 = document.querySelector('.post-card[data-post-id="' + postId + '"]');
    const img2 = card2 && card2.querySelector('.open-author-profile img');
    return {
      hasCard: !!card,
      feedSrc,
      feedSrcAfterProfile: img2 ? img2.getAttribute('src') : null,
      profileSrc,
      stamped: post && post.authorAvatar
    };
  }, { postId, author: AUTHOR });
}

async function waitForFeedAvatar(page, postId, expected, ms) {
  const end = Date.now() + (ms || 5000);
  let last = null;
  while (Date.now() < end) {
    last = await page.evaluate((postId) => {
      const card = document.querySelector('.post-card[data-post-id="' + postId + '"]');
      const img = card && card.querySelector('.open-author-profile img');
      return img ? img.getAttribute('src') : null;
    }, postId);
    if (last === expected) return last;
    await page.waitForTimeout(150);
  }
  return last;
}

async function readProfileAvatar(page, author) {
  return page.evaluate(async (author) => {
    if (typeof viewUserProfile === 'function') viewUserProfile(author);
    await new Promise((r) => setTimeout(r, 1200));
    const img = document.getElementById('user-profile-avatar');
    const src = img ? img.getAttribute('src') : null;
    if (typeof switchMainTab === 'function') switchMainTab('feed');
    if (typeof renderFeed === 'function') renderFeed();
    await new Promise((r) => setTimeout(r, 300));
    return src;
  }, author);
}

module.exports = {
  name: 'Feed profile pictures match the current profile picture',
  accounts: ['personal'],
  covers: covers(),
  tests: [
    {
      name: 'Success: author changes their photo, the feed post updates to the new one and matches the profile page',
      accounts: ['personal'],
      covers: covers(),
      async run(ctx) {
        const { page, a } = ctx;
        const postId = 1796800000001;
        await page.evaluate(installPixlyMockFirestore, {
          ['users/' + AUTHOR]: { username: AUTHOR, fullName: 'Elena Eats', photoURL: NEW, avatar: OLD, lastUpdated: Date.now() }
        });
        try {
          await seed(page, { postId, stamped: OLD });
          const got = await waitForFeedAvatar(page, postId, NEW, 6000);
          a.equal(got, NEW, 'Feed card shows the author\'s current photo (photoURL), not the old one saved on the post');
          const r = await readFeedAndProfile(page, postId);
          a.equal(r.stamped, OLD, 'The photo saved on the post is not rewritten');
          a.equal(r.profileSrc, NEW, 'Profile page shows the current photo');
          a.equal(r.feedSrcAfterProfile, r.profileSrc, 'Feed and profile page show the same picture');
          fs.mkdirSync(SHOTS, { recursive: true });
          const card = page.locator('.post-card[data-post-id="' + postId + '"]');
          await card.waitFor({ state: 'visible', timeout: 5000 });
          await card.screenshot({ path: path.join(SHOTS, 'feed-avatar-after-change.png') });
        } finally {
          await page.evaluate(uninstallPixlyMockFirestore);
        }
      }
    },
    {
      name: 'Success: an old copy of the author in this browser does not beat the current cloud photo',
      accounts: ['personal'],
      covers: ['handler:getPostAuthorAvatar', 'handler:liveAuthorAvatar', 'handler:refreshAuthorCurrentAvatar'],
      async run(ctx) {
        const { page, a } = ctx;
        const postId = 1796800000002;
        await page.evaluate(installPixlyMockFirestore, {
          ['users/' + AUTHOR]: { username: AUTHOR, photoURL: NEW, avatar: NEW, lastUpdated: Date.now() }
        });
        try {
          await seed(page, { postId, stamped: OLD, localCopy: LOCAL });
          const got = await waitForFeedAvatar(page, postId, NEW, 6000);
          a.equal(got, NEW, 'Feed card shows the current cloud photo over the browser copy and the saved post photo');
          const r = await readFeedAndProfile(page, postId);
          a.equal(r.profileSrc, NEW, 'Profile page shows the current photo');
          a.equal(r.feedSrcAfterProfile, NEW, 'Feed still matches the profile page');
        } finally {
          await page.evaluate(uninstallPixlyMockFirestore);
        }
      }
    },
    {
      name: 'Failure: author with no profile photo falls back, and a deleted or unknown author does not break the feed',
      accounts: ['personal'],
      covers: ['handler:getPostAuthorAvatar', 'handler:liveAuthorAvatar', 'handler:refreshAuthorCurrentAvatar'],
      async run(ctx) {
        const { page, a } = ctx;
        const postId = 1796800000003;
        const goneId = 1796800000004;
        await page.evaluate(installPixlyMockFirestore, {
          ['users/' + AUTHOR]: { username: AUTHOR, fullName: 'Elena Eats', lastUpdated: Date.now() }
        });
        try {
          await seed(page, { postId, stamped: OLD });
          await page.evaluate(({ goneId }) => {
            state.posts.unshift({ id: goneId, author: 'deleted_person_xyz', authorName: 'Gone', authorAvatar: '', image: '', caption: 'gone', tags: [], likes: 0, likedBy: [], comments: [], timestamp: 'JUST NOW', createdAtMs: goneId, audience: 'public' });
            renderFeed();
          }, { goneId });
          await page.waitForTimeout(1200);
          const r = await page.evaluate(({ postId, goneId }) => {
            const src = (id) => {
              const card = document.querySelector('.post-card[data-post-id="' + id + '"]');
              const img = card && card.querySelector('.open-author-profile img');
              return img ? img.getAttribute('src') : null;
            };
            let threw = null;
            let resolvedGone = null;
            try { resolvedGone = getPostAuthorAvatar({ author: 'deleted_person_xyz', authorAvatar: '' }); } catch (e) { threw = String(e && e.message || e); }
            return { feedSrc: src(postId), goneSrc: src(goneId), threw, resolvedGone, blank: NEUTRAL_BLANK_AVATAR, community0: COMMUNITY_IMAGES[0] };
          }, { postId, goneId });
          a.equal(r.threw, null, 'Unknown/deleted author does not throw');
          // Bradley's rule: the feed shows the author's true CURRENT picture. If the author has no
          // profile photo any more, the feed must match the profile page, not keep the old picture
          // saved on the post.
          const prof = await readProfileAvatar(page, AUTHOR);
          a.ok(prof && prof !== OLD, 'Profile page does not show the old picture saved on the post');
          a.equal(r.feedSrc, prof, 'No profile photo: the feed matches the profile page');
          a.ok(r.feedSrc !== OLD, 'No profile photo: the feed does not keep the old picture saved on the post');
          a.ok(!!r.goneSrc, 'Deleted/unknown author still gets a fallback picture on the feed card');
          a.ok(!!r.resolvedGone, 'Deleted/unknown author resolves to a fallback image');
          const goneProf = await readProfileAvatar(page, 'deleted_person_xyz');
          a.ok(!!goneProf, 'Deleted/unknown author profile still renders a fallback picture');
        } finally {
          await page.evaluate(uninstallPixlyMockFirestore);
        }
      }
    },
    {
      name: 'Success: a newer profile cache beats an older users-directory copy',
      accounts: ['personal'],
      covers: ['handler:liveAuthorAvatar', 'handler:profileDocAvatar'],
      async run(ctx) {
        const { page, a } = ctx;
        const r = await page.evaluate(({ author, oldAv, newAv }) => {
          window._authorCurrentAvatars = {};
          const t = Date.now();
          window._remoteUserProfilesCache = window._remoteUserProfilesCache || {};
          window._remoteUserProfilesCache[author] = { username: author, photoURL: newAv, avatar: newAv, lastUpdated: t };
          const users = new Map();
          users.set(author, { username: author, avatar: oldAv, photoURL: oldAv, lastUpdated: t - 600000 });
          window._exploreUserDir = { at: t - 600000, users, notes: [] };
          const a1 = liveAuthorAvatar(author);
          // Directory newer than the cache
          users.set(author, { username: author, avatar: newAv, photoURL: newAv, lastUpdated: t + 1000 });
          window._remoteUserProfilesCache[author] = { username: author, photoURL: oldAv, avatar: oldAv, lastUpdated: t - 600000 };
          const a2 = liveAuthorAvatar(author);
          return { a1, a2 };
        }, { author: AUTHOR, oldAv: OLD, newAv: NEW });
        a.equal(r.a1, NEW, 'Newer profile cache wins over an older directory copy');
        a.equal(r.a2, NEW, 'Newer directory copy wins over an older profile cache');
      }
    },
    {
      name: 'Success: a stock picture saved on the author\'s profile shows the same in the feed and on the profile page',
      accounts: ['personal'],
      covers: ['handler:getPostAuthorAvatar', 'handler:liveAuthorAvatar', 'handler:profileDocAvatar'],
      async run(ctx) {
        const { page, a } = ctx;
        const postId = 1796800000005;
        const stock = await page.evaluate(() => COMMUNITY_IMAGES[2] || COMMUNITY_IMAGES[0]);
        await page.evaluate(installPixlyMockFirestore, {
          ['users/' + AUTHOR]: { username: AUTHOR, fullName: 'Elena Eats', photoURL: stock, avatar: stock, lastUpdated: Date.now() }
        });
        try {
          await seed(page, { postId, stamped: OLD });
          await page.evaluate(async ({ author }) => {
            window._authorCurrentAvatars = {};
            await refreshAuthorCurrentAvatar(author, true);
            renderFeed();
          }, { author: AUTHOR });
          await page.waitForTimeout(800);
          const feed = await page.evaluate((postId) => {
            const card = document.querySelector('.post-card[data-post-id="' + postId + '"]');
            const img = card && card.querySelector('.open-author-profile img');
            return img ? img.getAttribute('src') : null;
          }, postId);
          const prof = await readProfileAvatar(page, AUTHOR);
          a.equal(prof, stock, 'Profile page shows the stock picture saved on the profile');
          a.equal(feed, prof, 'Feed shows the same stock picture as the profile page');
        } finally {
          await page.evaluate(uninstallPixlyMockFirestore);
        }
      }
    },
  ]
};
