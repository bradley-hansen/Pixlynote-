'use strict';

/**
 * Admin User Base Metrics: seven tiles (to-do #13, Bradley Nov 28, 2026):
 *   Personal, Business, Plus, Business Plus, Government, Organization, Showcase.
 *  - Personal + Business split every counted account by account type (as before; Showcase excluded).
 *  - One tier per account, matching the badge the app shows: Government / Organization (approved or lapsed
 *    verification + the matching Plus), else Business Plus (business account), else Plus (personal account).
 *  - A failed users read shows a dash and an error everywhere, never a 0 or local-only counts.
 *  - Tiles fit at 360, 375, 390 and desktop; other admin tools and "View signed-up accounts" stay.
 * Mock Firestore only (installed and removed in try/finally); never touches production.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const IDS = {
  total: 'metric-total-users', personal: 'metric-personal-users', business: 'metric-business-users', plus: 'metric-plus-users',
  businessPlus: 'metric-business-plus-users', government: 'metric-government-users', organization: 'metric-organization-users', showcase: 'metric-showcase-users'
};

// Every account type and edge the counting rules care about.
const SEED = {
  'users/mt_p_basic': { username: 'mt_p_basic', accountType: 'personal' },
  'users/mt_p_plus': { username: 'mt_p_plus', accountType: 'personal', isPlus: true, isVerified: true, subscriptionStatus: 'active' },
  'users/mt_p_legacyver': { username: 'mt_p_legacyver', isVerified: true },
  'users/mt_b_basic': { username: 'mt_b_basic', accountType: 'business' },
  'users/mt_b_bplus': { username: 'mt_b_bplus', accountType: 'business', isBusinessPlus: true },
  'users/mt_b_staleplus': { username: 'mt_b_staleplus', accountType: 'business', isPlus: true },
  'users/pixlynote': { username: 'pixlynote', accountType: 'business', isBusinessPlus: true },
  'users/mt_gov_p': { username: 'mt_gov_p', accountType: 'personal', isPlus: true, isVerified: true, verificationType: 'government', verificationStatus: 'approved' },
  'users/mt_gov_b': { username: 'mt_gov_b', accountType: 'business', isBusinessPlus: true, verificationType: 'gov', verificationStatus: 'lapsed' },
  'users/mt_org_b': { username: 'mt_org_b', accountType: 'business', isBusinessPlus: true, verificationType: 'organization', verificationStatus: 'approved' },
  'users/mt_org_pending': { username: 'mt_org_pending', accountType: 'personal', isPlus: true, verificationType: 'organization', verificationStatus: 'pending' },
  'users/mt_gov_noplus': { username: 'mt_gov_noplus', accountType: 'personal', verificationType: 'government', verificationStatus: 'approved' },
  'users/mt_sc_type': { username: 'mt_sc_type', accountType: 'showcase', isPlus: true },
  'users/mt_sc_flag': { username: 'mt_sc_flag', accountType: 'business', isShowcase: true, isBusinessPlus: true },
  'users/AbCdEfGhIjKlMnOpQrStUv12': { isPlus: true }
};
const EXPECT = { total: '12', personal: '6', business: '6', plus: '3', businessPlus: '2', government: '2', organization: '1', showcase: '2' };
const EXPECT_TIER = {
  mt_p_basic: '', mt_p_plus: 'plus', mt_p_legacyver: 'plus', mt_b_basic: '', mt_b_bplus: 'business_plus', mt_b_staleplus: '', pixlynote: 'business_plus',
  mt_gov_p: 'government', mt_gov_b: 'government', mt_org_b: 'organization', mt_org_pending: 'plus', mt_gov_noplus: ''
};

// Hide the local account caches so the counts come from the mocked users collection alone; restored in finally.
const hideLocal = (page) => page.evaluate(() => {
  const keys = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k === 'pixly_accounts' || (k && k.startsWith('pixly_account_'))) keys.push(k); }
  window.__t87saved = { ls: keys.map((k) => [k, localStorage.getItem(k)]), mem: window._pixlyAccounts };
  keys.forEach((k) => localStorage.removeItem(k)); window._pixlyAccounts = {};
});
const restoreLocal = (page) => page.evaluate(() => {
  const s = window.__t87saved; if (!s) return;
  s.ls.forEach(([k, v]) => localStorage.setItem(k, v)); window._pixlyAccounts = s.mem; window.__t87saved = null;
});
const read = (page, IDS) => page.evaluate((IDS) => {
  const out = {}; for (const [k, id] of Object.entries(IDS)) out[k] = ((document.getElementById(id) || {}).textContent || '').trim();
  const src = document.getElementById('metric-users-source');
  out.source = (src.textContent || '').trim(); out.sourceCls = src.className;
  const list = document.getElementById('drawer-metrics-accounts-list');
  out.list = list.innerText.replace(/\s+/g, ' ');
  out.chips = Object.fromEntries(Array.from(list.querySelectorAll('.metrics-tier-chip')).map((c) => [c.closest('div').querySelector('.font-bold').textContent.replace('@', ''), c.getAttribute('data-tier')]));
  return out;
}, IDS);

async function asAdmin(page, h) {
  await h.loginAs(page, h.ACCOUNTS.pixlynote);
  await h.installAppStubs(page);
  await h.openOwnerMenu(page);
}
async function back(page, h, account) {
  try { await restoreLocal(page); } catch (e) {}
  try { await page.evaluate(uninstallPixlyMockFirestore); } catch (e) {}
  await page.setViewportSize({ width: 390, height: 844 });
  try { await h.loginAs(page, account); await h.installAppStubs(page); } catch (e) {}
}

module.exports = {
  name: 'Admin metric tiles (Personal, Business, Plus, Business Plus, Government, Organization, Showcase)',
  tests: [
    {
      name: 'Metric tiles: all seven count from the users collection with one tier per account; @pixlynote is Business Plus, not Plus; Showcase stays excluded',
      accounts: ['personal'],
      covers: ['el:#metric-business-plus-users', 'el:#metric-government-users', 'el:#metric-organization-users', 'el:#metric-plus-users', 'el:#metric-personal-users', 'el:#metric-business-users', 'el:#metric-showcase-users', 'el:#metric-total-users', 'handler:refreshDrawerUserMetrics'],
      async run(ctx) {
        const { page, a, account, h } = ctx;
        try {
          await asAdmin(page, h);
          await hideLocal(page);
          await page.evaluate(installPixlyMockFirestore, SEED);
          await page.evaluate(async () => { await refreshDrawerUserMetrics(true); });
          const got = await read(page, IDS);
          for (const k of Object.keys(EXPECT)) a.equal(got[k], EXPECT[k], 'Tile ' + k);
          a.equal(got.source, 'Live · Cloud', 'Source says live');
          a.ok(Number(got.plus) + Number(got.businessPlus) + Number(got.government) + Number(got.organization) <= Number(got.total), 'Tier tiles never exceed the total');
          a.equal(Number(got.personal) + Number(got.business), Number(got.total), 'Personal + Business = Total');
          const tiers = await page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('#drawer-metrics-accounts-list [class*="justify-between"]')).map((r) => {
            const u = r.querySelector('.font-bold').textContent.replace('@', ''); const c = r.querySelector('.metrics-tier-chip'); return [u, c ? c.getAttribute('data-tier') : ''];
          })));
          for (const [u, t] of Object.entries(EXPECT_TIER)) a.equal(tiers[u], t, 'List chip for @' + u);
          a.ok(!/@mt_sc_type|@mt_sc_flag/.test(got.list) && /2 Showcase accounts not counted/.test(got.list), 'Showcase accounts left out of the list with a note');
          a.ok(!/AbCdEfGh/.test(got.list), 'UID mirror docs are not counted');
          a.equal(await page.evaluate(() => document.querySelector('#drawer-pixlynote-metrics p').textContent.trim()), 'Totals exclude Showcase accounts.', 'Showcase note unchanged');
          // View signed-up accounts still toggles.
          const shown = await page.evaluate(() => { const l = document.getElementById('drawer-metrics-accounts-list'); l.classList.add('hidden'); toggleDrawerUserMetricsList(); const on = !l.classList.contains('hidden'); toggleDrawerUserMetricsList(); return on && l.classList.contains('hidden'); });
          a.ok(shown, 'View signed-up accounts opens and closes');
          a.ok(await page.evaluate(() => ['drawer-pixlynote-promote-settings', 'drawer-pixlynote-deactivations', 'drawer-pixlynote-verifications', 'btn-refresh-user-metrics'].every((id) => !!document.getElementById(id))), 'Other admin tools still present');
        } finally { await back(page, h, account); }
      }
    },
    {
      name: 'Metric tiles FAIL SAFE: a failed users read shows a dash on all seven tiles and the total, says Couldn\'t load, never 0; a retry that works shows the counts again',
      accounts: ['personal'],
      covers: ['el:#metric-users-source', 'el:#drawer-metrics-accounts-list', 'el:#btn-refresh-user-metrics'],
      async run(ctx) {
        const { page, a, account, h } = ctx;
        try {
          await asAdmin(page, h);
          await page.evaluate(installPixlyMockFirestore, SEED);
          await page.evaluate(() => {
            const fb = window.firebase; window.__t87origGetDocs = fb.getDocs;
            fb.getDocs = async (q) => { if (q && q.path === 'users') { const e = new Error('Missing or insufficient permissions.'); e.code = 'permission-denied'; throw e; } return window.__t87origGetDocs(q); };
          });
          await page.evaluate(() => document.getElementById('btn-refresh-user-metrics').click());
          a.ok(await page.waitForFunction(() => /Couldn't load/.test(document.getElementById('metric-users-source').textContent), null, { timeout: 5000 }).then(() => true, () => false), 'Source says Couldn\'t load');
          const bad = await read(page, IDS);
          for (const k of Object.keys(IDS)) a.equal(bad[k], '—', 'Dash on ' + k + ' (got ' + bad[k] + ')');
          a.ok(/bg-rose-100/.test(bad.sourceCls), 'Error styling on the source pill');
          a.ok(/Couldn't load signed-up accounts/.test(bad.list) && !/@/.test(bad.list), 'List shows the error, not local-only accounts');
          a.ok(/permission-denied/.test(await page.evaluate(() => document.getElementById('metric-plus-users').title)), 'Tile says why');
          a.ok(await page.evaluate(() => window._pixlyMetricsLast && window._pixlyMetricsLast.error === 'permission-denied'), 'No fake totals recorded');
          // Retry succeeds.
          await page.evaluate(() => { window.firebase.getDocs = window.__t87origGetDocs; });
          await hideLocal(page);
          await page.evaluate(async () => { await refreshDrawerUserMetrics(true); });
          const good = await read(page, IDS);
          for (const k of Object.keys(EXPECT)) a.equal(good[k], EXPECT[k], 'After retry: ' + k);
          a.ok(good.source === 'Live · Cloud' && !/bg-rose-100/.test(good.sourceCls) && /bg-violet-100/.test(good.sourceCls), 'Source back to live styling');
          a.equal(await page.evaluate(() => document.getElementById('metric-plus-users').title), '', 'Error title cleared');
        } finally {
          await page.evaluate(() => { if (window.__t87origGetDocs && window.firebase) { window.firebase.getDocs = window.__t87origGetDocs; } window.__t87origGetDocs = null; });
          await back(page, h, account);
        }
      }
    },
    {
      name: 'Metric tiles: all seven fit without clipping or overflow at 360, 375, 390 and desktop widths',
      accounts: ['personal'],
      covers: ['el:#drawer-pixlynote-metrics'],
      async run(ctx) {
        const { page, a, account, h } = ctx;
        try {
          for (const [w, hgt] of [[360, 780], [375, 812], [390, 844], [1280, 800]]) {
            await page.setViewportSize({ width: w, height: hgt });
            await asAdmin(page, h);
            await hideLocal(page);
            await page.evaluate(installPixlyMockFirestore, SEED);
            await page.evaluate(async () => { await refreshDrawerUserMetrics(true); document.getElementById('drawer-pixlynote-metrics').scrollIntoView({ block: 'center' }); });
            await page.waitForTimeout(350);
            const m = await page.evaluate(() => {
              const card = document.getElementById('drawer-pixlynote-metrics').getBoundingClientRect();
              const tiles = Array.from(document.querySelectorAll('#drawer-pixlynote-metrics .metric-tile'));
              return {
                n: tiles.length,
                labels: tiles.map((t) => t.lastElementChild.textContent.trim()),
                bad: tiles.filter((t) => {
                  const r = t.getBoundingClientRect();
                  const kids = Array.from(t.children);
                  return r.width < 40 || r.left < card.left - 0.5 || r.right > card.right + 0.5 || t.scrollWidth > t.clientWidth + 1 || kids.some((k) => k.scrollWidth > k.clientWidth + 1 || k.getBoundingClientRect().right > r.right + 0.5);
                }).map((t) => t.lastElementChild.textContent.trim()),
                heights: [...new Set(tiles.slice(0, 4).map((t) => Math.round(t.getBoundingClientRect().height)))].length,
                docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1
              };
            });
            a.equal(m.n, 7, w + 'px: seven tiles');
            a.equal(m.labels.join('|'), 'Personal|Business|Plus|Business Plus|Government|Organization|Showcase', w + 'px: order');
            a.equal(m.bad.length, 0, w + 'px: no tile clipped or overflowing: ' + JSON.stringify(m.bad));
            a.equal(m.heights, 1, w + 'px: first-row tiles share one height');
            a.ok(!m.docOverflow, w + 'px: no horizontal page scroll');
            await restoreLocal(page);
            await page.evaluate(uninstallPixlyMockFirestore);
          }
        } finally { await back(page, h, account); }
      }
    }
  ]
};
