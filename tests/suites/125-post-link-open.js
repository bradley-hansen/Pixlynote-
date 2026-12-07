'use strict';

/**
 * Pasting https://pixlynote.com/?post=<id> must open that post: signed out and signed in, desktop
 * and phone widths. A missing, deleted or private post says "This post isn't available".
 * Firestore is replaced by an in-page stub installed before the app boots (sessionStorage seed),
 * so these tests never touch production data.
 */

const fs = require('fs');
const path = require('path');

const SHOTS = path.resolve(__dirname, '..', '..', '..', 'post-deeplink-notes');
try { fs.mkdirSync(SHOTS, { recursive: true }); } catch (e) {}

const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PUBLIC_ID = '1796603339001';
const OWN_ID = '1796603339003';
const PRIVATE_ID = '1796603339002';
const SHARE_ID = '8801';

function cloudDocs() {
  const base = { image: IMG, authorAvatar: IMG, likes: 0, comments: [], tags: ['#qa'], views: 3, createdAtMs: Date.now() - 3600000 };
  return {
    ['posts/' + PUBLIC_ID]: Object.assign({}, base, { id: Number(PUBLIC_ID), author: 'cloud_creator', authorName: 'Cloud Creator', caption: 'Deep link cloud post', authorPrivate: false, audience: 'public' }),
    ['posts/' + OWN_ID]: Object.assign({}, base, { id: Number(OWN_ID), author: 'reg_personal', authorName: 'Reg Personal', caption: 'My own cloud post', authorPrivate: false, audience: 'public' }),
    ['posts/' + PRIVATE_ID]: Object.assign({}, base, { id: Number(PRIVATE_ID), author: 'secret_person', authorName: 'Secret Person', caption: 'Private hello', authorPrivate: true, audience: 'public' }),
    ['posts/' + SHARE_ID]: Object.assign({}, base, { id: Number(SHARE_ID), author: 'tag_spammer', authorName: 'Tag Spammer', caption: 'QA test post', authorPrivate: false, audience: 'public' })
  };
}

// Runs before the app's own scripts on every navigation of the page; inert unless a seed is set.
const STUB_INIT = `(function () {
  try {
    var raw = sessionStorage.getItem('__pdlSeed');
    if (!raw) return;
    var cfg = JSON.parse(raw);
    var docs = cfg.docs || {};
    window.__pdlLog = [];
    window.__pdlMode = cfg.mode || 'ok';
    function snap(path) {
      var d = docs[path];
      return { id: path.split('/').pop(), exists: function () { return d !== undefined; }, data: function () { return d === undefined ? undefined : JSON.parse(JSON.stringify(d)); } };
    }
    var stub = {
      db: { __pdl: true },
      doc: function (db) { var segs = [].slice.call(arguments, 1).join('/'); return { path: segs, id: segs.split('/').pop() }; },
      getDoc: function (r) {
        window.__pdlLog.push(r.path);
        var mode = window.__pdlMode;
        if (mode === 'denied') return Promise.reject(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }));
        if (mode === 'neterr') return Promise.reject(Object.assign(new Error('offline'), { code: 'unavailable' }));
        if (mode === 'hold' && r.path.indexOf('posts/') === 0) return new Promise(function (res) { window.__pdlRelease = function () { res(snap(r.path)); }; });
        return Promise.resolve(snap(r.path));
      }
    };
    // The app's own Firebase bootstrap fails offline and resets these; keep the stub in place.
    Object.defineProperty(window, 'firebase', { configurable: true, get: function () { return stub; }, set: function () {} });
    Object.defineProperty(window, 'firebaseReady', { configurable: true, get: function () { return true; }, set: function () {} });
  } catch (e) {}
})();`;

async function ensureStubInit(page) {
  if (page.__pdlInit) return;
  page.__pdlInit = true;
  await page.addInitScript(STUB_INIT);
}

async function coldOpen(ctx, opts) {
  const { page, h, account } = ctx;
  const port = Number(new URL(page.url()).port);
  await ensureStubInit(page);
  await page.setViewportSize(opts.vp || { width: 1280, height: 800 });
  await page.evaluate(() => { try { sessionStorage.removeItem('__pdlSeed'); } catch (e) {} });
  await h.loadApp(page, { port });
  if (opts.signedIn) await h.loginAs(page, account);
  else await h.clearLoginSession(page);
  await page.evaluate((cfg) => { sessionStorage.setItem('__pdlSeed', JSON.stringify(cfg)); }, { docs: opts.docs || cloudDocs(), mode: opts.mode || 'ok' });
  await page.goto('http://127.0.0.1:' + port + '/index.html?post=' + opts.id, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => typeof performLogin === 'function' && window.state, null, { timeout: 45000 });
  return port;
}

async function restore(ctx) {
  const { page, h, account } = ctx;
  const port = Number(new URL(page.url()).port);
  try { await page.evaluate(() => { try { sessionStorage.removeItem('__pdlSeed'); } catch (e) {} }); } catch (e) {}
  await page.setViewportSize({ width: 1280, height: 800 });
  await h.loadApp(page, { port });
  await h.loginAs(page, account);
}

function snapshot(page) {
  return page.evaluate(() => {
    const vis = (id) => {
      const el = document.getElementById(id);
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
    };
    const modal = document.getElementById('modal-post-detail');
    const st = document.getElementById('post-link-status');
    const stShown = !!st && st.style.display !== 'none' && !st.classList.contains('hidden');
    return {
      search: location.search,
      loggedIn: !!state.isLoggedIn,
      modalOpen: !!modal && !modal.classList.contains('hidden') && getComputedStyle(modal).display !== 'none',
      postId: modal ? modal.getAttribute('data-post-id') : null,
      viewer: modal ? modal.getAttribute('data-viewer') : null,
      author: (document.getElementById('modal-post-author') || {}).textContent || '',
      caption: (document.getElementById('modal-comments-list') || {}).textContent || '',
      signInBar: vis('modal-signed-out-bar'),
      like: vis('btn-modal-like'),
      commentForm: vis('modal-comment-form'),
      edit: vis('btn-modal-edit-post'),
      del: vis('btn-modal-delete-post'),
      share: vis('btn-modal-share'),
      statusShown: stShown,
      statusMode: stShown ? st.getAttribute('data-mode') : null,
      statusTitle: stShown ? (st.querySelector('#post-link-status-title').textContent || '') : '',
      retryVisible: stShown && !st.querySelector('#post-link-status-retry').classList.contains('hidden'),
      authViewVisible: vis('auth-view')
    };
  });
}

async function waitModal(page, id) {
  await page.waitForFunction((pid) => {
    const m = document.getElementById('modal-post-detail');
    return !!m && !m.classList.contains('hidden') && getComputedStyle(m).display !== 'none' && String(m.getAttribute('data-post-id')) === String(pid);
  }, id, { timeout: 15000 });
}

async function waitStatus(page, mode) {
  await page.waitForFunction((md) => {
    const st = document.getElementById('post-link-status');
    return !!st && st.style.display !== 'none' && st.getAttribute('data-mode') === md;
  }, mode, { timeout: 15000 });
}

const WIDTHS = [
  { name: 'desktop', vp: { width: 1280, height: 800 } },
  { name: 'mobile', vp: { width: 390, height: 844 } }
];

const tests = [];

WIDTHS.forEach((w) => {
  tests.push({
    name: 'Post link: signed out, ?post=<id> for an existing public post opens a read-only viewer (' + w.name + ')',
    accounts: ['personal'],
    covers: ['handler:openSharedPostFromUrl', 'handler:openPostDetailModal'],
    async run(ctx) {
      const { page, a, h } = ctx;
      try {
        await coldOpen(ctx, { id: PUBLIC_ID, signedIn: false, vp: w.vp });
        await waitModal(page, PUBLIC_ID);
        const s = await snapshot(page);
        a.ok(!s.loggedIn, 'visitor is signed out');
        a.equal(s.author, 'cloud_creator', 'viewer shows the post author: ' + s.author);
        a.ok(/Deep link cloud post/.test(s.caption), 'viewer shows the caption');
        a.equal(s.viewer, 'signed-out', 'viewer is flagged read-only for visitors');
        a.ok(s.signInBar, 'Sign in bar is shown');
        a.ok(!s.like && !s.commentForm && !s.edit && !s.del, 'no like, comment, edit or delete controls for a visitor: ' + JSON.stringify(s));
        a.ok(s.share, 'Share stays available');
        a.ok(!s.statusShown, 'loading overlay is gone once the post opens');
        a.equal(s.search, '?post=' + PUBLIC_ID, 'URL keeps the shareable ?post=<id>: ' + s.search);
        a.ok((await page.evaluate(() => window.__pdlLog)).indexOf('posts/' + PUBLIC_ID) !== -1, 'post was read from the cloud by id');
        await page.screenshot({ path: path.join(SHOTS, 'signed-out-' + w.name + '.png') });

        // Closing returns to the page behind it and drops ?post= so a refresh does not reopen it.
        await page.click('#btn-close-post-modal');
        await page.waitForTimeout(150);
        const c = await snapshot(page);
        a.ok(!c.modalOpen, 'viewer closes');
        a.equal(c.search, '', 'closing removes ?post= from the URL: ' + c.search);
        a.ok(c.authViewVisible, 'a signed-out visitor lands on the sign-in page after closing');
      } finally { await restore(ctx); }
    }
  });

  tests.push({
    name: 'Post link: signed in, ?post=<id> for a post that is not in the feed opens it (' + w.name + ')',
    accounts: ['personal'],
    covers: ['handler:openSharedPostFromUrl', 'handler:openPostDetailModal'],
    async run(ctx) {
      const { page, a } = ctx;
      try {
        await coldOpen(ctx, { id: PUBLIC_ID, signedIn: true, vp: w.vp });
        await waitModal(page, PUBLIC_ID);
        const s = await snapshot(page);
        a.ok(s.loggedIn, 'signed in after the cold load');
        a.equal(s.author, 'cloud_creator', 'viewer shows the post author: ' + s.author);
        a.equal(s.viewer, null, 'signed-in viewer is not read-only');
        a.ok(!s.signInBar, 'no Sign in bar when signed in');
        a.ok(s.like && s.commentForm, 'like and comment stay available when signed in');
        a.ok(!s.edit && !s.del, "no Edit or Delete on someone else's post");
        a.ok(!s.statusShown, 'loading overlay is gone');
        a.equal(s.search, '?post=' + PUBLIC_ID, 'URL keeps ?post=<id>: ' + s.search);
        await page.screenshot({ path: path.join(SHOTS, 'signed-in-' + w.name + '.png') });
        await page.click('#btn-close-post-modal');
        await page.waitForTimeout(150);
        const c = await snapshot(page);
        a.ok(!c.modalOpen, 'viewer closes');
        a.equal(c.search, '', 'closing removes ?post= from the URL: ' + c.search);
        a.ok(c.loggedIn, 'still signed in after closing');
      } finally { await restore(ctx); }
    }
  });
});

tests.push({
  name: 'Post link: signed in, your own post keeps Edit and Delete in the viewer',
  accounts: ['personal'],
  covers: ['handler:openSharedPostFromUrl'],
  async run(ctx) {
    const { page, a } = ctx;
    try {
      await coldOpen(ctx, { id: OWN_ID, signedIn: true });
      await waitModal(page, OWN_ID);
      const s = await snapshot(page);
      a.ok(s.edit && s.del, 'Edit and Delete show on your own post: ' + JSON.stringify(s));
      a.equal(s.viewer, null, 'not read-only');
    } finally { await restore(ctx); }
  }
});

['signed out', 'signed in'].forEach((who) => {
  tests.push({
    name: 'Post link: ' + who + ', a missing id shows "This post isn\'t available" and Close clears the link',
    accounts: ['personal'],
    covers: ['handler:openSharedPostFromUrl'],
    async run(ctx) {
      const { page, a } = ctx;
      try {
        await coldOpen(ctx, { id: '999000111', signedIn: who === 'signed in' });
        await waitStatus(page, 'missing');
        const s = await snapshot(page);
        a.equal(s.statusTitle, "This post isn't available", 'clear message: ' + s.statusTitle);
        a.ok(!s.modalOpen, 'no viewer opens for a missing post');
        a.ok(!s.retryVisible, 'no retry for a post that does not exist');
        await page.screenshot({ path: path.join(SHOTS, 'missing-' + who.replace(' ', '-') + '.png') });
        await page.click('#post-link-status-close');
        await page.waitForTimeout(100);
        const c = await snapshot(page);
        a.ok(!c.statusShown, 'message closes');
        a.equal(c.search, '', 'closing removes ?post= from the URL: ' + c.search);
      } finally { await restore(ctx); }
    }
  });
});

tests.push({
  name: 'Post link: rules denying the read (missing or private) shows "This post isn\'t available"',
  accounts: ['personal'],
  covers: ['handler:openSharedPostFromUrl'],
  async run(ctx) {
    const { page, a } = ctx;
    try {
      await coldOpen(ctx, { id: PUBLIC_ID, signedIn: false, mode: 'denied' });
      await waitStatus(page, 'missing');
      const s = await snapshot(page);
      a.equal(s.statusTitle, "This post isn't available", 'permission-denied reads as not available: ' + s.statusTitle);
      a.ok(!s.modalOpen, 'no viewer');
    } finally { await restore(ctx); }
  }
});

['signed out', 'signed in'].forEach((who) => {
  tests.push({
    name: 'Post link: ' + who + ', a private account\'s post you may not see is not shown',
    accounts: ['personal'],
    covers: ['handler:openSharedPostFromUrl'],
    async run(ctx) {
      const { page, a } = ctx;
      try {
        await coldOpen(ctx, { id: PRIVATE_ID, signedIn: who === 'signed in' });
        await waitStatus(page, 'missing');
        const s = await snapshot(page);
        a.equal(s.statusTitle, "This post isn't available", 'private post hidden: ' + s.statusTitle);
        a.ok(!s.modalOpen, 'viewer stays closed');
        a.ok(!/Private hello/.test(s.caption), 'private caption was not painted');
      } finally { await restore(ctx); }
    }
  });
});

tests.push({
  name: 'Post link: shows a loading state while fetching, then opens the post',
  accounts: ['personal'],
  covers: ['handler:openSharedPostFromUrl'],
  async run(ctx) {
    const { page, a } = ctx;
    try {
      await coldOpen(ctx, { id: PUBLIC_ID, signedIn: false, mode: 'hold' });
      await waitStatus(page, 'loading');
      const s = await snapshot(page);
      a.ok(s.statusShown && /Opening this post/.test(s.statusTitle), 'loading message is visible while the post is fetched: ' + s.statusTitle);
      a.ok(!s.modalOpen, 'viewer is not open yet');
      await page.waitForFunction(() => typeof window.__pdlRelease === 'function', null, { timeout: 10000 });
      await page.evaluate(() => window.__pdlRelease());
      await waitModal(page, PUBLIC_ID);
      const o = await snapshot(page);
      a.ok(!o.statusShown, 'loading message goes away when the post opens');
    } finally { await restore(ctx); }
  }
});

tests.push({
  name: 'Post link: a network error offers Try again, and Try again opens the post',
  accounts: ['personal'],
  covers: ['handler:openSharedPostFromUrl'],
  async run(ctx) {
    const { page, a } = ctx;
    try {
      await coldOpen(ctx, { id: PUBLIC_ID, signedIn: false, mode: 'neterr' });
      await waitStatus(page, 'error');
      const s = await snapshot(page);
      a.ok(/couldn't load this post/i.test(s.statusTitle), 'error message: ' + s.statusTitle);
      a.ok(s.retryVisible, 'Try again is offered');
      a.ok(!s.modalOpen, 'no viewer while offline');
      await page.evaluate(() => { window.__pdlMode = 'ok'; });
      await page.click('#post-link-status-retry');
      await waitModal(page, PUBLIC_ID);
      const o = await snapshot(page);
      a.ok(!o.statusShown, 'error message is gone after Try again works');
      a.equal(o.author, 'cloud_creator', 'the post opened');
    } finally { await restore(ctx); }
  }
});

tests.push({
  name: 'Post link: Sign in on the signed-out viewer shows the sign-in form and drops the viewer',
  accounts: ['personal'],
  covers: ['el:#btn-modal-signed-out-signin', 'listener:#btn-modal-signed-out-signin:click', 'el:#modal-signed-out-bar'],
  async run(ctx) {
    const { page, a } = ctx;
    try {
      await coldOpen(ctx, { id: PUBLIC_ID, signedIn: false });
      await waitModal(page, PUBLIC_ID);
      await page.click('#btn-modal-signed-out-signin');
      await page.waitForTimeout(200);
      const s = await snapshot(page);
      a.ok(!s.modalOpen, 'viewer closes');
      a.ok(s.authViewVisible, 'sign-in page is visible');
      const loginShown = await page.evaluate(() => {
        const el = document.getElementById('auth-login-container');
        return !!el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
      });
      a.ok(loginShown, 'login form is shown');
    } finally { await restore(ctx); }
  }
});

tests.push({
  name: 'Post link: the Share/copy-link output is a link that opens that post (round trip)',
  accounts: ['personal'],
  covers: ['el:.btn-share-post', 'handler:copyPostLink', 'handler:buildPostShareUrl'],
  async run(ctx) {
    const { page, a, h, account } = ctx;
    const port = Number(new URL(page.url()).port);
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await h.loadApp(page, { port });
      await h.loginAs(page, account);
      await page.evaluate(({ img, id }) => {
        const mk = { id: Number(id), author: 'tag_spammer', authorName: 'Tag Spammer', authorAvatar: img, image: img, caption: 'QA test post', tags: ['#qa'], likes: 0, comments: [], createdAtMs: Date.now() };
        state.following = (state.following || []).concat([{ username: 'tag_spammer', fullName: 'Tag Spammer', isFollowing: true }]);
        state.posts = (state.posts || []).filter((p) => String(p.id) !== String(id));
        state.posts.unshift(mk);
        if (typeof renderFeed === 'function') renderFeed();
        window._pixlyClip = '';
        window._pixlyLastCopiedLink = '';
        try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { window._pixlyClip = String(t); return Promise.resolve(); } } }); } catch (e) {}
      }, { img: IMG, id: SHARE_ID });
      await h.gotoMainTab(page, 'feed');
      const clicked = await page.evaluate((id) => {
        const btns = Array.from(document.querySelectorAll('.btn-share-post[data-post-id="' + id + '"]'));
        const btn = btns.find((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; }) || btns[0];
        if (!btn) return false;
        btn.scrollIntoView({ block: 'center' });
        btn.click();
        return true;
      }, SHARE_ID);
      a.ok(clicked, 'feed Share button found');
      await page.waitForTimeout(200);
      const copied = await page.evaluate(() => window._pixlyLastCopiedLink || window._pixlyClip || '');
      a.equal(copied, 'https://pixlynote.com/?post=' + SHARE_ID, 'copied link format: ' + copied);

      // Whoever receives that link opens it signed out; point the same path and query at the local server.
      const u = new URL(copied);
      a.equal(u.origin, 'https://pixlynote.com', 'link is on pixlynote.com');
      a.equal(u.pathname, '/', 'link path is the site root');
      await ensureStubInit(page);
      await h.clearLoginSession(page);
      await page.evaluate((cfg) => { sessionStorage.setItem('__pdlSeed', JSON.stringify(cfg)); }, { docs: cloudDocs(), mode: 'ok' });
      await page.goto('http://127.0.0.1:' + port + '/index.html' + u.search, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForFunction(() => typeof performLogin === 'function' && window.state, null, { timeout: 45000 });
      await waitModal(page, SHARE_ID);
      const s = await snapshot(page);
      a.equal(s.author, 'tag_spammer', 'the copied link opened the shared post: ' + s.author);
    } finally { await restore(ctx); }
  }
});

tests.push({
  name: 'Post link: ?post= is parsed safely (junk characters stripped, empty param ignored)',
  accounts: ['personal'],
  covers: ['handler:openSharedPostFromUrl'],
  async run(ctx) {
    const { page, a } = ctx;
    try {
      await coldOpen(ctx, { id: encodeURIComponent('<script>x</script>'), signedIn: false });
      await page.waitForTimeout(800);
      const s = await snapshot(page);
      a.ok(!s.modalOpen, 'a junk id never opens a viewer');
      const parsed = await page.evaluate(() => postLinkId());
      a.ok(/^[A-Za-z0-9_.-]*$/.test(parsed), 'id is reduced to safe characters: ' + parsed);
      await coldOpen(ctx, { id: '', signedIn: false });
      await page.waitForTimeout(500);
      const e = await snapshot(page);
      a.ok(!e.modalOpen && !e.statusShown, 'an empty ?post= does nothing');
    } finally { await restore(ctx); }
  }
});

module.exports = { name: 'Post link opens the post', tests };
