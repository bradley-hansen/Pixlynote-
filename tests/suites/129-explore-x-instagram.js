'use strict';

/**
 * Explore > X and Explore > Instagram, plus the unified embed loader (PixlyEmbeds). Both tabs show posts listed in
 * platform-feeds/x.json and platform-feeds/instagram.json through each platform's own official embed (X: publish.x.com
 * oEmbed + platform.twitter.com/widgets.js; Instagram: the official blockquote + www.instagram.com/embed.js, because its
 * oEmbed needs a token). Everything is routed locally here: the feed files, oEmbed answers and both widget scripts are
 * stubbed, so nothing depends on X or Instagram being up, except the screenshot tests at the end, which let the real
 * embeds load and never assert on what they render.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SHOTS = process.env.X_SHOTS || path.join(ROOT, 'shots', 'explore-x-instagram');
const X_FEED_RE = /platform-feeds\/x\.json/;
const IG_FEED_RE = /platform-feeds\/instagram\.json/;
const X_OEMBED_RE = /^https:\/\/publish\.x\.com\/oembed/;
const X_JS = 'https://platform.twitter.com/widgets.js';
const IG_JS = 'https://www.instagram.com/embed.js';
const X_GONE = '2000000000000000002';
const X_SLOW = '2000000000000000003';

const X_FIXTURE = { posts: [
  { url: 'https://x.com/NASA/status/2000000000000000001', title: 'First fixture post' },
  { url: 'https://x.com/natgeo/status/2000000000000000004', title: 'Second fixture post' },
  { url: 'https://twitter.com/NBA/status/2000000000000000005', title: 'Third fixture post' }
] };
const IG_FIXTURE = { posts: [
  { url: 'https://www.instagram.com/p/DgoMWfUDEKh/', title: 'First Instagram fixture' },
  { url: 'https://www.instagram.com/p/DgnVN8gvDk7/', title: 'Second Instagram fixture' },
  { url: 'https://www.instagram.com/p/DgibMIkBkX8/', title: 'Third Instagram fixture' }
] };

async function shot(page, name) {
  await page.waitForTimeout(400);  // let pill colour transitions finish
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png') });
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };

/** Routes a feed file. mode: an object (served as JSON) or 'network' | 'http500' | 'badJson' | 'wrongShape' | { delay, body }. */
async function routeFeed(page, re, mode) {
  const handler = async (route) => {
    if (mode === 'network') return route.abort();
    if (mode === 'http500') return route.fulfill({ status: 500, headers: CORS, contentType: 'application/json', body: '{"error":"x"}' });
    if (mode === 'badJson') return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '<html>oops</html>' });
    if (mode === 'wrongShape') return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '{"nope":1}' });
    if (mode && mode.delay) { await new Promise((r) => setTimeout(r, mode.delay)); return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify(mode.body) }); }
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify(mode) });
  };
  await page.route(re, handler);
  return () => page.unroute(re, handler).catch(() => {});
}

/**
 * Stubs X's oEmbed + widgets.js and Instagram's embed.js, and counts every request. opts.xScript / opts.igScript =
 * 'blocked' makes that script fail to load (tracker blocker); opts.hang = ids whose widget never renders.
 */
async function stubEmbeds(page, opts) {
  opts = opts || {};
  const hits = { xScript: 0, igScript: 0, oembed: 0, oembedUrls: [] };
  const xJs = `window.__xLoadCalls = 0; window.twttr = { widgets: { load: function (el) { window.__xLoadCalls++;
    (el || document).querySelectorAll('blockquote.twitter-tweet').forEach(function (bq) {
      var a = bq.querySelector('a'); var m = a && a.href.match(/status\\/(\\d+)/); var id = m && m[1];
      if (${JSON.stringify(opts.hang || [])}.indexOf(id) >= 0) return;
      var d = document.createElement('div'); d.className = 'twitter-tweet twitter-tweet-rendered'; d.style.cssText = 'width:100%;min-height:180px';
      d.innerHTML = '<iframe title="X post ' + id + '" srcdoc="<body style=&quot;margin:0;font:13px sans-serif;background:#fff;color:#111&quot;><div style=&quot;padding:14px&quot;>X post (test stub) ' + id + '</div></body>" style="width:100%;height:180px;border:0"></iframe>';
      bq.replaceWith(d);
    }); } } };`;
  const igJs = `window.__igProcessCalls = 0; window.instgrm = { Embeds: { process: function () { window.__igProcessCalls++;
    document.querySelectorAll('blockquote.instagram-media').forEach(function (bq) {
      var d = document.createElement('iframe'); d.className = 'instagram-media instagram-media-rendered'; d.title = 'Instagram post (test stub)';
      d.srcdoc = '<body style="margin:0;font:13px sans-serif;background:#fff;color:#111"><div style="padding:14px">Instagram post (test stub)</div></body>';
      d.style.cssText = 'width:100%;height:240px;border:0'; bq.replaceWith(d);
    }); } } };`;
  const hX = (route) => { hits.xScript++; return opts.xScript === 'blocked' ? route.abort() : route.fulfill({ status: 200, contentType: 'application/javascript', body: xJs }); };
  const hI = (route) => { hits.igScript++; return opts.igScript === 'blocked' ? route.abort() : route.fulfill({ status: 200, contentType: 'application/javascript', body: igJs }); };
  const hO = (route) => {
    hits.oembed++;
    const url = new URL(route.request().url()).searchParams.get('url') || '';
    hits.oembedUrls.push(url);
    if (url.includes(X_GONE)) return route.fulfill({ status: 404, headers: CORS, contentType: 'application/json', body: '{"error":"Not Found"}' });
    const html = '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Stub text for ' + url + ' <script>window.__oembedXss=1</script></p>&mdash; Stub (@stub) <a href="' + url.replace('https://x.com/', 'https://twitter.com/') + '?ref_src=twsrc%5Etfw" onclick="window.__oembedXss=2">December 7, 2026</a></blockquote>\n';
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ url, author_name: 'Stub', html, type: 'rich', version: '1.0' }) });
  };
  await page.route(X_JS, hX); await page.route(IG_JS, hI); await page.route(X_OEMBED_RE, hO);
  return { hits, off: async () => { for (const [u, h] of [[X_JS, hX], [IG_JS, hI], [X_OEMBED_RE, hO]]) await page.unroute(u, h).catch(() => {}); } };
}

async function setup(page, h, width, height) {
  await page.setViewportSize({ width: width || 390, height: height || 844 });
  await h.gotoMainTab(page, 'explore');
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    try { sessionStorage.removeItem('pixly_embed_cache_v1'); } catch (e) {}
    if (window.PixlyEmbeds) { PixlyEmbeds._resetMemory(); PixlyEmbeds._resetScripts(); }
    // earlier tests may have left a stubbed widget script behind: start every test with none loaded
    ['x-embed-script', 'instagram-embed-script'].forEach((id) => { const el = document.getElementById(id); if (el) el.remove(); });
    delete window.twttr; delete window.instgrm;
    window._embedFeeds = { x: { status: 'idle', items: [], gen: 0 }, instagram: { status: 'idle', items: [], gen: 0 } };
    window.PIXLY_EMBED_TIMEOUT_MS = 10000;
    setExploreSource('pixlynote');
    const i = document.getElementById('explore-search-input'); if (i) i.value = '';
  });
}

async function teardown(page) {
  await page.evaluate(() => { try { setExploreSource('pixlynote'); window._embedFeeds = { x: { status: 'idle', items: [], gen: 0 }, instagram: { status: 'idle', items: [], gen: 0 } }; window.PIXLY_EMBED_TIMEOUT_MS = 10000; sessionStorage.removeItem('pixly_embed_cache_v1'); PixlyEmbeds._resetMemory(); } catch (e) {} }).catch(() => {});
  await page.setViewportSize({ width: 390, height: 844 }).catch(() => {});
}

const vis = (page, sel) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  if (!el) return false;
  const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
  return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
}, sel);

const pill = (page, k) => page.evaluate((k) => {
  const b = document.getElementById('explore-pill-' + k);
  return { pressed: b.getAttribute('aria-pressed'), purple: /from-violet-600/.test(b.className) };
}, k);

const listText = (page, key) => page.evaluate((key) => (document.getElementById('explore-' + key + '-list') || {}).innerText || '', key);
const cardCount = (page, key) => page.evaluate((key) => document.querySelectorAll('#explore-' + key + '-list .pixly-embed-card').length, key);

async function openTab(page, key) {
  await page.click('#explore-pill-' + key);
  await page.waitForFunction((key) => window._embedFeeds && !['idle', 'loading'].includes(window._embedFeeds[key].status), key, { timeout: 8000 });
  await page.waitForTimeout(400);
}
// waits until every card has settled into a rendered embed or a fallback card
async function settled(page, key, timeout) {
  await page.waitForFunction((key) => {
    const cards = Array.from(document.querySelectorAll('#explore-' + key + '-list .pixly-embed-card'));
    return cards.length > 0 && cards.every((c) => c.dataset.embedState === 'ready' || c.dataset.embedState === 'fallback');
  }, key, { timeout: timeout || 8000 });
}

module.exports = {
  name: 'Explore X and Instagram feeds + unified embed loader',
  tests: [
    {
      name: 'X pill: posts from platform-feeds/x.json replace Creators/Posts; handle, caption, Open on X; Pixlynote pill restores Explore',
      accounts: ['personal'],
      covers: ['el:#explore-pill-x', 'el:#explore-pill-instagram', 'el:#explore-pill-pixlynote', 'el:#explore-x-panel', 'el:#explore-x-list', 'handler:setExploreSource', 'handler:loadEmbedFeed', 'handler:renderEmbedFeed', 'handler:loadXFeed'],
      async run({ page, h, a }) {
        await setup(page, h);
        const st = await stubEmbeds(page);
        const unroute = await routeFeed(page, X_FEED_RE, X_FIXTURE);
        try {
          await openTab(page, 'x');
          await settled(page, 'x');
          a.equal((await pill(page, 'x')).pressed, 'true', 'X selected'); a.ok((await pill(page, 'x')).purple, 'X pill turns purple');
          a.equal((await pill(page, 'pixlynote')).pressed, 'false', 'Pixlynote unselected');
          a.equal((await pill(page, 'instagram')).pressed, 'false', 'Instagram unselected');
          a.ok(await vis(page, '#explore-x-panel'), 'X panel shows');
          a.ok(!(await vis(page, '#explore-creators-container')) && !(await vis(page, '#explore-grid')) && !(await vis(page, '#explore-tab-btn-posts')), 'Creators and Posts/Notes are hidden');
          a.ok(await page.evaluate(() => document.getElementById('explore-coming-soon').classList.contains('hidden')), 'no coming-soon note for X');
          a.equal(await cardCount(page, 'x'), 3, 'one card per post');
          const txt = await listText(page, 'x');
          a.ok(txt.includes('@NASA') && txt.includes('@natgeo') && txt.includes('@NBA'), 'handles show');
          a.ok(txt.includes('First fixture post'), 'caption shows');
          a.equal((txt.match(/Open on X/g) || []).length, 3, 'Open on X on every card');
          const links = await page.evaluate(() => Array.from(document.querySelectorAll('#explore-x-list article a')).map((x) => ({ h: x.href, rel: x.rel, t: x.target })));
          a.ok(links.length >= 6 && links.every((l) => /^https:\/\/x\.com\//.test(l.h) && l.t === '_blank' && /noopener/.test(l.rel)), 'header links go to x.com in a new tab with noopener');
          a.ok(links.some((l) => l.h === 'https://x.com/NBA/status/2000000000000000005'), 'twitter.com urls are normalised to x.com');
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-x-list .twitter-tweet-rendered').length), 3, 'X embeds rendered');
          a.ok(!(await page.evaluate(() => window.__oembedXss)), 'script and handlers in the oEmbed answer never ran');
          await page.click('#explore-pill-pixlynote');
          await page.waitForTimeout(200);
          a.ok(await vis(page, '#explore-tab-btn-posts') && !(await vis(page, '#explore-x-panel')), 'Pixlynote pill restores Explore');
          a.equal(await cardCount(page, 'x'), 0, 'X cards are dropped when leaving the tab');
          a.equal((await pill(page, 'pixlynote')).pressed, 'true', 'Pixlynote selected again');
        } finally { await unroute(); await st.off(); await teardown(page); }
      }
    },
    {
      name: 'Instagram pill: posts from platform-feeds/instagram.json as official blockquote embeds; handle, caption, Open on Instagram',
      accounts: ['personal'],
      covers: ['el:#explore-instagram-panel', 'el:#explore-instagram-list', 'handler:loadInstagramFeed'],
      async run({ page, h, a }) {
        await setup(page, h);
        const st = await stubEmbeds(page);
        const unroute = await routeFeed(page, IG_FEED_RE, IG_FIXTURE);
        try {
          await openTab(page, 'instagram');
          await settled(page, 'instagram');
          a.equal((await pill(page, 'instagram')).pressed, 'true', 'Instagram selected'); a.ok((await pill(page, 'instagram')).purple, 'Instagram pill turns purple');
          a.ok(await vis(page, '#explore-instagram-panel'), 'Instagram panel shows');
          a.ok(!(await vis(page, '#explore-x-panel')), 'X panel hidden');
          a.ok(await page.evaluate(() => document.getElementById('explore-coming-soon').classList.contains('hidden')), 'no coming-soon note for Instagram');
          a.equal(await cardCount(page, 'instagram'), 3, 'one card per post');
          const txt = await listText(page, 'instagram');
          a.ok(txt.includes('Second Instagram fixture'), 'caption shows');
          a.equal((txt.match(/Open on Instagram/g) || []).length, 3, 'Open on Instagram on every card');
          const links = await page.evaluate(() => Array.from(document.querySelectorAll('#explore-instagram-list article > div a')).map((x) => ({ h: x.href, rel: x.rel, t: x.target })));
          a.ok(links.some((l) => l.h === 'https://www.instagram.com/p/DgoMWfUDEKh/') && links.every((l) => /^https:\/\/www\.instagram\.com\//.test(l.h) && l.t === '_blank' && /noopener/.test(l.rel)), 'links go to instagram.com in a new tab with noopener');
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-instagram-list iframe.instagram-media-rendered').length), 3, 'Instagram embeds rendered');
          a.ok((await page.evaluate(() => window.__igProcessCalls)) >= 1, 'instgrm.Embeds.process() ran');
          await shot(page, 'instagram-tab-stub-390');
        } finally { await unroute(); await st.off(); await teardown(page); }
      }
    },
    {
      name: 'Widget scripts load lazily: nothing for X or Instagram at startup; each script once, on first open of its pill; hydration re-runs on every render',
      accounts: ['personal'],
      covers: ['handler:renderEmbedFeed'],
      async run({ page, h, a }) {
        await setup(page, h);
        const st = await stubEmbeds(page);
        const feeds = [await routeFeed(page, X_FEED_RE, X_FIXTURE), await routeFeed(page, IG_FEED_RE, IG_FIXTURE)];
        try {
          await page.waitForTimeout(500);
          a.equal(st.hits.xScript + st.hits.igScript + st.hits.oembed, 0, 'no X/Instagram requests before any pill is opened');
          a.ok(!(await page.evaluate(() => !!document.getElementById('x-embed-script') || !!document.getElementById('instagram-embed-script'))), 'no script tags added at startup');
          await page.click('#explore-pill-tiktok');
          await page.waitForTimeout(300);
          a.equal(st.hits.xScript + st.hits.igScript, 0, 'opening TikTok loads neither widget script');
          await page.click('#explore-pill-pixlynote');
          await openTab(page, 'x'); await settled(page, 'x');
          a.equal(st.hits.xScript, 1, 'widgets.js fetched once on first X open');
          a.equal(st.hits.igScript, 0, 'embed.js not fetched for X');
          const c1 = await page.evaluate(() => window.__xLoadCalls);
          a.ok(c1 >= 1, 'twttr.widgets.load ran on render (' + c1 + ')');
          await page.click('#explore-pill-pixlynote');
          await openTab(page, 'x'); await settled(page, 'x');
          a.equal(st.hits.xScript, 1, 'widgets.js not fetched again on re-open');
          a.ok((await page.evaluate(() => window.__xLoadCalls)) > c1, 'twttr.widgets.load ran again on the re-render');
          await openTab(page, 'instagram'); await settled(page, 'instagram');
          a.equal(st.hits.igScript, 1, 'embed.js fetched once on first Instagram open');
          const p1 = await page.evaluate(() => window.__igProcessCalls);
          await page.click('#explore-pill-pixlynote');
          await openTab(page, 'instagram'); await settled(page, 'instagram');
          a.equal(st.hits.igScript, 1, 'embed.js not fetched again');
          a.ok((await page.evaluate(() => window.__igProcessCalls)) > p1, 'instgrm.Embeds.process ran again on the re-render');
          a.equal(st.hits.xScript, 1, 'widgets.js still once');
        } finally { for (const f of feeds) await f(); await st.off(); await teardown(page); }
      }
    },
    {
      name: 'Loader cache: oEmbed answers are kept in memory and sessionStorage, so switching tabs (or losing memory) never refetches',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await setup(page, h);
        const st = await stubEmbeds(page);
        const unroute = await routeFeed(page, X_FEED_RE, X_FIXTURE);
        try {
          await openTab(page, 'x'); await settled(page, 'x');
          a.equal(st.hits.oembed, 3, 'first open fetches each post once');
          a.ok(st.hits.oembedUrls.every((u) => /^https:\/\/x\.com\/[A-Za-z0-9_]+\/status\/\d+$/.test(u)), 'oEmbed asked for the x.com permalink');
          const stored = await page.evaluate(() => Object.keys(JSON.parse(sessionStorage.getItem('pixly_embed_cache_v1') || '{}')));
          a.equal(stored.length, 3, 'three answers saved in sessionStorage');
          await page.click('#explore-pill-pixlynote');
          await openTab(page, 'x'); await settled(page, 'x');
          a.equal(st.hits.oembed, 3, 'switching tabs does not refetch (memory)');
          await page.click('#explore-pill-pixlynote');
          await page.evaluate(() => PixlyEmbeds._mem.clear());
          await openTab(page, 'x'); await settled(page, 'x');
          a.equal(st.hits.oembed, 3, 'empty memory still does not refetch (sessionStorage)');
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-x-list .twitter-tweet-rendered').length), 3, 'cached posts still render');
        } finally { await unroute(); await st.off(); await teardown(page); }
      }
    },
    {
      name: 'Platform detection: x.com / twitter.com, instagram.com, tiktok.com; anything else is rejected',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await setup(page, h);
        try {
          const d = await page.evaluate(() => {
            const f = (u) => { const r = PixlyEmbeds.detect(u); return r ? r.platform + '|' + r.id + '|' + r.username + '|' + r.url : null; };
            return [
              f('https://x.com/NASA/status/2129651839171780983'), f('https://twitter.com/NASA/status/2129651839171780983?s=20'), f('https://www.x.com/i/status/2129651839171780983'),
              f('https://www.instagram.com/p/DgoMWfUDEKh/'), f('https://instagram.com/natgeo/reel/DgoMWfUDEKh/?igsh=abc'), f('https://www.instagram.com/natgeo/'),
              f('https://www.tiktok.com/@nba/video/7714415798193835295'), f('https://vm.tiktok.com/abc'),
              f('https://evil.example/x.com/NASA/status/2129651839171780983'), f('javascript:alert(1)'), f(''), f('https://x.com/NASA')
            ];
          });
          a.equal(d[0], 'x|2129651839171780983|NASA|https://x.com/NASA/status/2129651839171780983', 'x.com status');
          a.equal(d[1], d[0], 'twitter.com with a query becomes the same x.com permalink');
          a.equal(d[2], 'x|2129651839171780983||https://x.com/i/status/2129651839171780983', 'i/status without a handle');
          a.equal(d[3], 'instagram|DgoMWfUDEKh||https://www.instagram.com/p/DgoMWfUDEKh/', 'instagram post');
          a.equal(d[4], 'instagram|DgoMWfUDEKh|natgeo|https://www.instagram.com/reel/DgoMWfUDEKh/', 'instagram reel with a handle');
          a.equal(d[5], null, 'instagram profile is not a post');
          a.equal(d[6], 'tiktok|7714415798193835295|nba|https://www.tiktok.com/@nba/video/7714415798193835295', 'tiktok video');
          a.equal(d.slice(7).filter((x) => x !== null).length, 0, 'short links, look-alike hosts, javascript: and empty strings are rejected');
        } finally { await teardown(page); }
      }
    },
    {
      name: 'Fallback card: Open on X when a post is deleted, its widget never renders (timeout / tracker blocker), or widgets.js is blocked',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await setup(page, h);
        // 1. one post deleted (oEmbed 404), one that never renders, one fine
        let st = await stubEmbeds(page, { hang: [X_SLOW] });
        let unroute = await routeFeed(page, X_FEED_RE, { posts: [
          { url: 'https://x.com/NASA/status/2000000000000000001', title: 'Works' },
          { url: 'https://x.com/NASA/status/' + X_GONE, title: 'Deleted post' },
          { url: 'https://x.com/NASA/status/' + X_SLOW, title: 'Blocked post' }
        ] });
        try {
          await page.evaluate(() => { window.PIXLY_EMBED_TIMEOUT_MS = 1500; });
          await openTab(page, 'x');
          await settled(page, 'x', 8000);
          const r = await page.evaluate(() => Array.from(document.querySelectorAll('#explore-x-list .pixly-embed-card')).map((c) => ({ s: c.dataset.embedState, t: c.innerText, fb: c.querySelector('.pixly-embed-fallback a') ? c.querySelector('.pixly-embed-fallback a').href : '' })));
          a.equal(r[0].s, 'ready', 'good post renders');
          a.equal(r[1].s, 'fallback', 'deleted post becomes a fallback card');
          a.ok(r[1].t.includes("This post isn't available anymore.") && r[1].t.includes('Open on X'), 'deleted post: note and Open on X');
          a.equal(r[1].fb, 'https://x.com/NASA/status/' + X_GONE, 'fallback link goes to the post');
          a.equal(r[2].s, 'fallback', 'post whose widget never renders becomes a fallback after the timeout');
          a.ok(r[2].t.includes("This post can't be shown here.") && r[2].t.includes('Open on X'), 'timeout: note and Open on X');
          await shot(page, 'x-fallback-cards-390');
        } finally { await unroute(); await st.off(); }
        // 2. widgets.js blocked outright
        await page.evaluate(() => { document.getElementById('x-embed-script') && document.getElementById('x-embed-script').remove(); delete window.twttr; PixlyEmbeds._resetScripts(); });
        st = await stubEmbeds(page, { xScript: 'blocked' });
        unroute = await routeFeed(page, X_FEED_RE, X_FIXTURE);
        try {
          await page.click('#explore-pill-pixlynote');
          await page.evaluate(() => { window._embedFeeds.x = { status: 'idle', items: [], gen: 0 }; PixlyEmbeds._resetMemory(); sessionStorage.removeItem('pixly_embed_cache_v1'); });
          await openTab(page, 'x'); await settled(page, 'x');
          const n = await page.evaluate(() => Array.from(document.querySelectorAll('#explore-x-list .pixly-embed-fallback')).length);
          a.equal(n, 3, 'all three cards fall back when widgets.js is blocked');
          a.ok((await listText(page, 'x')).includes('Open on X'), 'Open on X is offered');
          a.ok(await vis(page, '.pixly-embed-fallback a'), 'fallback link is visible');
        } finally { await unroute(); await st.off(); await teardown(page); }
        // 3. Instagram: embed.js blocked
        st = await stubEmbeds(page, { igScript: 'blocked' });
        unroute = await routeFeed(page, IG_FEED_RE, IG_FIXTURE);
        try {
          await setup(page, h);
          await openTab(page, 'instagram'); await settled(page, 'instagram');
          const t = await listText(page, 'instagram');
          a.equal((t.match(/Open on Instagram/g) || []).length, 6, 'header link + fallback button on each of three cards');
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-instagram-list .pixly-embed-fallback').length), 3, 'Instagram cards fall back when embed.js is blocked');
          await shot(page, 'instagram-fallback-cards-390');
        } finally { await unroute(); await st.off(); await teardown(page); }
      }
    },
    {
      name: 'X and Instagram: loading, empty, error (network, HTTP 500, bad JSON, wrong shape) with Try again; bad feed entries are ignored',
      accounts: ['personal'],
      covers: ['el:#btn-explore-x-retry', 'el:#btn-explore-instagram-retry'],
      async run({ page, h, a }) {
        await setup(page, h);
        const st = await stubEmbeds(page);
        try {
          for (const [key, re, fixture] of [['x', X_FEED_RE, X_FIXTURE], ['instagram', IG_FEED_RE, IG_FIXTURE]]) {
            const name = key === 'x' ? 'X' : 'Instagram';
            let un = await routeFeed(page, re, { delay: 1200, body: fixture });
            await page.click('#explore-pill-' + key);
            await page.waitForTimeout(250);
            a.ok((await listText(page, key)).includes('Loading ' + name + ' posts'), key + ': loading note while the file loads');
            await page.waitForFunction((k) => window._embedFeeds[k].status === 'ready', key, { timeout: 6000 });
            await un();
            un = await routeFeed(page, re, { posts: [] });
            await page.click('#explore-pill-pixlynote');
            await page.evaluate((k) => { window._embedFeeds[k] = { status: 'idle', items: [], gen: 0 }; }, key);
            await openTab(page, key);
            a.ok((await listText(page, key)).includes('No ' + name + ' posts yet'), key + ': empty file shows its empty note');
            await un();
            for (const mode of ['network', 'http500', 'badJson', 'wrongShape']) {
              un = await routeFeed(page, re, mode);
              await page.click('#explore-pill-pixlynote');
              await page.evaluate((k) => { window._embedFeeds[k] = { status: 'idle', items: [], gen: 0 }; }, key);
              await openTab(page, key);
              a.ok((await listText(page, key)).includes("Couldn't load " + name + ' posts'), key + ': error shown for ' + mode);
              a.ok(await vis(page, '#btn-explore-' + key + '-retry'), key + ': Try again visible for ' + mode);
              await un();
            }
            un = await routeFeed(page, re, fixture);
            await page.click('#btn-explore-' + key + '-retry');
            await settled(page, key);
            a.equal(await cardCount(page, key), 3, key + ': Try again recovers');
            await un();
            // bad entries: wrong platform, junk, duplicate, hostile caption
            un = await routeFeed(page, re, { posts: [
              { url: key === 'x' ? 'https://x.com/NASA/status/2000000000000000001' : 'https://www.instagram.com/p/DgoMWfUDEKh/', title: '<img src=x onerror=window.__xss=1>' },
              { url: key === 'x' ? 'https://x.com/NASA/status/2000000000000000001' : 'https://www.instagram.com/p/DgoMWfUDEKh/', title: 'dup' },
              { url: key === 'x' ? 'https://www.instagram.com/p/DgoMWfUDEKh/' : 'https://x.com/NASA/status/2000000000000000001' },
              { url: 'https://www.tiktok.com/@nba/video/7714415798193835295' }, { url: 'nope' }, { url: '' }, null, 'https://evil.example/', {}
            ] });
            await page.click('#explore-pill-pixlynote');
            await page.evaluate((k) => { window._embedFeeds[k] = { status: 'idle', items: [], gen: 0 }; }, key);
            await openTab(page, key); await settled(page, key);
            a.equal(await cardCount(page, key), 1, key + ': only the one valid, unique post of this platform is kept');
            a.ok(!(await page.evaluate(() => window.__xss)), key + ': hostile caption ran no script');
            a.ok((await listText(page, key)).includes('<img src=x'), key + ': caption shown as plain text');
            await un();
          }
        } finally { await st.off(); await teardown(page); }
      }
    },
    {
      name: 'Pills: Pixlynote, X, Instagram and TikTok each show exactly one icon and one label (no doubled logo); X and Instagram are no longer "coming soon"',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await setup(page, h);
        try {
          const info = await page.evaluate(() => ['pixlynote', 'x', 'instagram', 'tiktok', 'rednote'].map((k) => {
            const b = document.getElementById('explore-pill-' + k);
            const icons = b.querySelectorAll('svg, img');
            const spans = b.querySelectorAll('span');
            const ir = icons[0].getBoundingClientRect(); const sr = spans[0].getBoundingClientRect();
            return { k, icons: icons.length, spans: spans.length, label: spans[0].textContent.trim(), labelW: Math.round(sr.width), full: b.innerText.trim(), iconW: Math.round(ir.width), gap: Math.round(sr.left - ir.right), html: b.outerHTML.length };
          }));
          fs.mkdirSync(SHOTS, { recursive: true });
          fs.writeFileSync(path.join(SHOTS, 'pill-dom.json'), JSON.stringify(info, null, 2));
          info.forEach((p) => {
            a.equal(p.icons, 1, p.k + ': one icon');
            a.equal(p.spans, 1, p.k + ': one label');
            if (p.k !== 'rednote') a.equal(p.full, p.label, p.k + ': visible text is just the label (' + p.full + ')');
            a.ok(p.iconW >= 12 && p.iconW <= 16, p.k + ': icon is 14px (' + p.iconW + ')');
          });
          const same = info.filter((p) => p.k !== 'rednote' && p.k !== 'x');
          a.ok(same.every((p) => p.gap === same[0].gap), 'icon-to-label gap matches on Pixlynote/Instagram/TikTok');
          const xp = info.find((p) => p.k === 'x');
          a.equal(xp.label, 'X', 'X keeps its label for screen readers');
          a.ok(xp.labelW <= 1, 'X shows only its logo: the "X" label is hidden visually, so it no longer reads "X X" (label width ' + xp.labelW + ')');
          a.equal(info.find((p) => p.k === 'instagram').label, 'Instagram', 'Instagram label');
          await page.click('#explore-pill-rednote');
          await page.waitForTimeout(300);
          a.ok(await page.evaluate(() => document.getElementById('explore-coming-soon').classList.contains('hidden')), 'Rednote no longer says coming soon');
          a.ok(await vis(page, '#explore-rednote-panel'), 'Rednote opens its own link-card panel (tested in suite 130)');
          await page.waitForTimeout(500);
          await shot(page, 'pill-row-phone-390');
        } finally { await teardown(page); }
      }
    },
    {
      name: 'Pill row: no scrollbar at any width (scrollbar-width none, ::-webkit-scrollbar hidden), still scrolls sideways',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        for (const w of [1280, 390, 320]) {
          await setup(page, h, w, 800);
          try {
            const r = await page.evaluate(() => {
              const row = document.getElementById('explore-source-row');
              const cs = getComputedStyle(row);
              return { sbw: cs.scrollbarWidth, wk: getComputedStyle(row, '::-webkit-scrollbar').display, ox: cs.overflowX, barH: row.offsetHeight - row.clientHeight, sw: row.scrollWidth, cw: row.clientWidth };
            });
            a.equal(r.sbw, 'none', w + 'px: scrollbar-width none');
            a.equal(r.wk, 'none', w + 'px: ::-webkit-scrollbar display none');
            a.equal(r.barH, 0, w + 'px: no scrollbar height reserved');
            if (w === 320) a.ok(r.ox === 'auto' && r.sw > r.cw, 'row still scrolls sideways at 320px');
          } finally { await teardown(page); }
        }
      }
    },
    {
      name: 'Bottom clearance: the last X / Instagram / TikTok embed ends at least 96px above the page end, clear of the floating bottom nav on a phone',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await setup(page, h, 390, 844);
        const st = await stubEmbeds(page);
        const feeds = [await routeFeed(page, X_FEED_RE, X_FIXTURE), await routeFeed(page, IG_FEED_RE, IG_FIXTURE)];
        try {
          for (const key of ['x', 'instagram']) {
            await page.click('#explore-pill-pixlynote');
            await openTab(page, key); await settled(page, key);
            const mb = await page.evaluate((k) => parseFloat(getComputedStyle(document.getElementById('explore-' + k + '-panel')).marginBottom), key);
            a.ok(mb >= 96, key + ': panel bottom margin is ' + mb + 'px (>= 96)');
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            await page.evaluate(() => { const m = document.querySelector('main'); if (m) m.scrollTop = m.scrollHeight; });
            await page.waitForTimeout(300);
            const g = await page.evaluate((k) => {
              const cards = document.querySelectorAll('#explore-' + k + '-list .pixly-embed-card');
              const last = cards[cards.length - 1].getBoundingClientRect();
              const dock = document.querySelector('#bottom-dock > *') || document.getElementById('bottom-dock');
              const d = dock.getBoundingClientRect();
              return { lastBottom: Math.round(last.bottom), dockTop: Math.round(d.top), vh: window.innerHeight };
            }, key);
            a.ok(g.lastBottom <= g.dockTop - 8, key + ': last embed bottom ' + g.lastBottom + ' sits above the nav top ' + g.dockTop);
            await shot(page, key + '-bottom-clearance-390');
          }
          await page.click('#explore-pill-pixlynote');
          await page.click('#explore-pill-tiktok'); await page.waitForTimeout(400);
          a.ok((await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById('explore-tiktok-panel')).marginBottom))) >= 96, 'tiktok: panel bottom margin >= 96px');
        } finally { for (const f of feeds) await f(); await st.off(); await teardown(page); }
      }
    },
    {
      name: 'Shipping feeds: platform-feeds/x.json and instagram.json hold 12-20 valid public posts from the vetted brand accounts; the app shows every one',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const BRANDS = new Set(['nasa', 'natgeo', 'nba', 'nfl', 'duolingo', 'spotify', 'pixar', 'nintendoamerica']);
        for (const [key, file] of [['x', 'x.json'], ['instagram', 'instagram.json']]) {
          const raw = fs.readFileSync(path.join(ROOT, 'platform-feeds', file), 'utf8');
          const data = JSON.parse(raw);
          a.ok(Array.isArray(data.posts), file + ': posts array');
          a.ok(data.posts.length >= 12 && data.posts.length <= 20, file + ': between 12 and 20 posts (got ' + data.posts.length + ')');
          a.ok(!/goldenberg|rach_|bradleyghansen/i.test(raw), file + ': nothing from blocked or personal accounts');
          a.equal(new Set(data.posts.map((p) => p.url)).size, data.posts.length, file + ': no duplicates');
          a.ok(data.posts.every((p) => typeof p.title === 'string' && p.title.length > 3), file + ': every post has a caption');
          if (key === 'x') a.ok(data.posts.every((p) => { const m = p.url.match(/^https:\/\/x\.com\/([A-Za-z0-9_]+)\/status\/(\d{18,20})$/); return m && BRANDS.has(m[1].toLowerCase()); }), file + ': only vetted brand accounts, x.com status urls');
          else {
            a.ok(data.posts.every((p) => /^https:\/\/www\.instagram\.com\/p\/[A-Za-z0-9_-]{8,15}\/$/.test(p.url)), file + ': instagram.com/p/ urls');
            a.ok(data.posts.every((p) => BRANDS.has(String(p.username || '').toLowerCase())), file + ': every Instagram post has a vetted brand username');
          }
        }
        await setup(page, h);
        const st = await stubEmbeds(page);
        try {
          const nx = JSON.parse(fs.readFileSync(path.join(ROOT, 'platform-feeds', 'x.json'), 'utf8')).posts.length;
          const ni = JSON.parse(fs.readFileSync(path.join(ROOT, 'platform-feeds', 'instagram.json'), 'utf8')).posts.length;
          await openTab(page, 'x'); await settled(page, 'x');
          a.equal(await cardCount(page, 'x'), nx, 'the app shows every X post in the shipping file');
          await page.click('#explore-pill-pixlynote');
          await openTab(page, 'instagram'); await settled(page, 'instagram');
          a.equal(await cardCount(page, 'instagram'), ni, 'the app shows every Instagram post in the shipping file');
          const igHandles = await page.evaluate(() => Array.from(document.querySelectorAll('#explore-instagram-list .pixly-embed-card')).map((c) => (c.querySelector('a') || {}).textContent || ''));
          a.ok(igHandles.every((h) => /^@(natgeo|nasa|duolingo|nba)$/.test(h)), 'Instagram cards show @natgeo / @nasa / @duolingo / @nba, not a bare Instagram label (got ' + igHandles.slice(0,4).join(',') + ')');
          a.ok(!(await listText(page, 'instagram')).split('\n').includes('Instagram'), 'no card falls back to a bare Instagram header');
        } finally { await st.off(); await teardown(page); }
      }
    },
    {
      name: 'TikTok flow unchanged: its tab still uses TikTok players and loads neither X nor Instagram scripts',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await setup(page, h);
        const st = await stubEmbeds(page);
        const handler = (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>TikTok player (test stub)</body></html>' });
        await page.route(/https:\/\/www\.tiktok\.com\/player\//, handler);
        try {
          await page.click('#explore-pill-tiktok');
          await page.waitForFunction(() => window._tiktokFeed && window._tiktokFeed.status === 'ready', null, { timeout: 8000 });
          await page.waitForTimeout(300);
          a.ok((await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list iframe').length)) >= 12, 'TikTok players render');
          a.equal(st.hits.xScript + st.hits.igScript + st.hits.oembed, 0, 'no X/Instagram requests on the TikTok tab');
          a.ok(!(await vis(page, '#explore-x-panel')) && !(await vis(page, '#explore-instagram-panel')), 'X and Instagram panels hidden');
        } finally { await page.unroute(/https:\/\/www\.tiktok\.com\/player\//, handler).catch(() => {}); await st.off(); await teardown(page); }
      }
    },
    {
      name: 'Screenshots: every tab at phone 390 and laptop 1280 (stub embeds)',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const st = await stubEmbeds(page);
        const feeds = [await routeFeed(page, X_FEED_RE, X_FIXTURE), await routeFeed(page, IG_FEED_RE, IG_FIXTURE)];
        try {
          for (const [w, hgt] of [[390, 844], [1280, 800]]) {
            await setup(page, h, w, hgt);
            for (const key of ['x', 'instagram']) {
              await page.click('#explore-pill-pixlynote');
              await openTab(page, key); await settled(page, key);
              await page.evaluate((k) => document.getElementById('explore-source-row').scrollIntoView(), key);
              await shot(page, key + '-tab-stub-' + w);
              if (w === 1280) {
                const g = await page.evaluate((k) => { const c = Array.from(document.querySelectorAll('#explore-' + k + '-list .pixly-embed-card')); return { rows: new Set(c.map((x) => Math.round(x.getBoundingClientRect().top))).size, n: c.length, doc: document.documentElement.scrollWidth, win: window.innerWidth }; }, key);
                a.ok(g.n >= 3, key + ': cards shown on a laptop');
                a.ok(g.doc <= g.win + 1, key + ': no sideways page scroll at 1280');
              }
            }
            await page.click('#explore-pill-pixlynote');
            await page.waitForTimeout(500);
            await shot(page, 'pill-row-' + w);
          }
          a.ok(true, 'screenshots taken');
        } finally { for (const f of feeds) await f(); await st.off(); await teardown(page); }
      }
    },
    {
      name: 'Screenshots with the real X and Instagram embeds (shipping lists, not asserted on)',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        for (const [w, hgt] of [[390, 844], [1280, 800]]) {
          await setup(page, h, w, hgt);
          try {
            for (const key of ['x', 'instagram']) {
              await page.click('#explore-pill-pixlynote');
              await openTab(page, key);
              await page.waitForTimeout(9000);
              await page.evaluate((k) => document.getElementById('explore-source-row').scrollIntoView(), key);
              await page.waitForTimeout(1500);
              await shot(page, key + '-tab-REAL-' + w);
              a.ok((await cardCount(page, key)) >= 12, key + ': cards on the page at ' + w);
            }
          } finally { await teardown(page); }
        }
      }
    }
  ]
};
