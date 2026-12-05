'use strict';

/**
 * Caption / comment username badges (verified check + associated-business logo)
 * must sit inline on the same row as the name, at phone and desktop widths.
 * Post headers already do this; this suite covers feed captions, the post-detail
 * caption, and comment rows.
 */

const WIDTHS = [390, 1280];
const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const AUTHORS = {
  both: {
    username: 'badge_company',
    fullName: 'Badge Company',
    accountType: 'business',
    isBusinessPlus: true,
    businessVerificationStatus: 'approved',
    associatedBusiness: { username: 'brand_logo_co', avatar: LOGO }
  },
  checkOnly: {
    username: 'plus_member',
    fullName: 'Plus Member',
    accountType: 'personal',
    isPlus: true,
    isVerified: true
  },
  none: {
    username: 'plain_member',
    fullName: 'Plain Member',
    accountType: 'personal'
  },
  longBoth: {
    username: 'verylongpixlynotebusinessname',
    fullName: 'Very Long Pixlynote Business Name',
    accountType: 'business',
    isBusinessPlus: true,
    businessVerificationStatus: 'approved',
    associatedBusiness: { username: 'brand_logo_co', avatar: LOGO }
  }
};

const POSTS = {
  both: 88101,
  checkOnly: 88102,
  none: 88103,
  longBoth: 88104
};

function sameRow(a, b, slop) {
  if (!a || !b) return false;
  const s = slop == null ? 8 : slop;
  return a.top < b.bottom + s && b.top < a.bottom + s && Math.abs(((a.top + a.bottom) / 2) - ((b.top + b.bottom) / 2)) <= s;
}

async function showFeed(page) {
  await page.evaluate(() => {
    if (typeof switchMainTab === 'function') switchMainTab('feed');
    if (typeof renderFeed === 'function') renderFeed();
  });
  await page.waitForTimeout(80);
}

async function openPost(page, id) {
  await page.evaluate((pid) => {
    if (typeof closePostDetailModal === 'function') {
      try { closePostDetailModal(); } catch (e) {}
    }
    if (typeof openPostDetailModal === 'function') openPostDetailModal(pid);
    // closeOverlays() hides every [id^=modal-], including #modal-comments-list.
    const list = document.getElementById('modal-comments-list');
    if (list) { list.classList.remove('hidden'); list.style.display = ''; }
  }, id);
  await page.waitForSelector('#modal-post-caption-row', { state: 'visible', timeout: 5000 });
  await page.waitForTimeout(80);
}

async function closePost(page) {
  await page.evaluate(() => {
    if (typeof closePostDetailModal === 'function') {
      try { closePostDetailModal(); } catch (e) {}
    }
  });
}

async function seedBadgeFeed(page) {
  await page.evaluate(({ authors, posts, logo }) => {
    const dir = (window._exploreUserDir && window._exploreUserDir.users) || new Map();
    window._remoteUserProfilesCache = window._remoteUserProfilesCache || {};
    Object.keys(authors).forEach((k) => {
      const rec = Object.assign({}, authors[k]);
      dir.set(rec.username, rec);
      window._remoteUserProfilesCache[rec.username] = rec;
    });
    window._exploreUserDir = window._exploreUserDir || { users: dir, notes: new Map() };
    window._exploreUserDir.users = dir;

    const img = logo;
    const mk = (id, author, caption, comments) => ({
      id,
      author: author.username,
      authorName: author.fullName,
      authorAvatar: img,
      location: '',
      image: img,
      caption,
      tags: [],
      likes: 0,
      isLiked: false,
      timestamp: '1 MIN AGO',
      createdAtMs: Date.now() + id,
      comments
    });
    const comment = (id, user, text) => ({ id, user, text, timestamp: 'Just now', likedBy: [] });

    const both = mk(posts.both, authors.both, 'Welcome to Pixlynote, a place to share photos.', [
      comment(posts.both * 10 + 1, authors.both.username, 'Thanks for joining us.'),
      comment(posts.both * 10 + 2, authors.none.username, 'Looks great.')
    ]);
    const checkOnly = mk(posts.checkOnly, authors.checkOnly, 'A Plus caption with a check only.', [
      comment(posts.checkOnly * 10 + 1, authors.checkOnly.username, 'Checking in.')
    ]);
    const none = mk(posts.none, authors.none, 'A plain caption with no badges.', [
      comment(posts.none * 10 + 1, authors.none.username, 'Just a comment.')
    ]);
    const longBoth = mk(posts.longBoth, authors.longBoth, 'Caption after a long username.', [
      comment(posts.longBoth * 10 + 1, authors.longBoth.username, 'Long name comment.')
    ]);

    state.posts = (state.posts || []).filter((p) => ![posts.both, posts.checkOnly, posts.none, posts.longBoth].includes(Number(p.id)));
    state.posts.unshift(longBoth, none, checkOnly, both);
    if (typeof renderFeed === 'function') renderFeed();
  }, { authors: AUTHORS, posts: POSTS, logo: LOGO });
}

function measureScript() {
  return ({ postId, author, expectCheck, expectLogo }) => {
    const slop = 8;
    const sameRow = (a, b) => !!(a && b && a.top < b.bottom + slop && b.top < a.bottom + slop && Math.abs(((a.top + a.bottom) / 2) - ((b.top + b.bottom) / 2)) <= slop);
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width < 0.5 || r.height < 0.5) return null;
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height, mid: (r.top + r.bottom) / 2 };
    };
    function pickName(root, username) {
      if (!root) return null;
      const nodes = root.querySelectorAll('span, div');
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        const t = (el.childNodes && el.childNodes.length) ? Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('') : '';
        if (t === username) return el;
      }
      return null;
    }
    function measure(root, username) {
      if (!root) return { present: false };
      const name = pickName(root, username);
      const badges = root.querySelector('.author-status-badges');
      const check = badges && badges.querySelector('svg');
      const logo = badges && badges.querySelector('img.associated-business-avatar, img');
      const nameBox = box(name);
      const checkBox = box(check);
      const logoBox = box(logo);
      const badgeBox = box(badges);
      return {
        present: true,
        hasName: !!nameBox,
        hasCheck: !!checkBox,
        hasLogo: !!logoBox,
        hasBadgeWrap: !!badgeBox,
        nameCheckSameRow: sameRow(nameBox, checkBox),
        nameLogoSameRow: sameRow(nameBox, logoBox),
        checkLogoSameRow: sameRow(checkBox, logoBox),
        nameBadgeSameRow: sameRow(nameBox, badgeBox),
        checkAfterName: !!(nameBox && checkBox && checkBox.left >= nameBox.right - 2),
        logoAfterCheck: !!(checkBox && logoBox && logoBox.left >= checkBox.right - 2),
        logoAfterName: !!(nameBox && logoBox && logoBox.left >= nameBox.right - 2),
        badgesStacked: !!(checkBox && logoBox && !sameRow(checkBox, logoBox)),
        check: checkBox,
        logo: logoBox,
        name: nameBox,
        wrapDisplay: badges ? getComputedStyle(badges).display : null,
        wrapDir: badges ? getComputedStyle(badges).flexDirection : null
      };
    }

    const card = document.querySelector('article.post-card[data-post-id="' + postId + '"]')
      || document.querySelector('article[data-post-id="' + postId + '"]');
    const feedCaption = card && card.querySelector('.post-caption-row');
    const feedComment = card && Array.from(card.querySelectorAll('.text-xs')).find((el) => {
      return el.querySelector('.author-status-badges, span.font-bold') && el.querySelector('button[title="Flag as Spam"]');
    });
    // Feed latest-comment preview: the truncate row under the caption.
    let feedCommentRow = null;
    if (card) {
      const rows = card.querySelectorAll('.min-w-0.truncate, .min-w-0');
      for (let i = 0; i < rows.length; i++) {
        const n = pickName(rows[i], author);
        if (n && rows[i] !== feedCaption) { feedCommentRow = rows[i]; break; }
      }
    }

    const modalCaption = document.getElementById('modal-post-caption-row');
    const list = document.getElementById('modal-comments-list');
    let modalComment = null;
    if (list) {
      const nameSpans = list.querySelectorAll('span.font-bold');
      for (let i = 0; i < nameSpans.length; i++) {
        const el = nameSpans[i];
        const t = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('');
        if (t !== author) continue;
        if (modalCaption && modalCaption.contains(el)) continue;
        modalComment = el.parentElement || el;
        break;
      }
    }

    return {
      width: window.innerWidth,
      feedCaption: measure(feedCaption, author),
      feedComment: measure(feedCommentRow, author),
      modalCaption: measure(modalCaption, author),
      modalComment: measure(modalComment, author)
    };
  };
}

function dump(a) {
  try { return ' ' + JSON.stringify(a); } catch (e) { return ''; }
}
function assertBoth(a, label) {
  if (!a || !a.present) throw new Error(label + ': surface missing' + dump(a));
  if (!a.hasName) throw new Error(label + ': name missing' + dump(a));
  if (!a.hasCheck) throw new Error(label + ': check missing');
  if (!a.hasLogo) throw new Error(label + ': logo missing');
  if (a.badgesStacked) throw new Error(label + ': check and logo are on different rows');
  if (!a.checkLogoSameRow) throw new Error(label + ': check and logo do not share a row');
  if (!a.nameCheckSameRow) throw new Error(label + ': check is not on the same row as the name');
  if (!a.nameLogoSameRow) throw new Error(label + ': logo is not on the same row as the name');
  if (!a.checkAfterName) throw new Error(label + ': check is not to the right of the name');
  if (!a.logoAfterCheck) throw new Error(label + ': logo is not to the right of the check');
}

function assertCheckOnly(a, label) {
  if (!a || !a.present) throw new Error(label + ': surface missing');
  if (!a.hasName) throw new Error(label + ': name missing');
  if (!a.hasCheck) throw new Error(label + ': check missing');
  if (a.hasLogo) throw new Error(label + ': logo should be absent');
  if (!a.nameCheckSameRow) throw new Error(label + ': check is not on the same row as the name');
  if (!a.checkAfterName) throw new Error(label + ': check is not to the right of the name');
}

function assertNone(a, label) {
  if (!a || !a.present) throw new Error(label + ': surface missing');
  if (!a.hasName) throw new Error(label + ': name missing');
  if (a.hasCheck) throw new Error(label + ': unexpected check');
  if (a.hasLogo) throw new Error(label + ': unexpected logo');
}

function assertLong(a, label) {
  if (!a || !a.present) throw new Error(label + ': surface missing');
  if (!a.hasName) throw new Error(label + ': name missing');
  if (!a.hasCheck) throw new Error(label + ': check missing');
  if (!a.hasLogo) throw new Error(label + ': logo missing');
  if (a.badgesStacked) throw new Error(label + ': long name dropped badges onto separate rows');
  if (!a.checkLogoSameRow) throw new Error(label + ': check and logo split on a long name');
  // Badges may wrap as a group under a very long name, but they must stay together
  // and still sit after the name horizontally when they share a row with it.
  if (a.nameBadgeSameRow && !a.checkAfterName) throw new Error(label + ': badges share the name row but are not after the name');
}

async function measureCase(page, postId, author, expect) {
  await showFeed(page);
  await openPost(page, postId);
  const m = await page.evaluate(measureScript(), { postId: String(postId), author, expectCheck: expect.check, expectLogo: expect.logo });
  return m;
}

module.exports = {
  name: 'Caption badge inline',
  AUTHORS,
  POSTS,
  seedBadgeFeed,
  showFeed,
  openPost,
  closePost,
  tests: [
    {
      name: 'Caption and comments: verified check and company logo sit inline with the name at 390 and 1280 (both badges, check only, none; long names wrap without dropping badges)',
      accounts: ['personal'],
      covers: ['handler:creatorStatusBadgesHtml', 'handler:authorStatusBadgesHtml'],
      async run({ page, h, a }) {
        try {
        await seedBadgeFeed(page);
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await page.waitForTimeout(60);

          const both = await measureCase(page, POSTS.both, AUTHORS.both.username, { check: true, logo: true });
          a.equal(both.width, width, 'viewport is ' + width);
          assertBoth(both.feedCaption, width + ' feed caption (both)');
          assertBoth(both.modalCaption, width + ' modal caption (both)');
          assertBoth(both.modalComment, width + ' modal comment (both)');
          if (both.feedComment && both.feedComment.present && both.feedComment.hasName) {
            assertBoth(both.feedComment, width + ' feed comment preview (both)');
          }

          const checkOnly = await measureCase(page, POSTS.checkOnly, AUTHORS.checkOnly.username, { check: true, logo: false });
          assertCheckOnly(checkOnly.feedCaption, width + ' feed caption (check only)');
          assertCheckOnly(checkOnly.modalCaption, width + ' modal caption (check only)');
          assertCheckOnly(checkOnly.modalComment, width + ' modal comment (check only)');

          const none = await measureCase(page, POSTS.none, AUTHORS.none.username, { check: false, logo: false });
          assertNone(none.feedCaption, width + ' feed caption (none)');
          assertNone(none.modalCaption, width + ' modal caption (none)');
          assertNone(none.modalComment, width + ' modal comment (none)');

          const longBoth = await measureCase(page, POSTS.longBoth, AUTHORS.longBoth.username, { check: true, logo: true });
          assertLong(longBoth.feedCaption, width + ' feed caption (long)');
          assertLong(longBoth.modalCaption, width + ' modal caption (long)');
          assertLong(longBoth.modalComment, width + ' modal comment (long)');

          await closePost(page);
        }
        } finally {
          try { await closePost(page); } catch (e) {}
          try { await page.setViewportSize({ width: 390, height: 844 }); } catch (e) {}
        }
      }
    }
  ]
};
