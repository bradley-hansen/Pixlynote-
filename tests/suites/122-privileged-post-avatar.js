'use strict';

/**
 * Privileged Access posts must show the owner account's current profile photo,
 * not a stock community placeholder (usd.daily's feed card was a blue gradient
 * circle). Existing posts heal from the stamped authorAvatar or the author's
 * live profile cache — no live data write. Mock / in-memory only.
 */

const fs = require('fs');
const path = require('path');

const SHOTS = path.resolve(__dirname, '../../shots');
const OWNER = 'usd.daily';
const DELEGATE = 'grokbot_tester2';
const OWNER_AVATAR = 'data:image/svg+xml;base64,' + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#dc2626"/><text x="50" y="62" text-anchor="middle" font-size="36" fill="#fff" font-family="sans-serif">UD</text></svg>'
).toString('base64');
const NEW_AVATAR = 'data:image/svg+xml;base64,' + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#16a34a"/><text x="50" y="62" text-anchor="middle" font-size="36" fill="#fff" font-family="sans-serif">NEW</text></svg>'
).toString('base64');
const NORMAL_AVATAR = 'data:image/svg+xml;base64,' + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#7c3aed"/><text x="50" y="62" text-anchor="middle" font-size="28" fill="#fff" font-family="sans-serif">OK</text></svg>'
).toString('base64');

function covers() {
  return [
    'handler:getPostAuthorAvatar',
    'handler:isPlaceholderAuthorAvatar',
    'handler:resolveOwnerAvatarForNewPost',
    'handler:liveAuthorAvatar',
    'handler:handleCreatePostAction',
    'handler:persistPostToFirebase',
    'handler:openPostDetailModal',
    'handler:viewUserProfile',
    'handler:renderFeed',
    'handler:renderProfile'
  ];
}

async function seedPrivilegedPost(page, opts) {
  return page.evaluate(({ owner, delegate, ownerAvatar, postId, caption, authorAvatar }) => {
    try { localStorage.removeItem('pixly_account_' + owner); } catch (e) {}
    try {
      const accts = JSON.parse(localStorage.getItem('pixly_accounts') || '{}');
      delete accts[owner];
      localStorage.setItem('pixly_accounts', JSON.stringify(accts));
    } catch (e) {}
    window._remoteUserProfilesCache = window._remoteUserProfilesCache || {};
    delete window._remoteUserProfilesCache[owner];
    const post = {
      id: postId,
      author: owner,
      authorName: 'USD Daily',
      authorAvatar: authorAvatar,
      image: ownerAvatar,
      caption: caption,
      tags: ['#USDAILY'],
      likes: 0,
      likedBy: [],
      comments: [],
      timestamp: 'JUST NOW',
      createdAtMs: postId,
      audience: 'public',
      delegatedBy: delegate
    };
    state.posts = (state.posts || []).filter((p) => String(p.id) !== String(postId));
    state.posts.unshift(post);
    if (typeof switchMainTab === 'function') switchMainTab('feed');
    if (typeof renderFeed === 'function') renderFeed();
    const card = document.querySelector('.post-card[data-post-id="' + postId + '"]');
    const feedImg = card && card.querySelector('.open-author-profile img');
    const resolved = (typeof getPostAuthorAvatar === 'function') ? getPostAuthorAvatar(post) : '';
    return {
      hasCard: !!card,
      feedSrc: feedImg ? feedImg.getAttribute('src') : null,
      resolved,
      community0: (typeof COMMUNITY_IMAGES !== 'undefined' && COMMUNITY_IMAGES[0]) || '',
      community9: (typeof COMMUNITY_IMAGES !== 'undefined' && COMMUNITY_IMAGES[9]) || '',
      hashInfo: (typeof getCreatorInfo === 'function' && getCreatorInfo(owner) && getCreatorInfo(owner).avatar) || ''
    };
  }, opts);
}

async function readSurfaces(page, postId) {
  return page.evaluate((postId) => {
    if (typeof switchMainTab === 'function') switchMainTab('feed');
    if (typeof renderFeed === 'function') renderFeed();
    const card = document.querySelector('.post-card[data-post-id="' + postId + '"]');
    const feedImg = card && card.querySelector('.open-author-profile img');
    const feedSrc = feedImg ? feedImg.getAttribute('src') : null;
    if (typeof openPostDetailModal === 'function') openPostDetailModal(postId);
    const modal = document.getElementById('modal-post-author-avatar');
    const modalSrc = modal ? modal.getAttribute('src') : null;
    try { if (typeof closePostDetailModal === 'function') closePostDetailModal(); } catch (e) {}
    const post = (state.posts || []).find((p) => String(p.id) === String(postId));
    const author = post && post.author;
    if (typeof viewUserProfile === 'function' && author) viewUserProfile(author);
    const gridSel = document.querySelector('#user-profile-grid [data-post-id="' + postId + '"], #profile-grid .profile-post-tile[data-post-id="' + postId + '"]');
    let gridOpenedSrc = null;
    if (gridSel && typeof openPostDetailModal === 'function') {
      openPostDetailModal(postId);
      const m2 = document.getElementById('modal-post-author-avatar');
      gridOpenedSrc = m2 ? m2.getAttribute('src') : null;
      try { if (typeof closePostDetailModal === 'function') closePostDetailModal(); } catch (e) {}
    }
    const resolved = (typeof getPostAuthorAvatar === 'function' && post) ? getPostAuthorAvatar(post) : '';
    return {
      feedSrc,
      modalSrc,
      hasGridTile: !!gridSel,
      gridOpenedSrc,
      resolved
    };
  }, postId);
}

module.exports = {
  name: 'Privileged post author avatar',
  accounts: ['personal'],
  covers: covers(),
  tests: [
    {
      name: 'Success: a privileged post shows the owner photo in the feed, post viewer, and profile grid',
      accounts: ['personal'],
      covers: covers(),
      async run(ctx) {
        const { page, a } = ctx;
        const postId = 1796603333655;
        const seed = await seedPrivilegedPost(page, {
          owner: OWNER,
          delegate: DELEGATE,
          ownerAvatar: OWNER_AVATAR,
          postId,
          caption: 'Christmas tree lot. Hot cocoa. Tap to pay. Pure Americana. #USDAILY',
          authorAvatar: OWNER_AVATAR
        });
        a.ok(seed.hasCard, 'The privileged post is on the feed');
        a.ok(seed.hashInfo && seed.hashInfo !== OWNER_AVATAR, 'getCreatorInfo would have returned a stock illustration without the fix');
        a.equal(seed.feedSrc, OWNER_AVATAR, 'Feed card shows the owner photo, not the community placeholder');
        a.ok(seed.feedSrc !== seed.community9 && seed.feedSrc !== seed.community0, 'Feed card is not a COMMUNITY_IMAGES placeholder');
        a.equal(seed.resolved, OWNER_AVATAR, 'getPostAuthorAvatar returns the owner photo');

        const surfaces = await readSurfaces(page, postId);
        a.equal(surfaces.feedSrc, OWNER_AVATAR, 'Feed still shows the owner photo');
        a.equal(surfaces.modalSrc, OWNER_AVATAR, 'Post viewer shows the owner photo');
        a.ok(surfaces.hasGridTile, 'The post appears on the author profile grid');
        a.equal(surfaces.gridOpenedSrc, OWNER_AVATAR, 'Opening the post from the profile grid shows the owner photo');

        fs.mkdirSync(SHOTS, { recursive: true });
        await page.evaluate((postId) => {
          if (typeof switchMainTab === 'function') switchMainTab('feed');
          if (typeof renderFeed === 'function') renderFeed();
        }, postId);
        const card = page.locator('.post-card[data-post-id="' + postId + '"]');
        await card.waitFor({ state: 'visible', timeout: 5000 });
        const shot = path.join(SHOTS, 'privileged-post-avatar-feed.png');
        await card.screenshot({ path: shot });
        a.ok(fs.existsSync(shot) && fs.statSync(shot).size > 1000, 'Feed screenshot was saved');
      }
    },
    {
      name: 'Success: a normal post is unchanged and still shows its author photo',
      accounts: ['personal'],
      covers: ['handler:getPostAuthorAvatar', 'handler:renderFeed'],
      async run(ctx) {
        const { page, a } = ctx;
        const postId = 1796603999001;
        const r = await page.evaluate(({ postId, avatar, author }) => {
          const post = {
            id: postId,
            author,
            authorName: 'Regular Author',
            authorAvatar: avatar,
            image: avatar,
            caption: 'A normal post',
            tags: [],
            likes: 0,
            likedBy: [],
            comments: [],
            timestamp: 'JUST NOW',
            audience: 'public'
          };
          state.posts = (state.posts || []).filter((p) => String(p.id) !== String(postId));
          state.posts.unshift(post);
          if (typeof switchMainTab === 'function') switchMainTab('feed');
          if (typeof renderFeed === 'function') renderFeed();
          const card = document.querySelector('.post-card[data-post-id="' + postId + '"]');
          const img = card && card.querySelector('.open-author-profile img');
          if (typeof openPostDetailModal === 'function') openPostDetailModal(postId);
          const modal = document.getElementById('modal-post-author-avatar');
          const modalSrc = modal ? modal.getAttribute('src') : null;
          try { if (typeof closePostDetailModal === 'function') closePostDetailModal(); } catch (e) {}
          return {
            hasCard: !!card,
            feedSrc: img ? img.getAttribute('src') : null,
            modalSrc,
            resolved: getPostAuthorAvatar(post),
            hasDelegatedBy: !!(post.delegatedBy)
          };
        }, { postId, avatar: NORMAL_AVATAR, author: 'regular_author' });
        a.ok(r.hasCard, 'The normal post is on the feed');
        a.ok(!r.hasDelegatedBy, 'The normal post has no delegate stamp');
        a.equal(r.feedSrc, NORMAL_AVATAR, 'Feed shows the normal author photo');
        a.equal(r.modalSrc, NORMAL_AVATAR, 'Post viewer shows the normal author photo');
        a.equal(r.resolved, NORMAL_AVATAR, 'getPostAuthorAvatar leaves a normal post unchanged');
      }
    },
    {
      name: 'Success: when the owner later changes their photo, older posts show the new one',
      accounts: ['personal'],
      covers: ['handler:getPostAuthorAvatar', 'handler:liveAuthorAvatar', 'handler:renderFeed'],
      async run(ctx) {
        const { page, a } = ctx;
        const postId = 1796603999002;
        await seedPrivilegedPost(page, {
          owner: OWNER,
          delegate: DELEGATE,
          ownerAvatar: OWNER_AVATAR,
          postId,
          caption: 'Older privileged post',
          authorAvatar: OWNER_AVATAR
        });
        const before = await page.evaluate((postId) => getPostAuthorAvatar((state.posts || []).find((p) => String(p.id) === String(postId))), postId);
        a.equal(before, OWNER_AVATAR, 'Before the change, the post shows the original owner photo');

        const after = await page.evaluate(({ owner, postId, newAvatar }) => {
          window._remoteUserProfilesCache = window._remoteUserProfilesCache || {};
          window._remoteUserProfilesCache[owner] = Object.assign({}, window._remoteUserProfilesCache[owner] || {}, {
            username: owner,
            avatar: newAvatar,
            photoURL: newAvatar
          });
          if (typeof renderFeed === 'function') renderFeed();
          const post = (state.posts || []).find((p) => String(p.id) === String(postId));
          const card = document.querySelector('.post-card[data-post-id="' + postId + '"]');
          const img = card && card.querySelector('.open-author-profile img');
          if (typeof openPostDetailModal === 'function') openPostDetailModal(postId);
          const modal = document.getElementById('modal-post-author-avatar');
          const modalSrc = modal ? modal.getAttribute('src') : null;
          try { if (typeof closePostDetailModal === 'function') closePostDetailModal(); } catch (e) {}
          return {
            resolved: getPostAuthorAvatar(post),
            stamped: post && post.authorAvatar,
            feedSrc: img ? img.getAttribute('src') : null,
            modalSrc
          };
        }, { owner: OWNER, postId, newAvatar: NEW_AVATAR });
        a.equal(after.stamped, OWNER_AVATAR, 'The stored post photo is unchanged (no data rewrite)');
        a.equal(after.resolved, NEW_AVATAR, 'The renderer uses the owner\'s current photo');
        a.equal(after.feedSrc, NEW_AVATAR, 'The feed updates to the new photo');
        a.equal(after.modalSrc, NEW_AVATAR, 'The post viewer updates to the new photo');
      }
    },
    {
      name: 'Failure: a stock community or blank lookup cannot hide the real owner photo',
      accounts: ['personal'],
      covers: ['handler:isPlaceholderAuthorAvatar', 'handler:getPostAuthorAvatar'],
      async run(ctx) {
        const { page, a } = ctx;
        const r = await page.evaluate(({ owner, ownerAvatar }) => {
          const community9 = COMMUNITY_IMAGES[9];
          const preset0 = (PRESET_IMAGES && PRESET_IMAGES[0] && PRESET_IMAGES[0].path) || '';
          try {
            localStorage.setItem('pixly_account_' + owner, JSON.stringify({ username: owner, avatar: community9 }));
          } catch (e) {}
          window._remoteUserProfilesCache = window._remoteUserProfilesCache || {};
          window._remoteUserProfilesCache[owner] = { username: owner, avatar: NEUTRAL_BLANK_AVATAR, photoURL: '' };
          const post = { author: owner, authorAvatar: ownerAvatar, delegatedBy: 'grokbot_tester2' };
          const resolved = getPostAuthorAvatar(post);
          return {
            isPhCommunity: isPlaceholderAuthorAvatar(community9),
            isPhBlank: isPlaceholderAuthorAvatar(NEUTRAL_BLANK_AVATAR),
            isPhEmpty: isPlaceholderAuthorAvatar(''),
            isPhPreset: preset0 ? isPlaceholderAuthorAvatar(preset0) : true,
            isPhOwner: isPlaceholderAuthorAvatar(ownerAvatar),
            isPhShort: isPlaceholderAuthorAvatar('data:image/png'),
            resolved,
            community9
          };
        }, { owner: OWNER, ownerAvatar: OWNER_AVATAR });
        a.equal(r.isPhCommunity, true, 'The blue community illustration is treated as a placeholder');
        a.equal(r.isPhBlank, true, 'The grey silhouette is a placeholder');
        a.equal(r.isPhEmpty, true, 'An empty string is a placeholder');
        a.equal(r.isPhPreset, true, 'A create-flow preset is a placeholder');
        a.equal(r.isPhOwner, false, 'The owner photo is usable');
        a.equal(r.isPhShort, true, 'A too-short data URI is not usable');
        a.equal(r.resolved, OWNER_AVATAR, 'A blank/community cache cannot override the real photo on the post');
        a.ok(r.resolved !== r.community9, 'The blue community illustration is not used');
      }
    },
    {
      name: 'Failure: create path stamps the owner photo, never a preset or blank, including privileged posts',
      accounts: ['personal'],
      covers: ['handler:resolveOwnerAvatarForNewPost', 'handler:persistPostToFirebase', 'handler:handleCreatePostAction'],
      async run(ctx) {
        const { page, a } = ctx;
        const r = await page.evaluate(({ owner, ownerAvatar, delegate }) => {
          const prevUser = state.currentUser;
          const prevPriv = {
            viewer: state.privilegedViewer,
            owner: state.privilegedOwner,
            grants: state.privilegedGrants,
            preview: state.privilegedOwnerPreview
          };
          const captured = [];
          const prevFb = window.firebase;
          const prevReady = window.firebaseReady;
          try {
            state.currentUser = Object.assign({}, state.currentUser || {}, {
              username: owner,
              fullName: 'USD Daily',
              avatar: ''
            });
            state.privilegedViewer = delegate;
            state.privilegedOwner = owner;
            state.privilegedOwnerPreview = false;
            state.privilegedGrants = ['post'];
            window._remoteUserProfilesCache = window._remoteUserProfilesCache || {};
            window._remoteUserProfilesCache[owner] = { username: owner, avatar: ownerAvatar, photoURL: ownerAvatar };

            const fromCache = resolveOwnerAvatarForNewPost();

            state.currentUser.avatar = ownerAvatar;
            const fromCurrent = resolveOwnerAvatarForNewPost();

            state.currentUser.avatar = COMMUNITY_IMAGES[9];
            const fromCommunityCurrent = resolveOwnerAvatarForNewPost();

            state.currentUser.avatar = (PRESET_IMAGES && PRESET_IMAGES[0] && PRESET_IMAGES[0].path) || '';
            const fromPresetCurrent = resolveOwnerAvatarForNewPost();

            // Persist should copy the post's already-resolved owner photo
            state.currentUser.avatar = '';
            window.firebaseReady = true;
            window.firebase = {
              db: {},
              auth: { currentUser: { uid: 'delegate-uid' } },
              doc: function (db, col, id) { return { col, id }; },
              setDoc: async function (ref, payload) { captured.push({ ref, payload }); return true; },
              serverTimestamp: function () { return Date.now(); }
            };
            const newPost = {
              id: 1796603999003,
              author: owner,
              authorName: 'USD Daily',
              authorAvatar: ownerAvatar,
              image: ownerAvatar,
              caption: 'stamp probe',
              tags: [],
              comments: [],
              timestamp: 'JUST NOW',
              audience: 'public',
              delegatedBy: delegate
            };
            const emptyResolve = (function () {
              const hold = window._remoteUserProfilesCache[owner];
              delete window._remoteUserProfilesCache[owner];
              state.currentUser.avatar = '';
              try { localStorage.removeItem('pixly_account_' + owner); } catch (e) {}
              const v = resolveOwnerAvatarForNewPost();
              window._remoteUserProfilesCache[owner] = hold;
              return v;
            })();
            return Promise.resolve(persistPostToFirebase(newPost)).then((saved) => ({
              fromCache,
              fromCurrent,
              fromCommunityCurrent,
              fromPresetCurrent,
              saved,
              persistThrown: null,
              capturedAvatar: captured[0] && captured[0].payload && captured[0].payload.authorAvatar,
              capturedAuthor: captured[0] && captured[0].payload && captured[0].payload.author,
              capturedDelegatedBy: captured[0] && captured[0].payload && captured[0].payload.delegatedBy,
              preset0: (PRESET_IMAGES && PRESET_IMAGES[0] && PRESET_IMAGES[0].path) || '',
              emptyResolve
            })).catch((e) => ({ persistThrown: String(e && e.message || e), fromCache, fromCurrent, fromCommunityCurrent, fromPresetCurrent, emptyResolve }))
            .finally(() => {
              state.currentUser = prevUser;
              state.privilegedViewer = prevPriv.viewer;
              state.privilegedOwner = prevPriv.owner;
              state.privilegedGrants = prevPriv.grants;
              state.privilegedOwnerPreview = prevPriv.preview;
              window.firebase = prevFb;
              window.firebaseReady = prevReady;
            });
          } catch (e) {
            state.currentUser = prevUser;
            state.privilegedViewer = prevPriv.viewer;
            state.privilegedOwner = prevPriv.owner;
            state.privilegedGrants = prevPriv.grants;
            state.privilegedOwnerPreview = prevPriv.preview;
            window.firebase = prevFb;
            window.firebaseReady = prevReady;
            throw e;
          }
        }, { owner: OWNER, ownerAvatar: OWNER_AVATAR, delegate: DELEGATE });

        a.equal(r.fromCache, OWNER_AVATAR, 'If the in-session owner photo is missing, the live profile photo is stamped');
        a.equal(r.fromCurrent, OWNER_AVATAR, 'A usable in-session owner photo is stamped');
        a.equal(r.fromCommunityCurrent, OWNER_AVATAR, 'A community illustration on currentUser is not stamped; the live photo is used');
        a.equal(r.fromPresetCurrent, OWNER_AVATAR, 'A create-flow preset on currentUser is not stamped; the live photo is used');
        a.equal(r.capturedAvatar, OWNER_AVATAR, 'persistPostToFirebase writes the owner photo');
        a.equal(r.capturedAuthor, OWNER, 'The post is saved as the owner, not the delegate');
        a.equal(r.capturedDelegatedBy, DELEGATE, 'The delegate stamp is kept');
        a.ok(r.capturedAvatar !== r.preset0, 'A preset image is not written as authorAvatar');
        a.equal(r.emptyResolve, '', 'With no usable owner photo, the helper returns empty rather than a preset');
        a.equal(r.persistThrown, null, 'persistPostToFirebase does not throw');
      }
    },
    {
      name: 'Failure: missing post or author does not throw, and a missing photo does not use the owner photo of a different account',
      accounts: ['personal'],
      covers: ['handler:getPostAuthorAvatar'],
      async run(ctx) {
        const { page, a } = ctx;
        const r = await page.evaluate(({ ownerAvatar }) => {
          let threw = null;
          let fromNull = null;
          try { fromNull = getPostAuthorAvatar(null); } catch (e) { threw = String(e && e.message || e); }
          let fromEmpty = null;
          let emptyThrew = null;
          try { fromEmpty = getPostAuthorAvatar({ author: '', authorAvatar: '' }); } catch (e) { emptyThrew = String(e && e.message || e); }
          const other = getPostAuthorAvatar({ author: 'someone_else', authorAvatar: '' });
          return {
            threw,
            emptyThrew,
            fromNull,
            fromEmpty,
            other,
            usedOwner: other === ownerAvatar,
            community0: COMMUNITY_IMAGES[0]
          };
        }, { ownerAvatar: OWNER_AVATAR });
        a.equal(r.threw, null, 'getPostAuthorAvatar(null) does not throw');
        a.equal(r.emptyThrew, null, 'An empty author does not throw');
        a.ok(!!r.fromNull, 'A missing post still returns a fallback image');
        a.ok(!r.usedOwner, 'A different author does not inherit the usd.daily photo');
        a.ok(r.fromEmpty === r.community0 || !!r.fromEmpty, 'A post with no photo gets a fallback, not a crash');
      }
    }
  ]
};
