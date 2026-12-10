'use strict';

/**
 * Explore source pills + TikTok (COS-128). A white-pill row sits under the Explore search box: Pixlynote (default,
 * purple gradient), X, Instagram, TikTok, Rednote and a + circle. Pixlynote, X, Instagram and TikTok work (X and Instagram
 * are tested in suite 129, Rednote in suite 130); + shows a short "coming soon" note. TikTok shows TikTok's official embed players for the video ids in
 * platform-feeds/tiktok.json. The feed file and the players are routed locally: nothing here depends on TikTok being up,
 * except the one screenshot test, which lets the real players load and never asserts on what TikTok renders.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SHOTS = process.env.TIKTOK_SHOTS || path.join(ROOT, 'shots', 'explore-tiktok');
const FEED_RE = /platform-feeds\/tiktok\.json/;
// Temporary test fixture: real public videos from TikTok's own account. Not the shipping list.
const FIXTURE = { videos: [
  { id: '7308939429790502190', username: 'tiktok', title: '#YearOnTikTok 2023' },
  { id: '7601302444773100831', username: 'tiktok', title: 'Countdown to TikTok LIVEFest' },
  { id: '7714415798193835295', username: 'nba', title: 'From being lifted up to doing the lifting' }
] };
const PILLS = ['pixlynote', 'x', 'instagram', 'tiktok', 'rednote', 'more'];

async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png') });
}

async function stubPlayers(page) {
  const handler = (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body style="margin:0;background:#1f1f1f;color:#ddd;font:12px sans-serif;display:flex;align-items:center;justify-content:center;height:100vh">TikTok player (test stub)</body></html>' });
  await page.route(/https:\/\/www\.tiktok\.com\/player\//, handler);
  return () => page.unroute(/https:\/\/www\.tiktok\.com\/player\//, handler).catch(() => {});
}

async function routeFeed(page, mode) {
  const handler = (route) => {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
    if (mode === 'network') return route.abort();
    if (mode === 'http500') return route.fulfill({ status: 500, headers: cors, contentType: 'application/json', body: '{"error":"x"}' });
    if (mode === 'badJson') return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: '<html>oops</html>' });
    if (mode === 'wrongShape') return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: '{"nope":1}' });
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(mode) });
  };
  await page.route(FEED_RE, handler);
  return () => page.unroute(FEED_RE, handler).catch(() => {});
}

async function setup(page, h, width, height) {
  await page.setViewportSize({ width: width || 390, height: height || 844 });
  await h.gotoMainTab(page, 'explore');
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    window._tiktokFeed = { status: 'idle', items: [], gen: 0 };
    setExploreSource('pixlynote');
    const i = document.getElementById('explore-search-input'); if (i) i.value = '';
  });
}

async function teardown(page, h) {
  await page.evaluate(() => { try { setExploreSource('pixlynote'); window._tiktokFeed = { status: 'idle', items: [], gen: 0 }; } catch (e) {} }).catch(() => {});
  await page.setViewportSize({ width: 390, height: 844 }).catch(() => {});
}

const vis = (page, sel) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  if (!el) return false;
  const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
  return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
}, sel);

const pillState = (page) => page.evaluate(() => {
  const o = {};
  ['pixlynote', 'x', 'instagram', 'tiktok', 'rednote', 'more'].forEach((k) => {
    const b = document.getElementById('explore-pill-' + k);
    o[k] = b ? { pressed: b.getAttribute('aria-pressed'), purple: /from-violet-600/.test(b.className), text: ((b.querySelector('span') || b).textContent || '').trim(), hasIcon: !!b.querySelector('svg,img') } : null;
  });
  return o;
});

const tiktokText = (page) => page.evaluate(() => (document.getElementById('explore-tiktok-list') || {}).innerText || '');

async function openTikTok(page) {
  await page.click('#explore-pill-tiktok');
  await page.waitForFunction(() => window._tiktokFeed && !['idle', 'loading'].includes(window._tiktokFeed.status), null, { timeout: 8000 });
  await page.waitForTimeout(200);
}

module.exports = {
  name: 'Explore source pills and TikTok',
  tests: [
    {
      name: 'Pill row under the search box: Pixlynote (selected, purple), X, Instagram, TikTok, Rednote, + ; today\'s Explore content unchanged',
      accounts: ['personal'],
      covers: ['el:#explore-source-row', 'el:#explore-pill-pixlynote', 'el:#explore-pill-x', 'el:#explore-pill-instagram', 'el:#explore-pill-tiktok', 'el:#explore-pill-rednote', 'el:#explore-pill-more', 'el:#explore-coming-soon'],
      async run({ page, h, a }) {
        await setup(page, h);
        try {
          const order = await page.evaluate(() => Array.from(document.querySelectorAll('#explore-source-row > button')).map((b) => b.id.replace('explore-pill-', '')));
          a.equal(order.join(','), PILLS.join(','), 'six controls in order');
          const st = await pillState(page);
          a.equal(st.pixlynote.pressed, 'true', 'Pixlynote is selected by default');
          a.ok(st.pixlynote.purple, 'Pixlynote pill has the purple gradient');
          ['x', 'instagram', 'tiktok', 'rednote'].forEach((k) => { a.equal(st[k].pressed, 'false', k + ' not selected'); a.ok(!st[k].purple, k + ' is a white pill'); });
          a.equal(['Pixlynote', 'X', 'Instagram', 'TikTok', 'Rednote'].join(','), ['pixlynote', 'x', 'instagram', 'tiktok', 'rednote'].map((k) => st[k].text).join(','), 'labels');
          PILLS.filter((k) => k !== 'more').forEach((k) => a.equal(st[k].hasIcon, k === 'pixlynote', k === 'pixlynote' ? 'Pixlynote keeps its icon' : k + ' is a plain-text pill (no third-party logo)'));
          a.ok(await page.evaluate(() => {
            const row = document.getElementById('explore-source-row'); const f = document.getElementById('explore-search-form');
            return row.getBoundingClientRect().top >= f.getBoundingClientRect().bottom - 1;
          }), 'row sits under the search box');
          const cs = await page.evaluate(() => { const r = document.getElementById('explore-source-row'); return { ox: getComputedStyle(r).overflowX, sw: r.scrollWidth, cw: r.clientWidth }; });
          a.ok(cs.ox === 'auto' || cs.ox === 'scroll', 'row scrolls sideways');
          a.ok(await vis(page, '#explore-creators-container') || await vis(page, '#explore-grid'), 'Pixlynote Explore content shows');
          a.ok(await vis(page, '#explore-tab-btn-posts') && await vis(page, '#explore-tab-btn-notes'), 'Posts and Notes tabs still there');
          a.ok(!(await vis(page, '#explore-tiktok-panel')), 'TikTok panel hidden');
          await shot(page, 'pill-row-phone-390');
          await page.setViewportSize({ width: 320, height: 700 });
          await page.waitForTimeout(150);
          const narrow = await page.evaluate(() => { const r = document.getElementById('explore-source-row'); return { sw: r.scrollWidth, cw: r.clientWidth, doc: document.documentElement.scrollWidth, win: window.innerWidth }; });
          a.ok(narrow.sw > narrow.cw, 'at 320px the row scrolls sideways');
          a.ok(narrow.doc <= narrow.win + 1, 'page itself does not scroll sideways at 320px');
          await page.evaluate(() => { document.getElementById('explore-source-row').scrollLeft = 9999; });
          await page.waitForTimeout(100);
          a.ok(await page.evaluate(() => { const b = document.getElementById('explore-pill-more').getBoundingClientRect(); return b.right <= window.innerWidth + 1 && b.left >= 0; }), '+ button reachable by scrolling');
          await shot(page, 'pill-row-scrolled-320');
        } finally { await teardown(page, h); }
      }
    },
    {
      name: '+ only shows a "coming soon" note; Rednote opens its own link-card tab (suite 130); nothing else changes',
      accounts: ['personal'],
      covers: ['el:#explore-pill-rednote', 'el:#explore-pill-more', 'el:#explore-coming-soon'],
      async run({ page, h, a }) {
        await setup(page, h);
        try {
          const k = 'more';
          await page.click('#explore-pill-' + k);
          await page.waitForTimeout(80);
          const note = await page.evaluate(() => { const e = document.getElementById('explore-coming-soon'); return { t: e.textContent, hidden: e.classList.contains('hidden') }; });
          a.ok(!note.hidden && note.t === 'More sources is coming soon.', k + ' shows: More sources is coming soon. (got ' + note.t + ')');
          let st = await pillState(page);
          a.equal(st.pixlynote.pressed, 'true', k + ': Pixlynote stays selected');
          a.equal(st.tiktok.pressed, 'false', k + ': TikTok stays unselected');
          a.ok(!(await vis(page, '#explore-tiktok-panel')), k + ': no TikTok panel');
          a.ok(await vis(page, '#explore-tab-btn-posts'), k + ': Explore content still shown');
          await page.waitForTimeout(3100);
          a.ok(await page.evaluate(() => document.getElementById('explore-coming-soon').classList.contains('hidden')), 'note goes away by itself');
          await page.click('#explore-pill-more');
          await page.click('#explore-pill-rednote');
          await page.waitForTimeout(300);
          a.ok(await page.evaluate(() => document.getElementById('explore-coming-soon').classList.contains('hidden')), 'Rednote no longer shows a coming-soon note');
          a.ok(await vis(page, '#explore-rednote-panel'), 'Rednote opens its own panel');
          await page.click('#explore-pill-pixlynote');
          await page.click('#explore-pill-more');
          await page.click('#explore-pill-rednote');
          await page.click('#explore-pill-tiktok');
          await page.waitForTimeout(150);
          a.ok(await page.evaluate(() => document.getElementById('explore-coming-soon').classList.contains('hidden')), 'note clears when TikTok is chosen');
        } finally { await teardown(page, h); }
      }
    },
    {
      name: 'TikTok pill: players for the feed videos replace Creators/Posts; Pixlynote pill brings everything back',
      accounts: ['personal'],
      covers: ['el:#explore-pill-tiktok', 'el:#explore-pill-pixlynote', 'el:#explore-tiktok-panel', 'el:#explore-tiktok-list', 'handler:setExploreSource', 'handler:loadTikTokFeed', 'handler:renderTikTokFeed'],
      async run({ page, h, a }) {
        await setup(page, h);
        const unstub = await stubPlayers(page);
        const unroute = await routeFeed(page, FIXTURE);
        try {
          await openTikTok(page);
          const st = await pillState(page);
          a.equal(st.tiktok.pressed, 'true', 'TikTok selected'); a.ok(st.tiktok.purple, 'TikTok pill turns purple');
          a.equal(st.pixlynote.pressed, 'false', 'Pixlynote unselected'); a.ok(!st.pixlynote.purple, 'Pixlynote pill turns white');
          a.ok(await vis(page, '#explore-tiktok-panel'), 'TikTok panel shows');
          a.ok(!(await vis(page, '#explore-creators-container')) && !(await vis(page, '#explore-grid')) && !(await vis(page, '#explore-tab-btn-posts')), 'Creators and Posts/Notes are hidden');
          const frames = await page.evaluate(() => Array.from(document.querySelectorAll('#explore-tiktok-list iframe')).map((f) => ({ src: f.getAttribute('src'), lazy: f.getAttribute('loading'), title: f.title })));
          a.equal(frames.length, 3, 'one player per video');
          a.ok(frames.every((f) => /^https:\/\/www\.tiktok\.com\/player\/v1\/\d{6,25}\?/.test(f.src)), 'players use www.tiktok.com/player/v1/{id}');
          a.ok(frames.every((f) => f.lazy === 'lazy'), 'players are lazy-loaded');
          a.ok(frames[0].src.includes('7308939429790502190'), 'first video id in order');
          const txt = await tiktokText(page);
          a.ok(txt.includes('@tiktok') && txt.includes('@nba') && txt.includes('Open on TikTok'), 'creator names and Open on TikTok links show');
          const links = await page.evaluate(() => Array.from(document.querySelectorAll('#explore-tiktok-list a')).map((x) => ({ h: x.href, rel: x.rel, t: x.target })));
          a.ok(links.every((l) => /^https:\/\/www\.tiktok\.com\//.test(l.h) && l.t === '_blank' && /noopener/.test(l.rel)), 'links go to tiktok.com in a new tab with noopener');
          await shot(page, 'tiktok-tab-stub-390');
          await page.click('#explore-pill-pixlynote');
          await page.waitForTimeout(150);
          a.ok(await vis(page, '#explore-tab-btn-posts') && !(await vis(page, '#explore-tiktok-panel')), 'Pixlynote pill restores Explore');
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list iframe').length), 0, 'players are removed so nothing keeps playing');
          a.equal((await pillState(page)).pixlynote.pressed, 'true', 'Pixlynote selected again');
          await page.click('#explore-pill-tiktok');
          await page.waitForTimeout(250);
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list iframe').length), 3, 'TikTok shows the videos again');
        } finally { await unroute(); await unstub(); await teardown(page, h); }
      }
    },
    {
      name: 'Leaving Explore stops the players; coming back to the TikTok pill shows them again',
      accounts: ['personal'],
      covers: ['el:#explore-tiktok-panel'],
      async run({ page, h, a }) {
        await setup(page, h);
        const unstub = await stubPlayers(page);
        const unroute = await routeFeed(page, FIXTURE);
        try {
          await openTikTok(page);
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list iframe').length), 3, 'players up');
          await h.gotoMainTab(page, 'feed');
          await page.waitForTimeout(500);
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list iframe').length), 0, 'players removed after leaving Explore');
          await h.gotoMainTab(page, 'explore');
          await page.waitForTimeout(600);
          a.equal((await pillState(page)).tiktok.pressed, 'true', 'TikTok still the chosen pill');
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list iframe').length), 3, 'players back after returning to Explore');
        } finally { await unroute(); await unstub(); await teardown(page, h); }
      }
    },
    {
      name: 'TikTok empty feed shows "No TikTok videos yet"',
      accounts: ['personal'],
      covers: ['el:#explore-pill-tiktok'],
      async run({ page, h, a }) {
        await setup(page, h);
        const unroute = await routeFeed(page, { videos: [] });
        try {
          await openTikTok(page);
          a.ok((await tiktokText(page)).includes('No TikTok videos yet'), 'empty message');
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list iframe').length), 0, 'no players');
          a.ok(!(await tiktokText(page)).includes("Couldn't load"), 'not shown as an error');
          await shot(page, 'tiktok-empty-390');
        } finally { await unroute(); await teardown(page, h); }
      }
    },
    {
      name: 'TikTok feed failures (offline, HTTP 500, not JSON, wrong shape) show an error with Try again; retry recovers',
      accounts: ['personal'],
      covers: ['el:#explore-pill-tiktok', 'el:#btn-explore-tiktok-retry', 'handler:loadTikTokFeed'],
      async run({ page, h, a }) {
        await setup(page, h);
        const unstub = await stubPlayers(page);
        try {
          for (const mode of ['network', 'http500', 'badJson', 'wrongShape']) {
            await page.evaluate(() => { window._tiktokFeed = { status: 'idle', items: [], gen: 0 }; setExploreSource('pixlynote'); });
            const unroute = await routeFeed(page, mode);
            try {
              await openTikTok(page);
              const t = await tiktokText(page);
              a.ok(t.includes("Couldn't load TikTok videos") && t.includes('Try again'), mode + ': error message with Try again');
              a.ok(!t.includes('No TikTok videos yet'), mode + ': not shown as empty');
              a.equal(await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list iframe').length), 0, mode + ': no players');
              if (mode === 'network') await shot(page, 'tiktok-error-390');
            } finally { await unroute(); }
          }
          // retry while still failing keeps the error, then succeeds once the feed is back
          await page.evaluate(() => { window._tiktokFeed = { status: 'idle', items: [], gen: 0 }; setExploreSource('pixlynote'); });
          let un = await routeFeed(page, 'http500');
          await openTikTok(page);
          await page.click('#btn-explore-tiktok-retry');
          await page.waitForFunction(() => window._tiktokFeed.status !== 'loading', null, { timeout: 8000 });
          a.ok((await tiktokText(page)).includes("Couldn't load"), 'retry while down: still an error, no fake success');
          await un();
          un = await routeFeed(page, FIXTURE);
          await page.click('#btn-explore-tiktok-retry');
          await page.waitForFunction(() => window._tiktokFeed.status === 'ready', null, { timeout: 8000 });
          await page.waitForTimeout(150);
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list iframe').length), 3, 'retry after recovery shows the videos');
          await un();
        } finally { await unstub(); await teardown(page, h); }
      }
    },
    {
      name: 'A video TikTok says is gone (player error 1001) is replaced by a note; the others stay',
      accounts: ['personal'],
      covers: ['el:#explore-tiktok-list'],
      async run({ page, h, a }) {
        await setup(page, h);
        const unstub = await stubPlayers(page);
        const unroute = await routeFeed(page, FIXTURE);
        try {
          await openTikTok(page);
          await page.waitForTimeout(300);
          const send = (idx, origin, payload) => page.evaluate(({ idx, origin, payload }) => {
            const fr = document.querySelectorAll('#explore-tiktok-list iframe.explore-tiktok-frame')[idx];
            window.dispatchEvent(new MessageEvent('message', { data: payload, origin, source: fr.contentWindow }));
          }, { idx, origin, payload });
          // wrong origin and wrong error code are ignored
          await send(1, 'https://evil.example', { type: 'onPlayerError', value: { errorCode: 1001, errorType: 'INVALID_VIDEO' } });
          await send(1, 'https://www.tiktok.com', { type: 'onPlayerError', value: { errorCode: 3001, errorType: 'PLAYBACK_ERROR' } });
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list iframe').length), 3, 'ignored: foreign origin, other error codes');
          await send(1, 'https://www.tiktok.com', { 'x-tiktok-player': true, type: 'onPlayerError', value: { errorCode: 1001, errorType: 'INVALID_VIDEO' } });
          await page.waitForTimeout(100);
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list iframe').length), 2, 'only the removed video\'s player is gone');
          a.ok((await tiktokText(page)).includes("This TikTok video isn't available anymore."), 'note shown in its place');
          a.ok(await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list .explore-tiktok-card').length) === 3, 'its card (name, link) is still there');
          await shot(page, 'tiktok-removed-video-390');
        } finally { await unroute(); await unstub(); await teardown(page, h); }
      }
    },
    {
      name: 'Feed file hygiene: bad ids, duplicates and odd usernames are dropped; names are escaped',
      accounts: ['personal'],
      covers: ['handler:parseTikTokFeed'],
      async run({ page, h, a }) {
        await setup(page, h);
        const unstub = await stubPlayers(page);
        const unroute = await routeFeed(page, { videos: [
          { id: '7308939429790502190', username: '@tiktok', title: '<img src=x onerror=window.__xss=1>' },
          { id: '7308939429790502190', username: 'tiktok' },
          { id: 'abc', username: 'x' }, { id: '12', username: 'x' }, { id: '', username: 'x' }, null,
          { id: '7714415798193835295', username: '"><script>window.__xss=1</script>' },
          { id: '7601302444773100831' }
        ] });
        try {
          await openTikTok(page);
          const cards = await page.evaluate(() => Array.from(document.querySelectorAll('.explore-tiktok-card')).map((c) => ({ id: c.dataset.tiktokId, t: c.innerText })));
          a.equal(cards.map((c) => c.id).join(','), '7308939429790502190,7714415798193835295,7601302444773100831', 'kept: valid unique ids only');
          a.ok(!(await page.evaluate(() => window.__xss)), 'no script ran');
          a.ok(cards[0].t.includes('<img src=x'), 'title shown as plain text');
          a.ok(!cards[1].t.includes('@"'), 'bad username dropped');
          a.ok(!cards[2].t.includes('Open on TikTok'), 'no username: no link, just the player');
        } finally { await unroute(); await unstub(); await teardown(page, h); }
      }
    },
    {
      name: 'Shipping platform-feeds/tiktok.json: 12-20 valid public videos from allowed accounts',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const raw = fs.readFileSync(path.join(ROOT, 'platform-feeds', 'tiktok.json'), 'utf8');
        const data = JSON.parse(raw);
        a.ok(Array.isArray(data.videos), 'videos array');
        const ids = data.videos.map((v) => v.id);
        a.ok(ids.length >= 12 && ids.length <= 20, 'between 12 and 20 videos (got ' + ids.length + ')');
        a.ok(ids.every((i) => /^\d{18,20}$/.test(i)), 'every id is a TikTok video id');
        a.equal(new Set(ids).size, ids.length, 'no duplicates');
        const allowed = new Set(['tiktok', 'nba', 'natgeo', 'duolingo', 'nasa']);
        a.ok(data.videos.every((v) => allowed.has(v.username)), 'only the vetted brand accounts');
        a.ok(!/goldenberg|rach_/i.test(raw), 'nothing from the blocked account');
        // the app reads the real file the way it does in production
        await setup(page, h);
        const unstub = await stubPlayers(page);
        try {
          await openTikTok(page);
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list iframe').length), ids.length, 'the app shows every video in the shipping file');
        } finally { await unstub(); await teardown(page, h); }
      }
    },
    {
      name: 'Laptop width: pills and TikTok grid fit, several columns, no sideways page scroll',
      accounts: ['personal'],
      covers: ['el:#explore-source-row'],
      async run({ page, h, a }) {
        await setup(page, h, 1280, 800);
        const unstub = await stubPlayers(page);
        const unroute = await routeFeed(page, FIXTURE);
        try {
          await shot(page, 'pill-row-desktop-1280');
          a.ok(await vis(page, '#explore-source-row'), 'pill row visible on laptop');
          await openTikTok(page);
          const g = await page.evaluate(() => {
            const cards = Array.from(document.querySelectorAll('.explore-tiktok-card'));
            const tops = new Set(cards.map((c) => Math.round(c.getBoundingClientRect().top)));
            return { n: cards.length, rows: tops.size, doc: document.documentElement.scrollWidth, win: window.innerWidth, w: cards[0].getBoundingClientRect().width };
          });
          a.ok(g.rows < g.n, 'cards sit side by side (' + g.n + ' cards in ' + g.rows + ' rows)');
          a.ok(g.doc <= g.win + 1, 'no sideways page scroll');
          await shot(page, 'tiktok-tab-desktop-1280');
        } finally { await unroute(); await unstub(); await teardown(page, h); }
      }
    },
    {
      name: 'Screenshot with TikTok\'s real players (fixture videos, not the shipping list)',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await setup(page, h);
        const unroute = await routeFeed(page, FIXTURE);
        try {
          await openTikTok(page);
          await page.waitForTimeout(6000);
          await page.evaluate(() => document.getElementById('explore-tiktok-panel').scrollIntoView());
          await page.waitForTimeout(3000);
          await shot(page, 'tiktok-tab-real-players-390');
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-tiktok-list iframe').length), 3, 'three players on the page');
        } finally { await unroute(); await teardown(page, h); }
      }
    }
  ]
};
