'use strict';

/**
 * Explore brand cleanup (preview/explore-brand, COS-138).
 *  1. Explore filter pills: X, Instagram, TikTok (and Rednote) are plain-text pills with no third-party logo; only the
 *     Pixlynote pill keeps its own icon. A small "Filter by source" label sits above the bar.
 *  2. Third-party logos (the X mark in the Share sheet) stay only on explicit "Share to" buttons.
 *  3. "Creators to Discover" avatar ring is purple-to-teal (#8B5CF6 -> #14B8A6).
 * Set BRAND_SHOTS to choose where screenshots go (they are never committed).
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const SHOTS = process.env.BRAND_SHOTS || path.join(ROOT, 'shots', 'explore-brand');
const INDEX = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const KEYS = ['pixlynote', 'x', 'instagram', 'tiktok', 'rednote'];
const PANEL = { x: '#explore-x-panel', instagram: '#explore-instagram-panel', tiktok: '#explore-tiktok-panel', rednote: '#explore-rednote-panel' };

async function shot(page, name, sel) {
  await page.waitForTimeout(400);
  fs.mkdirSync(SHOTS, { recursive: true });
  const p = path.join(SHOTS, name + '.png');
  if (sel) { const el = await page.$(sel); if (el) { await el.scrollIntoViewIfNeeded().catch(() => {}); await el.screenshot({ path: p }); return; } }
  await page.screenshot({ path: p });
}

// Keep third-party hosts (embeds, TikTok player, Rednote) out of the test; panels still open and the local feed files load.
async function blockExternal(page) {
  const h = (route) => route.abort();
  const re = /^https?:\/\/(?!localhost|127\.0\.0\.1)/i;
  await page.route(re, h);
  return () => page.unroute(re, h).catch(() => {});
}

async function setup(page, h, w, hh) {
  await page.setViewportSize({ width: w, height: hh });
  await page.evaluate(() => {
    const d = window._exploreUserDir;
    if (d && !Array.isArray(d.notes)) window._exploreUserDir = Object.assign({}, d, { notes: [] });
  }).catch(() => {});
  await h.gotoMainTab(page, 'explore');
  await page.waitForTimeout(300);
  await page.evaluate(async () => {
    setExploreSource('pixlynote');
    const i = document.getElementById('explore-search-input'); if (i) i.value = '';
    if (typeof loadExploreUserDirectory === 'function') await loadExploreUserDirectory(true);
    if (typeof renderExplore === 'function') renderExplore();
  });
  await page.waitForTimeout(300);
}
async function teardown(page) {
  await page.evaluate(() => { try { setExploreSource('pixlynote'); } catch (e) {} }).catch(() => {});
  await page.setViewportSize({ width: 390, height: 844 }).catch(() => {});
}
const vis = (page, sel) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  if (!el) return false;
  const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
  return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
}, sel);

const VIEWS = [['phone', 390, 844], ['desktop', 1280, 900]];
const shotsOnly = process.env.BRAND_SHOTS_ONLY === '1';

module.exports = {
  name: 'Explore brand cleanup',
  tests: [
    {
      name: 'Screenshots: Explore source bar and Creators to Discover on phone and desktop',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const off = await blockExternal(page);
        try {
          for (const [tag, w, hh] of VIEWS) {
            await setup(page, h, w, hh);
            await shot(page, 'explore-default-' + tag);
            await shot(page, 'source-bar-' + tag, '#explore-source-row');
            await shot(page, 'creators-' + tag, '#explore-creators-container');
            await page.click('#explore-pill-x'); await page.waitForTimeout(400);
            await shot(page, 'explore-x-active-' + tag);
            await page.evaluate(() => setExploreSource('pixlynote'));
          }
        } finally { await off(); await teardown(page); }
      }
    },
    ...(shotsOnly ? [] : [
    {
      name: 'Source bar: X, Instagram, TikTok and Rednote have no logo (no svg/img); Pixlynote keeps its icon; "Filter by source" label shows (phone and desktop)',
      accounts: ['personal'],
      covers: ['el:#explore-source-helper'],
      async run({ page, h, a }) {
        const off = await blockExternal(page);
        try {
          for (const [tag, w, hh] of VIEWS) {
            await setup(page, h, w, hh);
            const info = await page.evaluate(() => ['pixlynote', 'x', 'instagram', 'tiktok', 'rednote'].map((k) => {
              const b = document.getElementById('explore-pill-' + k);
              const cs = getComputedStyle(b);
              return { k, icons: b.querySelectorAll('svg, img, image, canvas, [style*="background-image"]').length, text: b.innerText.trim(), bg: cs.backgroundColor, bgImg: cs.backgroundImage, border: cs.borderTopColor, radius: parseFloat(cs.borderTopLeftRadius) };
            }));
            const by = (k) => info.find((p) => p.k === k);
            a.equal(by('pixlynote').icons, 1, tag + ': Pixlynote keeps its own icon');
            ['x', 'instagram', 'tiktok', 'rednote'].forEach((k) => {
              a.equal(by(k).icons, 0, tag + ': ' + k + ' pill has no logo');
              a.equal(by(k).text, { x: 'X', instagram: 'Instagram', tiktok: 'TikTok', rednote: 'Rednote' }[k], tag + ': ' + k + ' pill is plain text');
              a.equal(by(k).bg, 'rgb(255, 255, 255)', tag + ': ' + k + ' pill neutral background');
              a.equal(by(k).bgImg, 'none', tag + ': ' + k + ' pill has no gradient when inactive');
              a.equal(by(k).border, 'rgb(229, 229, 229)', tag + ': ' + k + ' pill neutral border');
              a.ok(by(k).radius >= 12, tag + ': ' + k + ' pill is rounded');
            });
            a.ok(/violet|139, 92, 246|124, 58, 237/.test(by('pixlynote').bgImg), tag + ': active Pixlynote pill is purple (' + by('pixlynote').bgImg.slice(0, 80) + ')');
            // the svg logo paths are gone from the bar's HTML
            const html = await page.evaluate(() => document.getElementById('explore-source-row').innerHTML);
            ['M18.244 2.25', 'M16.6 5.82', '#d62976', '#ff2442'].forEach((s) => a.ok(!html.includes(s), tag + ': no ' + s + ' logo in the bar'));
            a.equal(await page.evaluate(() => (document.getElementById('explore-source-helper') || {}).textContent), 'Filter by source', tag + ': helper label text');
            a.ok(await vis(page, '#explore-source-helper'), tag + ': helper label visible');
            a.ok(await page.evaluate(() => {
              const l = document.getElementById('explore-source-helper').getBoundingClientRect(); const r = document.getElementById('explore-source-row').getBoundingClientRect();
              return l.bottom <= r.top + 2 && r.top - l.bottom < 12;
            }), tag + ': label sits just above the pills');
            a.equal(await page.evaluate(() => document.getElementById('explore-source-row').getAttribute('aria-labelledby')), 'explore-source-helper', tag + ': row is named by the label');
          }
        } finally { await off(); await teardown(page); }
      }
    },
    {
      name: 'Filters still work: each pill becomes active (purple), others reset, its panel shows, Pixlynote returns (phone and desktop)',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const off = await blockExternal(page);
        try {
          for (const [tag, w, hh] of VIEWS) {
            await setup(page, h, w, hh);
            a.ok(await vis(page, '#explore-creators-container') || await vis(page, '#explore-grid'), tag + ': Pixlynote content shows first');
            for (const k of ['x', 'instagram', 'tiktok', 'rednote']) {
              await page.click('#explore-pill-' + k);
              await page.waitForTimeout(250);
              const st = await page.evaluate(() => Object.fromEntries(['pixlynote', 'x', 'instagram', 'tiktok', 'rednote'].map((q) => {
                const b = document.getElementById('explore-pill-' + q); return [q, { pressed: b.getAttribute('aria-pressed'), purple: /from-violet-600/.test(b.className) }];
              })));
              KEYS.forEach((q) => {
                a.equal(st[q].pressed, q === k ? 'true' : 'false', tag + ': ' + k + ' active -> ' + q + ' pressed state');
                a.equal(st[q].purple, q === k, tag + ': ' + k + ' active -> ' + q + ' purple highlight');
              });
              a.ok(await vis(page, PANEL[k]), tag + ': ' + k + ' panel shows');
              a.ok(!(await vis(page, '#explore-pixlynote-content')), tag + ': Pixlynote content hidden on ' + k);
              for (const o of Object.keys(PANEL)) if (o !== k) a.ok(!(await vis(page, PANEL[o])), tag + ': ' + o + ' panel hidden on ' + k);
              a.equal(await page.evaluate(() => state.exploreSource), k, tag + ': filter state is ' + k);
              if (tag === 'phone') await shot(page, 'active-' + k + '-' + tag);
            }
            await page.click('#explore-pill-pixlynote');
            await page.waitForTimeout(250);
            a.ok(await vis(page, '#explore-pixlynote-content'), tag + ': back on Pixlynote, its content shows');
            a.equal(await page.evaluate(() => document.getElementById('explore-pill-pixlynote').getAttribute('aria-pressed')), 'true', tag + ': Pixlynote active again');
            // keyboard: Enter on a focused pill selects it
            await page.focus('#explore-pill-tiktok'); await page.keyboard.press('Enter'); await page.waitForTimeout(200);
            a.equal(await page.evaluate(() => state.exploreSource), 'tiktok', tag + ': keyboard Enter selects TikTok');
            await page.click('#explore-pill-pixlynote');
          }
        } finally { await off(); await teardown(page); }
      }
    },
    {
      name: 'Creators to Discover ring is purple-to-teal (#8B5CF6 -> #14B8A6), not pink-to-blue (phone and desktop)',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const off = await blockExternal(page);
        try {
          for (const [tag, w, hh] of VIEWS) {
            await setup(page, h, w, hh);
            const r = await page.evaluate(() => {
              const rings = Array.from(document.querySelectorAll('#explore-creators-container .creator-discover-ring'));
              return { n: rings.length, bg: rings.map((e) => getComputedStyle(e).backgroundImage), story: document.querySelectorAll('#explore-creators-container .story-gradient').length, heading: /creators to discover/i.test(document.getElementById('explore-creators-container').innerText) };
            });
            a.ok(r.heading, tag + ': Creators to Discover card is showing');
            a.ok(r.n > 0, tag + ': avatar rings found (' + r.n + ')');
            a.equal(r.story, 0, tag + ': no old story-gradient ring left in the card');
            r.bg.forEach((bg) => {
              a.ok(bg.includes('rgb(139, 92, 246)'), tag + ': ring starts #8B5CF6 (' + bg + ')');
              a.ok(bg.includes('rgb(20, 184, 166)'), tag + ': ring ends #14B8A6');
              a.ok(!/251, 113, 133|232, 121, 249|129, 140, 248|34, 211, 238/.test(bg), tag + ': none of the old pink/blue stops');
            });
          }
          a.ok(/\.story-gradient\s*\{[^}]*#fb7185/.test(INDEX), 'story rings elsewhere keep the original gradient (only Creators to Discover changed)');
        } finally { await off(); await teardown(page); }
      }
    },
    {
      name: 'Logo audit: no Instagram or TikTok logo anywhere in index.html; the X mark only on the Share-to-X button; no brand logos in the Explore bar',
      accounts: ['personal'],
      covers: [],
      async run({ a }) {
        const xPath = 'M18.244 2.25h3.308l-7.227 8.26';
        const at = []; let i = -1;
        while ((i = INDEX.indexOf(xPath, i + 1)) >= 0) at.push(i);
        a.equal(at.length, 1, 'exactly one X mark left in index.html');
        const around = INDEX.slice(Math.max(0, at[0] - 400), at[0]);
        a.ok(around.includes('id="btn-share-profile-x"'), 'the X mark is inside the Share-profile-to-X button');
        ['M16.6 5.82A4.28', '#d62976', '#ff2442', 'fill="#ff2442"'].forEach((s) => a.ok(!INDEX.includes(s), 'no ' + s + ' logo left'));
        a.ok(!/<svg[^>]*>(?:(?!<\/svg>).)*<circle cx="17.5" cy="6.5"/s.test(INDEX), 'no Instagram camera glyph');
        a.ok(!/id="explore-pill-(x|instagram|tiktok|rednote)"[^>]*>\s*<(svg|img)/.test(INDEX), 'no logo inside the X/Instagram/TikTok/Rednote pills');
      }
    }])
  ]
};
