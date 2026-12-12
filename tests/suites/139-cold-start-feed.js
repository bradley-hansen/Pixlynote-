'use strict';

/**
 * Cold-start load speed and feed photos (Bradley, Dec 12 2026, to-do #3).
 * - Skeleton header/stories/feed paint before Firebase answers; a failure or timeout still shows the real feed.
 * - The floating bottom dock fades the page out behind it so post text never peeks under the pill.
 * - Firestore starts with the persistent (IndexedDB) cache, falling back to the memory cache.
 * - Public posts load newest 10 first (limit + startAfter paging on scroll) instead of the whole collection.
 * - Feed photos: shimmer until onload, clean "Photo unavailable" on error, lazy + async below the first post.
 * - Root cause of the black "Post photo" box: blanked localStorage photos were written over the full
 *   IndexedDB copy on every boot; pixlyIdbSetCustomPosts keeps the saved photo.
 */

const fs = require('fs');
const path = require('path');

const INDEX = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
const HEAD = INDEX.split('</head>')[0];
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// Fake Firestore helpers: every query records its parts so tests can read the query back.
const FAKE_FB_SRC = function () {
  window.__pnMakeFakeFb = function (opts) {
    opts = opts || {};
    const log = { queries: [], listens: [], getDocs: 0, getDoc: [] };
    const mk = (kind, args) => ({ kind, args: Array.from(args) });
    const fb = {
      db: { fake: true },
      collection: function () { return mk('collection', arguments); },
      where: function () { return mk('where', arguments); },
      orderBy: function () { return mk('orderBy', arguments); },
      limit: function () { return mk('limit', arguments); },
      startAfter: function () { return mk('startAfter', arguments); },
      doc: function () { return mk('doc', arguments); },
      query: function () { const q = { kind: 'query', parts: Array.from(arguments) }; log.queries.push(q); return q; },
      onSnapshot: function (q, next, err) { const l = { q, next, err, unsub: false }; log.listens.push(l); return function () { l.unsub = true; }; },
      getDocs: async function (q) { log.getDocs++; log.lastGetDocs = q; if (opts.getDocs) return opts.getDocs(q, log.getDocs); return window.__pnSnap([]); },
      getDoc: async function (ref) { log.getDoc.push(ref); if (opts.getDoc) return opts.getDoc(ref); return { exists: () => false, data: () => null }; },
      setDoc: async function () {}, updateDoc: async function () {}
    };
    return { fb, log };
  };
  window.__pnSnap = function (posts, fromCache) {
    const docs = posts.map((p) => ({ id: String(p.id), data: () => p }));
    return { docs, size: docs.length, metadata: { fromCache: !!fromCache }, forEach: (fn) => docs.forEach(fn) };
  };
  window.__pnPost = function (id, extra) {
    return Object.assign({ id, author: 'pager_user', authorName: 'Pager User', image: window.__pnPng, authorAvatar: window.__pnPng, caption: 'Paged post ' + id, comments: [], tags: [], createdAtMs: id, audience: 'public' }, extra || {});
  };
  window.__pnQueryParts = function (q) {
    return (q && q.parts || []).map((p) => p.kind + ':' + JSON.stringify(p.args.filter((x) => !(x && x.fake))));
  };
};

async function installFakes(page) {
  await page.evaluate((png) => { window.__pnPng = png; }, PNG);
  await page.evaluate(FAKE_FB_SRC);
}

async function resetPager(page) {
  await page.evaluate(() => {
    window._pnFeedPage = { active: false, cursor: null, hasMore: false, loading: false, pages: 0, errorAt: 0, publicOnly: true };
    if (window._pnFeedMoreObs) { try { window._pnFeedMoreObs.disconnect(); } catch (e) {} window._pnFeedMoreObs = null; }
    state.posts = (state.posts || []).filter((p) => p && p.author !== 'pager_user' && p.author !== 'cs_photo_user');
    if (typeof switchMainTab === 'function') switchMainTab('feed');
    renderFeed();
  });
}

module.exports = {
  name: 'Cold start load speed and feed photos',
  tests: [
    {
      name: 'Cold start: Firebase SDKs are modulepreloaded, head scripts never block, skeletons ship in the HTML',
      accounts: ['signed-out'],
      async run({ a }) {
        ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'].forEach((m) => {
          a.ok(new RegExp('<link rel="modulepreload" href="https://www\\.gstatic\\.com/firebasejs/13\\.2\\.0/' + m.replace('.', '\\.') + '" crossorigin>').test(HEAD), 'head modulepreloads ' + m);
        });
        const headScripts = HEAD.match(/<script[^>]*\ssrc=[^>]*>/g) || [];
        headScripts.forEach((tag) => a.ok(/\s(defer|async)\b|type="module"/.test(tag), 'head script is non-blocking: ' + tag));
        a.ok(!/js\.stripe\.com|twilio|googletagmanager|gtag\/js/i.test(HEAD.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '')), 'no Stripe / Twilio / analytics script in the head');
        a.ok(HEAD.includes('<style id="pn-cold-start-css">'), 'skeleton CSS is plain CSS in the head (paints before Tailwind)');
        const stream = INDEX.slice(INDEX.indexOf('<div id="posts-stream"'), INDEX.indexOf('<div id="posts-stream"') + 3000);
        a.ok((stream.match(/class="pn-skel-card"/g) || []).length === 2, 'posts-stream ships two skeleton cards in the HTML');
        const stories = INDEX.slice(INDEX.indexOf('id="stories-container"'), INDEX.indexOf('id="stories-container"') + 2000);
        a.ok((stories.match(/class="pn-skel-story"/g) || []).length === 4, 'stories row ships four skeleton circles in the HTML');
        a.ok(INDEX.includes('const db = window.pixlyCreateFirestore({ initializeFirestore, persistentLocalCache, persistentMultipleTabManager, getFirestore }, app);'), 'Firestore starts through pixlyCreateFirestore');
      }
    },
    {
      name: 'Cold start: skeleton paints at DOMContentLoaded before Firebase answers (Firebase held back)',
      accounts: ['signed-out'],
      async run({ page, a }) {
        let release;
        const held = new Promise((r) => { release = r; });
        const holdRe = /gstatic\.com\/firebasejs/;
        await page.route(holdRe, async (route) => { await held; try { await route.abort(); } catch (e) {} });
        try {
          // Record what the parser painted the moment the feed and stories containers appear (before any app JS
          // renders them), plus whether Firebase had answered by then.
          await page.addInitScript(() => {
            try {
              const mo = new MutationObserver(() => {
                const s = document.getElementById('posts-stream');
                const st = document.getElementById('stories-container');
                if (s && st && window.__pnFirstStream === undefined && s.querySelector('.pn-skel-card')) {
                  window.__pnFirstStream = s.querySelectorAll('.pn-skel-card').length;
                  window.__pnFirstStories = st.querySelectorAll('.pn-skel-story').length;
                  window.__pnFirstFirebase = !!window.firebaseReady;
                  mo.disconnect();
                }
              });
              mo.observe(document, { childList: true, subtree: true });
            } catch (e) {}
          });
          await page.goto(page.url().split('?')[0] + '?cb=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 45000 });
          const ui = await page.evaluate(() => ({
            skel: window.__pnFirstStream || 0,
            storySkel: window.__pnFirstStories || 0,
            firebaseAtSkeleton: window.__pnFirstFirebase,
            css: !!document.getElementById('pn-cold-start-css'),
            firebaseReady: !!window.firebaseReady
          }));
          a.ok(!ui.firebaseReady, 'Firebase has not answered yet at DOMContentLoaded');
          a.ok(ui.css, 'cold-start CSS present');
          a.equal(ui.skel, 2, 'feed skeleton cards are painted by the parser: ' + JSON.stringify(ui));
          a.equal(ui.storySkel, 4, 'stories skeleton circles are painted by the parser');
          a.equal(ui.firebaseAtSkeleton, false, 'the skeleton was up before Firebase was ready');
        } finally {
          release();
          await page.unroute(holdRe);
        }
      }
    },
    {
      name: 'Cold start: empty signed-in feed shows skeleton while posts load, then the real empty state when loading settles (success + failure)',
      accounts: ['empty'],
      async run({ page, a }) {
        await page.evaluate(() => {
          window.__pnSavedPosts = state.posts; state.posts = [];
          window.__pnSavedExplore = state.explorePosts; state.explorePosts = [];
          if (typeof switchMainTab === 'function') switchMainTab('feed');
          window._pnFeedCloudPending = true; window._pnFeedCloudPendingSince = Date.now();
          renderFeed();
        });
        const loading = await page.evaluate(() => ({ skel: document.querySelectorAll('#posts-stream .pn-skel-card').length, empty: !!document.querySelector('#posts-stream .feed-empty-state') }));
        a.ok(loading.skel === 2 && !loading.empty, 'skeleton (not "feed is quiet") while the first posts query is in flight: ' + JSON.stringify(loading));
        // Failure path: Firebase failed -> settle -> real empty state (no skeleton hiding the failure).
        await page.evaluate(() => window.pixlyFeedCloudSettled('firebase-failed'));
        const failed = await page.evaluate(() => ({ skel: document.querySelectorAll('#posts-stream .pn-skel-card').length, empty: !!document.querySelector('#posts-stream .feed-empty-state'), reason: window._pnFeedCloudSettledReason }));
        a.ok(failed.skel === 0 && failed.empty, 'after a failure the real empty state shows: ' + JSON.stringify(failed));
        // Timeout path: pending longer than 8s is never a skeleton.
        await page.evaluate(() => { window._pnFeedCloudPending = true; window._pnFeedCloudPendingSince = Date.now() - 9000; renderFeed(); });
        a.ok(await page.evaluate(() => !!document.querySelector('#posts-stream .feed-empty-state')), 'pending past 8s shows the real empty state');
        // Success path: first snapshot arrives with posts -> cards render.
        await installFakes(page);
        await page.evaluate(() => {
          window._pnFeedCloudPending = true; window._pnFeedCloudPendingSince = Date.now(); renderFeed();
          window.applyCustomPostsFromRemote([window.__pnPost(1797100000001, { author: 'cs_photo_user' })], { fromPostDocs: true });
          window.pixlyFeedCloudSettled('posts');
        });
        const ok = await page.evaluate(() => ({ cards: document.querySelectorAll('#posts-stream article.post-card').length, skel: document.querySelectorAll('#posts-stream .pn-skel-card').length }));
        a.ok(ok.cards >= 1 && ok.skel === 0, 'posts replace the skeleton: ' + JSON.stringify(ok));
        await page.evaluate(() => {
          state.posts = window.__pnSavedPosts || []; state.explorePosts = window.__pnSavedExplore || [];
          window._pnFeedCloudPending = false; renderFeed();
        });
      }
    },
    {
      name: 'Cold start: bottom dock fades the page behind it so post text cannot peek under the pill (phone), hidden on desktop',
      accounts: ['personal'],
      async run({ page, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => { if (typeof switchMainTab === 'function') switchMainTab('feed'); window.scrollTo(0, 400); });
        await page.waitForTimeout(150);
        const d = await page.evaluate(() => {
          const dock = document.getElementById('bottom-dock');
          const nav = dock.querySelector('nav');
          const cs = getComputedStyle(dock, '::before');
          const r = dock.getBoundingClientRect();
          const nr = nav.getBoundingClientRect();
          return {
            content: cs.content, bg: cs.backgroundImage, pe: cs.pointerEvents, bottomPx: parseFloat(cs.bottom), topPct: cs.top,
            dockBottomGap: window.innerHeight - r.bottom, navBottom: nr.bottom, vh: window.innerHeight,
            z: getComputedStyle(dock).zIndex
          };
        });
        a.ok(d.content && d.content !== 'none', 'dock backdrop pseudo-element exists: ' + d.content);
        a.ok(/gradient/.test(d.bg) && /250, 250, 250/.test(d.bg), 'backdrop is a fade to the page colour: ' + d.bg);
        a.equal(d.pe, 'none', 'backdrop never blocks taps');
        a.ok(d.bottomPx <= -(d.dockBottomGap - 0.5), 'backdrop reaches the screen edge under the pill (gap ' + d.dockBottomGap + 'px, bottom ' + d.bottomPx + 'px)');
        a.ok(Number(d.z) >= 40, 'dock stays above feed cards (z ' + d.z + ')');
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.waitForTimeout(150);
        a.equal(await page.evaluate(() => getComputedStyle(document.getElementById('bottom-dock')).display), 'none', 'dock (and its backdrop) stay hidden on desktop');
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => window.scrollTo(0, 0));
      }
    },
    {
      name: 'Cold start: Firestore uses the persistent multi-tab cache and falls back to memory when the cache cannot start',
      accounts: ['signed-out'],
      async run({ page, a }) {
        const r = await page.evaluate(() => {
          const out = {};
          const app = { name: 'fake-app' };
          const mkFs = (throwOnInit) => {
            const calls = [];
            return {
              calls,
              initializeFirestore: (ap, settings) => { calls.push(['init', settings]); if (throwOnInit) throw Object.assign(new Error('IndexedDB blocked'), { code: 'failed-precondition' }); return { db: 'persistent', ap }; },
              persistentLocalCache: (o) => { calls.push(['plc', o]); return { kind: 'persistentLocalCache', o }; },
              persistentMultipleTabManager: () => { calls.push(['tabs']); return { kind: 'multiTab' }; },
              getFirestore: (ap) => { calls.push(['get']); return { db: 'memory', ap }; }
            };
          };
          const ok = mkFs(false);
          const db1 = window.pixlyCreateFirestore(ok, app);
          out.success = { db: db1.db, mode: window._pixlyFirestoreCacheMode, tabs: JSON.stringify(ok.calls[ok.calls.length - 1]), calls: ok.calls.map((c) => c[0]) };
          const bad = mkFs(true);
          const db2 = window.pixlyCreateFirestore(bad, app);
          out.fail = { db: db2.db, mode: window._pixlyFirestoreCacheMode, err: window._pixlyFirestoreCacheError, calls: bad.calls.map((c) => c[0]) };
          const old = mkFs(false); delete old.initializeFirestore;
          out.noInit = { db: window.pixlyCreateFirestore(old, app).db, mode: window._pixlyFirestoreCacheMode };
          // No IndexedDB (some private modes): memory cache without trying.
          const desc = Object.getOwnPropertyDescriptor(window, 'indexedDB');
          let patched = false;
          try { Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true, writable: true }); patched = true; } catch (e) {}
          const noIdb = mkFs(false);
          out.noIdb = { patched, db: window.pixlyCreateFirestore(noIdb, app).db, calls: noIdb.calls.map((c) => c[0]) };
          try { if (desc) Object.defineProperty(window, 'indexedDB', desc); else delete window.indexedDB; } catch (e) {}
          out.idbBack = typeof indexedDB !== 'undefined' && !!indexedDB;
          return out;
        });
        a.equal(r.success.db, 'persistent', 'persistent cache instance returned');
        a.equal(r.success.mode, 'persistent', 'mode recorded as persistent');
        a.ok(r.success.calls.includes('tabs') && r.success.calls.includes('plc'), 'uses persistentLocalCache with persistentMultipleTabManager: ' + r.success.calls);
        a.equal(r.fail.db, 'memory', 'init failure falls back to getFirestore');
        a.equal(r.fail.mode, 'memory', 'mode recorded as memory after failure');
        a.ok(/failed-precondition/.test(r.fail.err || ''), 'failure reason kept for debugging: ' + r.fail.err);
        a.equal(r.noInit.db, 'memory', 'SDK without initializeFirestore falls back to getFirestore');
        if (r.noIdb.patched) {
          a.equal(r.noIdb.db, 'memory', 'no IndexedDB -> memory cache');
          a.ok(!r.noIdb.calls.includes('init'), 'no IndexedDB -> does not even try the persistent cache');
        }
        a.ok(r.idbBack, 'indexedDB restored after the test');
      }
    },
    {
      name: 'Cold start: feed query is newest 10 public posts (orderBy createdAt desc + limit), next page uses startAfter',
      accounts: ['personal'],
      async run({ page, a }) {
        await installFakes(page);
        const r = await page.evaluate(() => {
          const { fb } = window.__pnMakeFakeFb();
          const first = window.__pnQueryParts(window.pixlyFeedPublicQuery(fb, null, true));
          const next = window.__pnQueryParts(window.pixlyFeedPublicQuery(fb, { cursorDoc: 1 }, true));
          const open = window.__pnQueryParts(window.pixlyFeedPublicQuery(fb, null, false));
          const noLimit = Object.assign({}, fb); delete noLimit.limit;
          return { first, next, open, noLimit: window.pixlyFeedPublicQuery(noLimit, null, true), size: window.PIXLY_FEED_PAGE_SIZE };
        });
        a.equal(r.size, 10, 'page size is 10');
        a.equal(JSON.stringify(r.first), JSON.stringify(['collection:["posts"]', 'where:["authorPrivate","==",false]', 'orderBy:["createdAt","desc"]', 'limit:[10]']), 'first page query: ' + JSON.stringify(r.first));
        a.ok(r.next.some((p) => p.startsWith('startAfter:')) && r.next[r.next.length - 1] === 'limit:[10]', 'next page adds startAfter(cursor): ' + JSON.stringify(r.next));
        a.ok(!r.open.some((p) => p.startsWith('where:')), 'open-rules mode pages the whole collection without the public filter');
        a.equal(r.noLimit, null, 'SDK without limit() -> null so callers keep the old full query');
      }
    },
    {
      name: 'Cold start: scoped posts listener pages the public query, keeps "mine" whole, and falls back when the paged query fails',
      accounts: ['personal'],
      async run({ page, a }) {
        await installFakes(page);
        await resetPager(page);
        const r = await page.evaluate(async () => {
          const savedFb = window.firebase; const savedUnsub = window._postsCollectionUnsub; const savedMode = window._postsScopedMode;
          const { fb, log } = window.__pnMakeFakeFb();
          window.firebase = fb;
          const out = {};
          try {
            await window.attachScopedPostsListeners(function () {});
            out.queries = log.listens.map((l) => window.__pnQueryParts(l.q));
            const pub = log.listens.find((l) => window.__pnQueryParts(l.q).some((p) => p === 'limit:[10]'));
            const posts = []; for (let i = 0; i < 10; i++) posts.push(window.__pnPost(1797200000000 - i));
            pub.next(window.__pnSnap(posts));
            out.afterFirst = { active: window._pnFeedPage.active, hasMore: window._pnFeedPage.hasMore, cursorId: window._pnFeedPage.cursor && window._pnFeedPage.cursor.id };
            out.sentinel = !!document.getElementById('feed-load-more');
            // Failure: paged query rejected (e.g. missing index) -> re-listen with the old unpaged public query.
            const before = log.listens.length;
            pub.err({ code: 'failed-precondition' });
            out.fallback = log.listens.slice(before).map((l) => window.__pnQueryParts(l.q));
            out.activeAfterFallback = window._pnFeedPage.active;
            // permission-denied on the paged query is a real denial: no re-listen.
            const n2 = log.listens.length;
            const pub2 = log.listens.slice(0).reverse().find((l) => window.__pnQueryParts(l.q).some((p) => p === 'limit:[10]'));
            if (pub2) pub2.err({ code: 'permission-denied' });
            out.noRelisten = log.listens.length === n2;
          } finally {
            try { window._postsCollectionUnsub && window._postsCollectionUnsub(); } catch (e) {}
            window.firebase = savedFb; window._postsCollectionUnsub = savedUnsub; window._postsScopedMode = savedMode;
          }
          return out;
        });
        const pubQ = r.queries.find((q) => q.includes('limit:[10]'));
        a.ok(pubQ && pubQ.includes('where:["authorPrivate","==",false]') && pubQ.includes('orderBy:["createdAt","desc"]'), 'public listener is the paged query: ' + JSON.stringify(r.queries));
        const mine = r.queries.find((q) => q.includes('where:["author","==","reg_personal"]'));
        a.ok(mine && !mine.some((p) => p.startsWith('limit:')), 'your own posts listener is unchanged (no limit): ' + JSON.stringify(mine));
        a.ok(r.afterFirst.active && r.afterFirst.hasMore && r.afterFirst.cursorId === String(1797200000000 - 9), 'full first page -> hasMore with cursor at the 10th doc: ' + JSON.stringify(r.afterFirst));
        a.ok(r.sentinel, 'feed ends with the load-more loader while older posts remain');
        a.ok(r.fallback.length === 1 && !r.fallback[0].some((p) => p.startsWith('limit:')) && r.fallback[0].includes('where:["authorPrivate","==",false]'), 'paged failure re-listens with the old full public query: ' + JSON.stringify(r.fallback));
        a.ok(!r.activeAfterFallback, 'paging turns off after the fallback (no loader for a full list)');
        a.ok(r.noRelisten, 'permission-denied does not loop into re-listening');
        await resetPager(page);
      }
    },
    {
      name: 'Cold start: scrolling to the feed end loads the next page; end of feed, empty page and errors are handled',
      accounts: ['personal'],
      async run({ page, a }) {
        await installFakes(page);
        await resetPager(page);
        const r = await page.evaluate(async () => {
          const out = {};
          const page1 = []; for (let i = 0; i < 10; i++) page1.push(window.__pnPost(1797300000000 - i));
          const page2 = []; for (let i = 0; i < 10; i++) page2.push(window.__pnPost(1797290000000 - i));
          const page3 = []; for (let i = 0; i < 3; i++) page3.push(window.__pnPost(1797280000000 - i));
          let calls = 0;
          const { fb, log } = window.__pnMakeFakeFb({ getDocs: async () => { calls++; return window.__pnSnap(calls === 1 ? page2 : page3); } });
          window.applyCustomPostsFromRemote(page1, { fromPostDocs: true });
          window.pixlyNoteFeedFirstPage(window.__pnSnap(page1), true);
          renderFeed();
          out.loaderShown = !!document.getElementById('feed-load-more');
          out.bannerHidden = !/You're all caught up/.test(document.getElementById('posts-stream').textContent);
          await window.pixlyLoadMoreFeedPosts(fb);
          out.afterP2 = { hasMore: window._pnFeedPage.hasMore, have: page2.every((p) => !!document.querySelector('#posts-stream article[data-post-id="' + p.id + '"]')), q: window.__pnQueryParts(log.lastGetDocs) };
          await window.pixlyLoadMoreFeedPosts(fb);
          out.afterP3 = { hasMore: window._pnFeedPage.hasMore, loader: !!document.getElementById('feed-load-more'), banner: /You're all caught up/.test(document.getElementById('posts-stream').textContent), have: page3.every((p) => !!document.querySelector('#posts-stream article[data-post-id="' + p.id + '"]')) };
          out.noMoreCall = await window.pixlyLoadMoreFeedPosts(fb);
          out.calls = calls;
          // Newest-first order holds across pages.
          const ids = Array.from(document.querySelectorAll('#posts-stream article[data-post-id]')).map((el) => Number(el.getAttribute('data-post-id'))).filter((n) => n >= 1797280000000 - 2 && n <= 1797300000000);
          out.sorted = ids.every((v, i) => i === 0 || ids[i - 1] > v);
          return out;
        });
        a.ok(r.loaderShown && r.bannerHidden, 'loader (not "all caught up") ends the feed while more posts exist');
        a.ok(r.afterP2.hasMore && r.afterP2.have, 'page 2 posts render: ' + JSON.stringify(r.afterP2));
        a.ok(r.afterP2.q.some((p) => p.startsWith('startAfter:')), 'page 2 query uses startAfter');
        a.ok(!r.afterP3.hasMore && !r.afterP3.loader && r.afterP3.banner && r.afterP3.have, 'short last page ends the feed with "all caught up": ' + JSON.stringify(r.afterP3));
        a.ok(r.noMoreCall === false && r.calls === 2, 'no request after the end of the feed');
        a.ok(r.sorted, 'posts stay newest-first across pages');
        // Error path
        await resetPager(page);
        const e = await page.evaluate(async () => {
          const p1 = []; for (let i = 0; i < 10; i++) p1.push(window.__pnPost(1797400000000 - i));
          const { fb } = window.__pnMakeFakeFb({ getDocs: async () => { throw Object.assign(new Error('offline'), { code: 'unavailable' }); } });
          window.applyCustomPostsFromRemote(p1, { fromPostDocs: true });
          window.pixlyNoteFeedFirstPage(window.__pnSnap(p1), true);
          await window.pixlyLoadMoreFeedPosts(fb);
          const note = document.querySelector('#feed-load-more .pn-feed-more-note');
          return { hasMore: window._pnFeedPage.hasMore, errorAt: window._pnFeedPage.errorAt > 0, note: note ? note.textContent : '', loading: window._pnFeedPage.loading };
        });
        a.ok(e.hasMore && e.errorAt && !e.loading, 'a failed page keeps hasMore and records the error: ' + JSON.stringify(e));
        a.ok(/Couldn't load more posts/.test(e.note), 'a plain error line replaces the loader: ' + e.note);
        // Empty first page: nothing more to load, no loader.
        await resetPager(page);
        const empty = await page.evaluate(() => { window.pixlyNoteFeedFirstPage(window.__pnSnap([]), true); renderFeed(); return { hasMore: window._pnFeedPage.hasMore, loader: !!document.getElementById('feed-load-more') }; });
        a.ok(!empty.hasMore && !empty.loader, 'empty first page -> no loader: ' + JSON.stringify(empty));
        // Real scroll: the IntersectionObserver asks for the next page.
        await resetPager(page);
        const scrolled = await page.evaluate(async () => {
          const savedFb = window.firebase; const savedReady = window.firebaseReady;
          const p1 = []; for (let i = 0; i < 10; i++) p1.push(window.__pnPost(1797500000000 - i));
          const p2 = []; for (let i = 0; i < 2; i++) p2.push(window.__pnPost(1797490000000 - i));
          const { fb, log } = window.__pnMakeFakeFb({ getDocs: async () => window.__pnSnap(p2) });
          window.firebase = fb; window.firebaseReady = true;
          try {
            window.applyCustomPostsFromRemote(p1, { fromPostDocs: true });
            window.pixlyNoteFeedFirstPage(window.__pnSnap(p1), true);
            renderFeed();
            window.scrollTo(0, document.body.scrollHeight);
            for (let i = 0; i < 40 && log.getDocs === 0; i++) await new Promise((r) => setTimeout(r, 100));
            for (let i = 0; i < 20 && window._pnFeedPage.loading; i++) await new Promise((r) => setTimeout(r, 100));
            return { calls: log.getDocs, got: !!document.querySelector('#posts-stream article[data-post-id="' + p2[0].id + '"]') };
          } finally { window.firebase = savedFb; window.firebaseReady = savedReady; }
        });
        a.ok(scrolled.calls >= 1 && scrolled.got, 'scrolling to the end loaded the next page: ' + JSON.stringify(scrolled));
        await resetPager(page);
        await page.evaluate(() => window.scrollTo(0, 0));
      }
    },
    {
      name: 'Cold start: liked/saved posts older than the loaded pages are fetched by id (success + missing + error)',
      accounts: ['personal'],
      async run({ page, a }) {
        await installFakes(page);
        const r = await page.evaluate(async () => {
          const savedLiked = state.likedPostIds; const savedSaved = state.savedPostIds;
          state.likedPostIds = new Set(Array.from(savedLiked || []).concat(['1797600000001', '1797600000002']));
          state.savedPostIds = new Set(Array.from(savedSaved || []).concat(['1797600000003']));
          const { fb, log } = window.__pnMakeFakeFb({ getDoc: async (ref) => {
            const id = ref.args[2];
            if (id === '1797600000001') return { exists: () => true, data: () => window.__pnPost(1797600000001) };
            if (id === '1797600000003') throw Object.assign(new Error('denied'), { code: 'permission-denied' });
            return { exists: () => false, data: () => null };
          } });
          let n = 0;
          try { n = await window.pixlyBackfillReferencedPosts(fb); } finally { state.likedPostIds = savedLiked; state.savedPostIds = savedSaved; }
          const asked = log.getDoc.map((d) => d.args[2]).sort();
          const loaded = !!state.posts.find((p) => String(p.id) === '1797600000001');
          state.posts = state.posts.filter((p) => p.author !== 'pager_user');
          return { n, asked, loaded };
        });
        a.equal(r.n, 1, 'one referenced post came back');
        a.equal(JSON.stringify(r.asked), JSON.stringify(['1797600000001', '1797600000002', '1797600000003']), 'only the missing liked/saved ids were requested');
        a.ok(r.loaded, 'the fetched post is available to Likes/Saved');
      }
    },
    {
      name: 'Feed photos: shimmer until onload, clean fallback on error (no broken icon), blank src never rendered, lazy + async below the first post',
      accounts: ['personal'],
      async run({ page, a }) {
        await installFakes(page);
        await resetPager(page);
        const port = new URL(page.url()).port;
        const ids = await page.evaluate((port) => {
          const now = 1797900000000;
          const good = window.__pnPost(now, { author: 'cs_photo_user' });
          const broken = window.__pnPost(now - 1, { author: 'cs_photo_user', image: 'http://127.0.0.1:' + port + '/missing-cold-start-' + Date.now() + '.jpg' });
          const blank = window.__pnPost(now - 2, { author: 'cs_photo_user', image: '' });
          const undef = window.__pnPost(now - 3, { author: 'cs_photo_user', image: 'undefined' });
          window.applyCustomPostsFromRemote([good, broken, blank, undef], { fromPostDocs: true });
          if (typeof switchMainTab === 'function') switchMainTab('feed');
          renderFeed();
          return { good: good.id, broken: broken.id, blank: blank.id, undef: undef.id };
        }, port);
        await page.waitForTimeout(3200); // broken photo: one quiet retry after 1.2s, then the fallback
        const r = await page.evaluate((ids) => {
          const info = (id) => {
            const w = document.querySelector('#posts-stream .post-image-wrapper[data-post-id="' + id + '"]');
            const img = w && w.querySelector('img');
            return {
              cls: w ? w.className : '', src: img ? img.getAttribute('src') : 'NOIMG', hasSrcAttr: img ? img.hasAttribute('src') : false,
              display: img ? getComputedStyle(img).display : '', vis: img ? getComputedStyle(img).visibility : '', opacity: img ? getComputedStyle(img).opacity : '',
              loading: img ? img.getAttribute('loading') : '', decoding: img ? img.getAttribute('decoding') : '', prio: img ? img.getAttribute('fetchpriority') : '',
              fallback: w && w.querySelector('.pn-img-fallback') ? w.querySelector('.pn-img-fallback').textContent.trim() : '',
              bg: w ? getComputedStyle(w).backgroundColor : ''
            };
          };
          const all = Array.from(document.querySelectorAll('#posts-stream img[alt="Post photo"]'));
          return { good: info(ids.good), broken: info(ids.broken), blank: info(ids.blank), undef: info(ids.undef),
            first: { loading: all[0] && all[0].getAttribute('loading'), prio: all[0] && all[0].getAttribute('fetchpriority') },
            rest: all.slice(1).map((i) => (i.getAttribute('loading') || '') + '/' + (i.getAttribute('decoding') || '')) };
        }, ids);
        a.ok(/pn-img-ready/.test(r.good.cls) && !/pn-img-loading/.test(r.good.cls) && r.good.opacity === '1', 'valid photo clears the shimmer on load: ' + JSON.stringify(r.good));
        a.ok(/pn-img-failed/.test(r.broken.cls) && !/pn-img-loading/.test(r.broken.cls), 'broken photo ends in the failed state: ' + r.broken.cls);
        a.equal(r.broken.display, 'none', 'broken <img> is hidden (no browser broken-image icon or alt text)');
        a.equal(r.broken.fallback, 'Photo unavailable', 'clean fallback text shows');
        a.ok(!/rgb\(10, 10, 10\)/.test(r.broken.bg), 'no black box behind a failed photo: ' + r.broken.bg);
        [['blank', r.blank], ['undefined', r.undef]].forEach(([label, x]) => {
          a.ok(!x.hasSrcAttr, label + ' photo renders no src attribute (no broken icon): ' + JSON.stringify(x));
          a.equal(x.vis, 'hidden', label + ' photo <img> is invisible');
          a.ok(/pn-img-loading/.test(x.cls), label + ' photo shows the shimmer until the real photo arrives');
        });
        a.ok(r.first.loading === 'eager' && r.first.prio === 'high', 'first feed photo is eager + fetchpriority=high: ' + JSON.stringify(r.first));
        a.ok(r.rest.length >= 1 && r.rest.every((x) => x === 'lazy/async'), 'photos below the first post are lazy + async: ' + JSON.stringify(r.rest));
        // The blanked photo arrives later (IndexedDB / Firestore): the card paints it and the shimmer clears.
        await page.evaluate((ids) => { window.applyCustomPostsFromRemote([window.__pnPost(ids.blank, { author: 'cs_photo_user' })], { fromPostDocs: true }); }, ids);
        await page.waitForTimeout(300);
        const healed = await page.evaluate((id) => { const w = document.querySelector('#posts-stream .post-image-wrapper[data-post-id="' + id + '"]'); const img = w.querySelector('img'); return { cls: w.className, src: (img.getAttribute('src') || '').slice(0, 22) }; }, ids.blank);
        a.ok(/pn-img-ready/.test(healed.cls) && healed.src.startsWith('data:image/png'), 'late photo replaces the shimmer: ' + JSON.stringify(healed));
        // img.complete already true before the handler: pixlyWireFeedImages settles it.
        const wired = await page.evaluate(async (png) => {
          const host = document.createElement('div');
          host.innerHTML = '<div class="post-image-wrapper pn-img-loading relative"><img class="pn-feed-img" alt="Post photo" src="' + png + '"></div>';
          document.body.appendChild(host);
          const img = host.querySelector('img');
          for (let i = 0; i < 20 && !img.complete; i++) await new Promise((r) => setTimeout(r, 25));
          window.pixlyWireFeedImages(host);
          const cls = host.firstChild.className; host.remove(); return cls;
        }, PNG);
        a.ok(/pn-img-ready/.test(wired) && !/pn-img-loading/.test(wired), 'already-complete photos settle without waiting for onload: ' + wired);
        await resetPager(page);
      }
    },
    {
      name: 'Root cause: a photo blanked in localStorage no longer wipes the full IndexedDB copy (success + first-save paths)',
      accounts: ['personal'],
      async run({ page, a }) {
        const r = await page.evaluate(async (png) => {
          const big = 'data:image/jpeg;base64,' + 'A'.repeat(40000);
          const u = state.currentUser.username;
          const key = getAccountStorageKey('pixly_custom_posts', u);
          const savedIdb = await idbStorage.get(key);
          const savedLs = localStorage.getItem(key);
          const id = 1797017281430;
          const out = {};
          try {
            // Previous session saved the full photo in IndexedDB.
            await idbStorage.set(key, JSON.stringify([{ id, author: 'digitalassetpro', image: big, authorAvatar: big, caption: 'x', comments: [], tags: [] }]));
            // This boot restored the localStorage copy (photo blanked to '') and persisted it.
            state.posts = state.posts.filter((p) => p.id !== id);
            state.posts.unshift({ id, author: 'digitalassetpro', image: '', authorAvatar: '', caption: 'x', comments: [], tags: [] });
            persistState();
            await window._pnIdbPostsChain;
            const after = JSON.parse(await idbStorage.get(key)).find((p) => p.id === id);
            out.kept = { image: after && after.image.length, avatar: after && after.authorAvatar.length };
            out.lsStripped = (JSON.parse(localStorage.getItem(key)).find((p) => p.id === id) || {}).image === '';
            // A new real photo still replaces the saved one.
            state.posts.find((p) => p.id === id).image = png;
            persistState();
            await window._pnIdbPostsChain;
            out.replaced = JSON.parse(await idbStorage.get(key)).find((p) => p.id === id).image === png;
            // First save (nothing in IndexedDB yet): blank is written as-is, no crash.
            await idbStorage.set(key, '');
            state.posts.find((p) => p.id === id).image = '';
            persistState();
            await window._pnIdbPostsChain;
            const raw = await idbStorage.get(key);
            out.firstSave = JSON.parse(raw).find((p) => p.id === id).image === '';
          } finally {
            state.posts = state.posts.filter((p) => p.id !== id);
            if (savedIdb) await idbStorage.set(key, savedIdb); else await idbStorage.set(key, '[]');
            if (savedLs !== null) localStorage.setItem(key, savedLs);
            persistState();
            await window._pnIdbPostsChain;
          }
          return out;
        }, PNG);
        a.equal(r.kept.image, 40023, 'full photo survives in IndexedDB after a blank persist');
        a.equal(r.kept.avatar, 40023, 'full author avatar survives too');
        a.ok(r.lsStripped, 'localStorage still stores the light copy (quota safe)');
        a.ok(r.replaced, 'a new real photo still overwrites the saved one');
        a.ok(r.firstSave, 'first save with no prior copy writes normally');
      }
    }
  ]
};
