'use strict';

/**
 * Explore > Rednote (preview/rednote-tab). The Rednote pill opens a panel of link-only cards listed in
 * platform-feeds/rednote.json. Rednote has no official embed, so each card shows only text we write ourselves (the
 * account name and a short label) and an "Open on Rednote" button to the account's public profile page
 * (https://www.rednote.com/user/profile/<24 hex id>). Nothing is loaded from Rednote: no images, captions, iframes or
 * API calls. The feed file is routed locally, and every request to rednote.com / xiaohongshu.com is counted, so the
 * suite never depends on Rednote being up.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SHOTS = process.env.REDNOTE_SHOTS || path.join(ROOT, 'shots', 'explore-rednote');
const FEED_RE = /platform-feeds\/rednote\.json/;
const REDNOTE_HOST_RE = /^https?:\/\/([^/]*\.)?(rednote\.com|xiaohongshu\.com)\//i;
const PROFILE_RE = /^https:\/\/www\.rednote\.com\/user\/profile\/[0-9a-f]{24}$/;

const FIXTURE = { accounts: [
  { name: 'Fixture Brand One', label: 'Official account', url: 'https://www.rednote.com/user/profile/aaaaaaaaaaaaaaaaaaaaaaa1' },
  { name: 'Fixture Brand Two', label: 'Official account', url: 'https://www.xiaohongshu.com/user/profile/aaaaaaaaaaaaaaaaaaaaaaa2' },
  { name: 'Fixture Brand Three', label: 'Official account', url: 'https://www.rednote.com/user/profile/aaaaaaaaaaaaaaaaaaaaaaa3' }
] };

async function shot(page, name) {
  await page.waitForTimeout(400);
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png') });
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };

async function routeFeed(page, mode) {
  const handler = async (route) => {
    if (mode === 'network') return route.abort();
    if (mode === 'http500') return route.fulfill({ status: 500, headers: CORS, contentType: 'application/json', body: '{"error":"x"}' });
    if (mode === 'badJson') return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '<html>oops</html>' });
    if (mode === 'wrongShape') return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '{"posts":[]}' });
    if (mode && mode.delay) { await new Promise((r) => setTimeout(r, mode.delay)); return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify(mode.body) }); }
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify(mode) });
  };
  await page.route(FEED_RE, handler);
  return () => page.unroute(FEED_RE, handler).catch(() => {});
}

/** Counts requests the page makes to Rednote / Xiaohongshu hosts (should stay 0) and blocks them. */
async function watchRednote(page) {
  const hits = [];
  const handler = (route) => { hits.push(route.request().url()); return route.abort(); };
  await page.route(REDNOTE_HOST_RE, handler);
  return { hits, off: () => page.unroute(REDNOTE_HOST_RE, handler).catch(() => {}) };
}

async function setup(page, h, width, height) {
  await page.setViewportSize({ width: width || 390, height: height || 844 });
  // Earlier suites on the same page (e.g. 13 New Chat) can leave window._exploreUserDir without a notes array,
  // which makes the app's renderExplore throw when Explore opens. Give it an empty notes list for this suite only.
  await page.evaluate(() => {
    const d = window._exploreUserDir;
    if (d && !Array.isArray(d.notes)) window._exploreUserDir = Object.assign({}, d, { notes: [] });
  }).catch(() => {});
  await h.gotoMainTab(page, 'explore');
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    window._rednoteFeed = { status: 'idle', items: [], gen: 0 };
    setExploreSource('pixlynote');
    const i = document.getElementById('explore-search-input'); if (i) i.value = '';
  });
}

async function teardown(page) {
  await page.evaluate(() => { try { setExploreSource('pixlynote'); window._rednoteFeed = { status: 'idle', items: [], gen: 0 }; } catch (e) {} }).catch(() => {});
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

const listText = (page) => page.evaluate(() => (document.getElementById('explore-rednote-list') || {}).innerText || '');
const cardCount = (page) => page.evaluate(() => document.querySelectorAll('#explore-rednote-list .explore-rednote-card').length);

async function openRednote(page) {
  await page.click('#explore-pill-rednote');
  await page.waitForFunction(() => window._rednoteFeed && !['idle', 'loading'].includes(window._rednoteFeed.status), null, { timeout: 8000 });
  await page.waitForTimeout(300);
}

async function resetRednote(page) {
  await page.click('#explore-pill-pixlynote');
  await page.evaluate(() => { window._rednoteFeed = { status: 'idle', items: [], gen: 0 }; });
}

const cardLinks = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#explore-rednote-list .explore-rednote-card a')).map((x) => ({ h: x.getAttribute('href'), t: x.getAttribute('target'), rel: x.getAttribute('rel') || '', cls: x.className, label: x.getAttribute('aria-label') || '', text: x.textContent.trim() })));

module.exports = {
  name: 'Explore Rednote link-only tab',
  tests: [
    {
      name: 'Rednote pill: link-only cards from platform-feeds/rednote.json replace Creators/Posts; name, label, Open on Rednote; Pixlynote pill restores Explore',
      accounts: ['personal'],
      covers: ['el:#explore-pill-rednote', 'el:#explore-rednote-panel', 'el:#explore-rednote-list', 'handler:loadRednoteFeed', 'handler:renderRednoteFeed'],
      async run({ page, h, a }) {
        await setup(page, h);
        const un = await routeFeed(page, FIXTURE);
        const rn = await watchRednote(page);
        try {
          await openRednote(page);
          a.equal((await pill(page, 'rednote')).pressed, 'true', 'Rednote selected');
          a.ok((await pill(page, 'rednote')).purple, 'Rednote pill turns purple');
          a.equal((await pill(page, 'pixlynote')).pressed, 'false', 'Pixlynote unselected');
          a.ok(await vis(page, '#explore-rednote-panel'), 'Rednote panel shows');
          a.ok(!(await vis(page, '#explore-x-panel')) && !(await vis(page, '#explore-instagram-panel')) && !(await vis(page, '#explore-tiktok-panel')), 'X, Instagram and TikTok panels hidden');
          a.ok(!(await vis(page, '#explore-creators-container')) && !(await vis(page, '#explore-grid')) && !(await vis(page, '#explore-tab-btn-posts')), 'Creators and Posts/Notes are hidden');
          a.ok(await page.evaluate(() => document.getElementById('explore-coming-soon').classList.contains('hidden')), 'no coming-soon note for Rednote');
          a.equal(await cardCount(page), 3, 'one card per account');
          const txt = await listText(page);
          a.ok(txt.includes('Fixture Brand One') && txt.includes('Fixture Brand Two') && txt.includes('Fixture Brand Three'), 'account names show');
          a.ok(txt.includes('Official account'), 'short label shows');
          a.equal((txt.match(/Open on Rednote/g) || []).length, 3, 'Open on Rednote on every card');
          a.ok(txt.includes('Links open Rednote.'), 'footer says "Links open Rednote."');
          const links = await cardLinks(page);
          a.equal(links.length, 6, 'name link + button on each card');
          a.ok(links.every((l) => PROFILE_RE.test(l.h) && l.t === '_blank' && /\bnoopener\b/.test(l.rel) && /\bnoreferrer\b/.test(l.rel)), 'every link is a rednote.com profile page, opens in a new tab with rel=noopener noreferrer');
          a.ok(links.some((l) => l.h === 'https://www.rednote.com/user/profile/aaaaaaaaaaaaaaaaaaaaaaa2'), 'xiaohongshu.com profile urls are normalised to rednote.com');
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-rednote-list img, #explore-rednote-list iframe, #explore-rednote-list video, #explore-rednote-list script').length), 0, 'no images, iframes, videos or scripts in the Rednote cards');
          a.equal(rn.hits.length, 0, 'the page made no request to rednote.com / xiaohongshu.com (got ' + rn.hits.length + ')');
          await page.click('#explore-pill-pixlynote');
          await page.waitForTimeout(200);
          a.ok(await vis(page, '#explore-tab-btn-posts') && !(await vis(page, '#explore-rednote-panel')), 'Pixlynote pill restores Explore');
          a.equal(await cardCount(page), 0, 'Rednote cards are dropped when leaving the tab');
          a.equal((await pill(page, 'pixlynote')).pressed, 'true', 'Pixlynote selected again');
        } finally { await un(); await rn.off(); await teardown(page); }
      }
    },
    {
      name: 'Pill switching: Rednote <-> X, Instagram, TikTok and Pixlynote each show only their own panel; + still says coming soon',
      accounts: ['personal'],
      covers: ['handler:setExploreSource'],
      async run({ page, h, a }) {
        await setup(page, h);
        const un = await routeFeed(page, FIXTURE);
        try {
          const shown = () => page.evaluate(() => {
            const v = (id) => { const el = document.getElementById(id); if (!el) return false; const cs = getComputedStyle(el); return cs.display !== 'none' && !el.classList.contains('hidden'); };
            return { rednote: v('explore-rednote-panel'), x: v('explore-x-panel'), instagram: v('explore-instagram-panel'), tiktok: v('explore-tiktok-panel'), pix: v('explore-pixlynote-content'), src: state.exploreSource };
          });
          const pressed = () => page.evaluate(() => ['pixlynote', 'x', 'instagram', 'tiktok', 'rednote'].filter((k) => document.getElementById('explore-pill-' + k).getAttribute('aria-pressed') === 'true'));
          for (const k of ['x', 'instagram', 'tiktok']) {
            await openRednote(page);
            let s = await shown();
            a.ok(s.rednote && !s.x && !s.instagram && !s.tiktok && !s.pix, 'Rednote only, before ' + k);
            await page.click('#explore-pill-' + k);
            await page.waitForTimeout(500);
            s = await shown();
            a.ok(s[k] && !s.rednote && !s.pix, k + ' only, after leaving Rednote');
            a.equal((await pressed()).join(','), k, 'only ' + k + ' pill pressed');
            a.equal(await cardCount(page), 0, 'Rednote cards dropped on ' + k);
            await openRednote(page);
            s = await shown();
            a.ok(s.rednote && !s[k], 'back to Rednote from ' + k);
            a.equal((await pressed()).join(','), 'rednote', 'only Rednote pill pressed');
            a.equal(await cardCount(page), 3, 'Rednote cards back');
          }
          await page.click('#explore-pill-more');
          await page.waitForTimeout(100);
          const note = await page.evaluate(() => { const e = document.getElementById('explore-coming-soon'); return { t: e.textContent, hidden: e.classList.contains('hidden') }; });
          a.ok(!note.hidden && note.t === 'More sources is coming soon.', '+ still shows "More sources is coming soon."');
          a.ok((await shown()).rednote, '+ does not leave the Rednote tab');
          await page.click('#explore-pill-pixlynote');
          const s = await shown();
          a.ok(s.pix && !s.rednote, 'Pixlynote pill restores Explore');
        } finally { await un(); await teardown(page); }
      }
    },
    {
      name: 'Rednote: loading, empty, error (network, HTTP 500, bad JSON, wrong shape) with Try again',
      accounts: ['personal'],
      covers: ['el:#btn-explore-rednote-retry'],
      async run({ page, h, a }) {
        await setup(page, h);
        let un = null;
        try {
          un = await routeFeed(page, { delay: 1200, body: FIXTURE });
          await page.click('#explore-pill-rednote');
          await page.waitForTimeout(250);
          a.ok((await listText(page)).includes('Loading Rednote links'), 'loading note while the file loads');
          await page.waitForFunction(() => window._rednoteFeed.status === 'ready', null, { timeout: 6000 });
          await un();
          un = await routeFeed(page, { accounts: [] });
          await resetRednote(page);
          await openRednote(page);
          a.ok((await listText(page)).includes('No Rednote links yet'), 'empty file shows its empty note');
          await un();
          for (const mode of ['network', 'http500', 'badJson', 'wrongShape']) {
            un = await routeFeed(page, mode);
            await resetRednote(page);
            await openRednote(page);
            a.ok((await listText(page)).includes("Couldn't load Rednote links"), 'error shown for ' + mode);
            a.ok(await vis(page, '#btn-explore-rednote-retry'), 'Try again visible for ' + mode);
            await un();
          }
          un = await routeFeed(page, FIXTURE);
          await page.click('#btn-explore-rednote-retry');
          await page.waitForFunction(() => window._rednoteFeed.status === 'ready', null, { timeout: 6000 });
          await page.waitForTimeout(200);
          a.equal(await cardCount(page), 3, 'Try again recovers');
        } finally { if (un) await un(); await teardown(page); }
      }
    },
    {
      name: 'Feed hygiene in the app: bad entries (note links, token query strings, other sites, duplicates, junk) are dropped; hostile names are shown as text',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await setup(page, h);
        const un = await routeFeed(page, { accounts: [
          { name: '<img src=x onerror=window.__rnXss=1>', label: '<b>Official</b>', url: 'https://www.rednote.com/user/profile/aaaaaaaaaaaaaaaaaaaaaaa1' },
          { name: 'dup', url: 'https://www.rednote.com/user/profile/aaaaaaaaaaaaaaaaaaaaaaa1' },
          { name: 'dup other host', url: 'https://www.xiaohongshu.com/user/profile/aaaaaaaaaaaaaaaaaaaaaaa1' },
          { name: 'note link', url: 'https://www.rednote.com/explore/65f00000000000000100abcd' },
          { name: 'token', url: 'https://www.rednote.com/user/profile/aaaaaaaaaaaaaaaaaaaaaaa2?xsec_token=abc&xsec_source=pc_search' },
          { name: 'http', url: 'http://www.rednote.com/user/profile/aaaaaaaaaaaaaaaaaaaaaaa3' },
          { name: 'lookalike', url: 'https://www.rednote.com.evil.example/user/profile/aaaaaaaaaaaaaaaaaaaaaaa4' },
          { name: 'other site', url: 'https://www.instagram.com/natgeo/' },
          { name: 'javascript', url: 'javascript:window.__rnXss=2' },
          { name: '', url: 'https://www.rednote.com/user/profile/aaaaaaaaaaaaaaaaaaaaaaa5' },
          null, 'https://www.rednote.com/user/profile/aaaaaaaaaaaaaaaaaaaaaaa6', 42
        ] });
        try {
          await openRednote(page);
          a.equal(await cardCount(page), 1, 'only the one valid, unique profile entry is kept');
          a.ok(!(await page.evaluate(() => window.__rnXss)), 'hostile name ran no script');
          const txt = await listText(page);
          a.ok(txt.includes('<img src=x') && txt.includes('<b>Official</b>'), 'hostile name and label shown as plain text');
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-rednote-list img, #explore-rednote-list b').length), 0, 'no injected elements');
        } finally { await un(); await teardown(page); }
      }
    },
    {
      name: 'Shipping feed: platform-feeds/rednote.json holds 8-15 valid, unique Rednote profile links to vetted official brand accounts; the app shows every one',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const raw = fs.readFileSync(path.join(ROOT, 'platform-feeds', 'rednote.json'), 'utf8');
        const data = JSON.parse(raw);
        a.ok(Array.isArray(data.accounts), 'accounts array');
        a.ok(data.accounts.length >= 8 && data.accounts.length <= 15, 'between 8 and 15 accounts (got ' + data.accounts.length + ')');
        a.ok(!/goldenberg|rach_|bradleyghansen/i.test(raw), 'nothing from blocked or personal accounts');
        a.equal(new Set(data.accounts.map((x) => x.url)).size, data.accounts.length, 'no duplicate urls');
        a.equal(new Set(data.accounts.map((x) => String(x.name).toLowerCase())).size, data.accounts.length, 'no duplicate names');
        a.ok(data.accounts.every((x) => PROFILE_RE.test(x.url)), 'every url is https://www.rednote.com/user/profile/<24 hex>, no query string');
        a.ok(data.accounts.every((x) => typeof x.name === 'string' && x.name.trim().length > 1 && typeof x.label === 'string' && x.label.trim().length > 1), 'every entry has a name and a short label');
        a.ok(data.accounts.every((x) => Object.keys(x).every((k) => ['name', 'label', 'url'].includes(k))), 'no extra fields (no copied images, captions or thumbnails)');
        await setup(page, h);
        const rn = await watchRednote(page);
        try {
          await openRednote(page);
          a.equal(await cardCount(page), data.accounts.length, 'the app shows every account in the shipping file');
          const links = await cardLinks(page);
          a.equal(links.length, data.accounts.length * 2, 'two links per card');
          a.ok(links.every((l) => PROFILE_RE.test(l.h) && l.t === '_blank' && /\bnoopener\b/.test(l.rel)), 'shipping links: profile pages, new tab, noopener');
          a.ok((await listText(page)).includes('Links open Rednote.'), 'footer');
          a.equal(rn.hits.length, 0, 'no request to Rednote while showing the tab');
        } finally { await rn.off(); await teardown(page); }
      }
    },
    {
      name: 'Layout and a11y at phone 390 and laptop 1280: cards fit, no sideways scroll, button look matches the fallback cards, keyboard reaches the links, labels for screen readers',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        for (const [w, hgt] of [[390, 844], [1280, 800]]) {
          await setup(page, h, w, hgt);
          const rn = await watchRednote(page);
          try {
            await page.evaluate(() => document.getElementById('explore-source-row').scrollIntoView());
            await openRednote(page);
            const g = await page.evaluate(() => {
              const cards = Array.from(document.querySelectorAll('#explore-rednote-list .explore-rednote-card'));
              const panel = document.getElementById('explore-rednote-panel').getBoundingClientRect();
              const pill = document.getElementById('explore-pill-rednote');
              const btn = cards[0].querySelector('.explore-rednote-open');
              const bcs = getComputedStyle(btn);
              const name = cards[0].querySelector('.explore-rednote-name');
              return {
                n: cards.length, rows: new Set(cards.map((c) => Math.round(c.getBoundingClientRect().top))).size,
                doc: document.documentElement.scrollWidth, win: window.innerWidth,
                inside: cards.every((c) => { const r = c.getBoundingClientRect(); return r.left >= panel.left - 1 && r.right <= panel.right + 1; }),
                noClip: cards.every((c) => { const b = c.querySelector('.explore-rednote-open').getBoundingClientRect(); const n = c.querySelector('.explore-rednote-name'); return b.right <= c.getBoundingClientRect().right && n.scrollWidth <= n.clientWidth + 1; }),
                pillPressed: pill.getAttribute('aria-pressed'),
                btnClass: btn.className, btnBg: bcs.backgroundColor, btnRadius: bcs.borderRadius, btnH: Math.round(btn.getBoundingClientRect().height),
                btnLabel: btn.getAttribute('aria-label'), nameText: name.textContent.trim(),
                cardBorder: getComputedStyle(cards[0]).borderTopWidth + ' ' + getComputedStyle(cards[0]).borderRadius,
                footer: (document.querySelector('.explore-rednote-footer') || {}).textContent || '',
                mb: parseFloat(getComputedStyle(document.getElementById('explore-rednote-panel')).marginBottom)
              };
            });
            a.ok(g.n >= 8, w + ': cards shown (' + g.n + ')');
            a.ok(g.doc <= g.win + 1, w + ': no sideways page scroll');
            a.ok(g.inside, w + ': every card sits inside the panel');
            a.ok(g.noClip, w + ': names and buttons are not cut off');
            a.equal(g.pillPressed, 'true', w + ': Rednote pill aria-pressed=true');
            a.ok(/bg-neutral-100/.test(g.btnClass) && /rounded-lg/.test(g.btnClass) && /font-semibold/.test(g.btnClass), w + ': button uses the same classes as the Open on X / Instagram fallback button');
            a.equal(g.btnLabel, 'Open ' + g.nameText + ' on Rednote', w + ': button has a screen-reader label naming the account');
            a.ok(g.mb >= 96, w + ': panel bottom margin ' + g.mb + 'px (>= 96, clears the bottom nav)');
            a.equal(g.footer, 'Links open Rednote.', w + ': footer');
            if (w === 390) a.equal(g.rows, g.n, '390: one card per row');
            await page.evaluate(() => document.getElementById('explore-source-row').scrollIntoView());
            await shot(page, 'rednote-tab-' + w);
            // keyboard: Tab from the Rednote pill reaches the first card's links
            await page.focus('#explore-pill-rednote');
            let reached = false;
            for (let i = 0; i < 12 && !reached; i++) {
              await page.keyboard.press('Tab');
              reached = await page.evaluate(() => !!(document.activeElement && document.activeElement.closest && document.activeElement.closest('#explore-rednote-list .explore-rednote-card')));
            }
            a.ok(reached, w + ': keyboard Tab reaches a Rednote card link');
            // bottom clearance on a phone
            if (w === 390) {
              await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
              await page.evaluate(() => { const m = document.querySelector('main'); if (m) m.scrollTop = m.scrollHeight; });
              await page.waitForTimeout(300);
              const b = await page.evaluate(() => {
                const cards = document.querySelectorAll('#explore-rednote-list .explore-rednote-card');
                const last = cards[cards.length - 1].getBoundingClientRect();
                const dock = document.querySelector('#bottom-dock > *') || document.getElementById('bottom-dock');
                return { lastBottom: Math.round(last.bottom), dockTop: Math.round(dock.getBoundingClientRect().top) };
              });
              a.ok(b.lastBottom <= b.dockTop - 8, '390: last card bottom ' + b.lastBottom + ' sits above the nav top ' + b.dockTop);
              await shot(page, 'rednote-bottom-clearance-390');
            }
          } finally { await rn.off(); await teardown(page); }
        }
      }
    }
  ]
};
