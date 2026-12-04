'use strict';

/**
 * Desktop / laptop three-column layout (to-do #19). At 1024px and wider: left column (tabs, New Post, avatar + handle
 * that opens the account menu), the feed / Explore / profile in the middle, and a right column (account search,
 * who to connect with, trending hashtags, the Plus banner, policy links). Phones (375 / 390) keep the single column
 * and the bottom dock exactly as before. Any test that changes app data restores it in finally.
 */

const fs = require('fs');
const path = require('path');

const SHOTS = path.join(__dirname, '..', '..', 'shots', 'desktop-columns');
const COVERS = [
  'el:#desk-left', 'el:#desk-right', 'el:#desk-nav-feed', 'el:#desk-nav-explore', 'el:#desk-nav-notifications', 'el:#desk-nav-messages',
  'el:#desk-nav-ai', 'el:#desk-nav-profile', 'el:#desk-new-post', 'el:#desk-me', 'el:#desk-search-card', 'el:#desk-search-form', 'el:#desk-search-input', 'el:#desk-search-results', 'el:#explore-search-form', 'el:#explore-search-input',
  'el:#desk-suggest-list', 'el:#desk-trending-list', 'el:#desk-plus-btn', 'el:#desk-link-privacy', 'el:#desk-link-tos',
  'el:#desk-link-guidelines', 'el:#desk-link-cookies', 'el:#desk-link-dmca', 'el:#desk-link-help', 'el:#bottom-dock', 'el:#header-search-wrap'
];
const tick = (page, ms) => page.waitForTimeout(ms || 150);
async function shot(page, name) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); }
async function size(page, width, height) {
  await page.setViewportSize({ width, height: height || 860 });
  await tick(page, 120);
  await page.evaluate(() => { if (window.pixlyDesk) { window.pixlyDesk.sync(); window.pixlyDesk.renderLists(); } });
  await tick(page, 80);
}
async function phone(page) { await page.setViewportSize({ width: 390, height: 844 }); await tick(page, 80); }
const visible = (page, sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) return false; const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0; }, sel);
const txt = (page, sel) => page.evaluate((s) => { const el = document.querySelector(s); return el ? el.textContent.replace(/\s+/g, ' ').trim() : ''; }, sel);
async function closeAll(page, h) {
  await h.closeOverlays(page);
  await page.evaluate(() => {
    ['closeAccountCenterModal', 'closeHelpCenterModal', 'closeTermsPoliciesModal', 'closeSubscriptionModal', 'closeMessagesModal', 'closePixaiModal', 'closeCreatePostModal'].forEach((f) => { try { if (typeof window[f] === 'function') window[f](); } catch (e) {} });
    try { if (typeof toggleNotificationsDropdown === 'function') toggleNotificationsDropdown(false); } catch (e) {}
  });
  await tick(page, 350);
}
async function layout(page) {
  return page.evaluate(() => {
    const r = (s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { x: Math.round(b.left), w: Math.round(b.width), r: Math.round(b.right), shown: cs.display !== 'none' && b.width > 0 }; };
    return { vw: innerWidth, sw: document.documentElement.scrollWidth, left: r('#desk-left'), main: r('#desk-shell > main') || r('main'), right: r('#desk-right'), dock: r('#bottom-dock nav'), search: r('#header-search-wrap'), header: r('#nav-header-row'), label: r('#desk-nav-feed .desk-label') };
  });
}

module.exports = {
  name: 'Desktop three-column layout',
  tests: [
    {
      name: 'Desktop columns: phones (375, 390) keep the single column, bottom dock and header exactly as before; no side columns',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a, account }) {
        try {
          // Start from a fresh phone-sized load of this account, as the runner does for each account page: earlier suites share
          // this page and may have shown it at desktop widths (which rightly fills the right column), so "never rendered on
          // phones" is only meaningful on a page that has not been desktop-sized yet.
          await size(page, 390, 812);
          await h.loadApp(page, { port: Number(new URL(page.url()).port) });
          await h.loginAs(page, account);
          await h.installAppStubs(page);
          for (const w of [375, 390]) {
            await size(page, w, 812);
            await h.gotoMainTab(page, 'feed'); await tick(page, 200);
            const L = await layout(page);
            a.ok(!L.left.shown && !L.right.shown, w + ': no side columns');
            a.ok(L.dock && L.dock.shown, w + ': bottom dock shown');
            a.ok(!L.search.shown, w + ': header search hidden as before (it is sm: and up)');
            a.ok(L.sw <= L.vw, w + ': no sideways scroll ' + JSON.stringify([L.sw, L.vw]));
            // main is still max-w-2xl, full width with px-2 at phone sizes, same as before the change.
            a.equal(L.main.x, 0, w + ': main starts at the left edge'); a.equal(L.main.w, w, w + ': main is full width');
            const mainStyle = await page.evaluate(() => { const m = document.querySelector('main'); const cs = getComputedStyle(m); return { pl: cs.paddingLeft, pb: cs.paddingBottom, parentDisplay: getComputedStyle(m.parentElement).display }; });
            a.equal(mainStyle.pl, '8px', w + ': px-2 kept'); a.equal(mainStyle.pb, '112px', w + ': pb-28 kept (room for the dock)');
            a.equal(mainStyle.parentDisplay, 'contents', w + ': the new wrapper adds no box on phones');
            await shot(page, 'phone-feed-' + w);
          }
          await h.gotoMainTab(page, 'explore'); await tick(page, 300); await shot(page, 'phone-explore-390');
          await h.gotoMainTab(page, 'profile'); await tick(page, 300); await shot(page, 'phone-profile-390');
          const workAtPhone = await page.evaluate(() => ({ lists: document.getElementById('desk-suggest-list').textContent.trim() }));
          a.equal(workAtPhone.lists, 'Loading…', 'right column is not even rendered on phones');
        } finally { await phone(page); await h.gotoMainTab(page, 'feed'); }
      }
    },
    {
      name: 'Desktop columns: 1024, 1280 and 1440 show left, middle and right columns side by side; no dock, no sideways scroll; labels from 1280',
      accounts: ['personal', 'pixlynote'],
      covers: COVERS,
      async run({ page, h, a, account }) {
        const who = (account && (account.key || account.username)) || 'acct';
        try {
          for (const [w, labels] of [[1024, false], [1280, true], [1440, true]]) {
            await size(page, w);
            await h.gotoMainTab(page, 'feed'); await tick(page, 250);
            const L = await layout(page);
            a.ok(L.left.shown && L.main.shown && L.right.shown, w + ': three columns');
            a.ok(L.left.r <= L.main.x && L.main.r <= L.right.x, w + ': in order, no overlap ' + JSON.stringify([L.left, L.main, L.right]));
            a.ok(L.main.w <= 600 && L.main.w >= 480, w + ': middle column 480 to 600 wide (' + L.main.w + ')');
            a.ok(!L.dock.shown, w + ': bottom dock hidden (the left column has the same tabs)');
            a.ok(!L.search.shown, w + ': header search hidden (the right column has search)');
            a.ok(L.sw <= L.vw, w + ': no sideways scroll');
            const fab = await page.evaluate(() => { const b = document.getElementById('btn-note-fab'); const r = b.getBoundingClientRect(); return { show: getComputedStyle(b).display !== 'none', l: r.left, r: r.right }; });
            if (fab.show) a.ok(fab.r <= L.main.r + 1 && fab.l >= L.main.x, w + ': Write a note button stays over the middle column ' + JSON.stringify([fab, L.main]));
            a.equal(!!(L.label && L.label.shown), labels, w + ': tab labels ' + (labels ? 'shown' : 'icons only'));
            const gutters = [L.left.x, L.vw - L.right.r];
            a.ok(Math.abs(gutters[0] - gutters[1]) <= 2, w + ': centered ' + JSON.stringify(gutters));
            await shot(page, 'feed-' + w + '-' + who);
          }
          await size(page, 1280);
          await h.gotoMainTab(page, 'explore'); await tick(page, 400); await shot(page, 'explore-1280-' + who);
          await h.gotoMainTab(page, 'profile'); await tick(page, 400); await shot(page, 'profile-1280-' + who);
          await size(page, 1440); await shot(page, 'profile-1440-' + who);
          await size(page, 1024); await shot(page, 'profile-1024-' + who);
        } finally { await phone(page); await h.gotoMainTab(page, 'feed'); }
      }
    },
    {
      name: 'Desktop columns: each left tab works (Feed, Explore, Notifications, Messages, AI, Profile, New Post); the active tab is marked',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await h.grantPixlynoteAiAccess(page);
          await size(page, 1280);
          await page.click('#desk-nav-explore'); await tick(page, 300);
          a.equal(await page.evaluate(() => state.activeTab), 'explore', 'Explore opens Explore');
          a.ok(await visible(page, '#tab-explore'), 'Explore content shown');
          a.equal(await page.getAttribute('#desk-nav-explore', 'aria-current'), 'page', 'Explore marked');
          await page.click('#desk-nav-profile'); await tick(page, 300);
          a.equal(await page.evaluate(() => state.activeTab), 'profile', 'Profile opens the profile');
          a.ok(await visible(page, '#tab-profile'), 'profile shown');
          a.equal(await page.getAttribute('#desk-nav-profile', 'aria-current'), 'page');
          a.equal(await page.getAttribute('#desk-nav-explore', 'aria-current'), null, 'Explore no longer marked');
          await page.click('#desk-nav-feed'); await tick(page, 300);
          a.equal(await page.evaluate(() => state.activeTab), 'feed', 'Feed opens the feed'); a.ok(await visible(page, '#tab-feed'));
          a.equal(await page.getAttribute('#desk-nav-feed', 'aria-current'), 'page');
          await page.click('#desk-nav-notifications'); await tick(page, 300);
          a.ok(await visible(page, '#notifications-dropdown'), 'Notifications opens the notifications list (and it stays open)');
          await closeAll(page, h);
          await page.click('#desk-nav-messages'); await tick(page, 400);
          a.ok(await visible(page, '#modal-messages'), 'Messages opens Messages');
          await closeAll(page, h);
          await page.click('#desk-nav-ai'); await tick(page, 400);
          a.ok(await visible(page, '#modal-pixai'), 'AI opens the AI assistant');
          await closeAll(page, h);
          await page.click('#desk-new-post'); await tick(page, 400);
          a.ok(await visible(page, '#modal-create-post'), 'New Post opens the post composer');
        } finally { await closeAll(page, h); await phone(page); await h.gotoMainTab(page, 'feed'); }
      }
    },
    {
      name: 'Desktop columns: avatar + handle shows the real photo and @handle (never the grey silhouette) and opens the account menu with every item; @pixlynote keeps admin tools on top',
      accounts: ['personal', 'pixlynote'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await size(page, 1280);
          const me = await page.evaluate(() => ({ u: state.currentUser.username, av: state.currentUser.avatar, src: document.getElementById('desk-me-avatar').getAttribute('src'), handle: document.getElementById('desk-me-handle').textContent, blank: NEUTRAL_BLANK_AVATAR, usable: isUsableAvatar(state.currentUser.avatar) }));
          a.equal(me.handle, '@' + me.u, 'handle shown');
          a.ok(me.src && me.src !== me.blank, 'not the grey silhouette');
          const logo = await page.evaluate(() => typeof isAppLogoAvatar === 'function' && isAppLogoAvatar(state.currentUser.avatar || ''));
          if (me.usable && (!logo || me.u === 'pixlynote')) a.equal(me.src, me.av, 'the saved account photo is shown');
          // A saved grey silhouette is not a photo: the initial letter shows instead.
          const blankCase = await page.evaluate(() => {
            const keep = state.currentUser.avatar;
            try { state.currentUser.avatar = NEUTRAL_BLANK_AVATAR; window.pixlyDesk.sync(); return document.getElementById('desk-me-avatar').getAttribute('src'); }
            finally { state.currentUser.avatar = keep; window.pixlyDesk.sync(); }
          });
          a.ok(blankCase && blankCase !== me.blank, 'saved grey silhouette is never shown as the photo');
          await page.click('#desk-me'); await tick(page, 500);
          a.ok(await visible(page, '#modal-profile-drawer'), 'account menu opens');
          const items = await txt(page, '#profile-drawer-card');
          for (const it of ['Profile', 'Subscription', 'Settings and info', 'Help Center', 'Info & about']) a.ok(items.includes(it), 'menu has ' + it);
          if (me.u === 'pixlynote') {
            a.ok(await visible(page, '#drawer-pixlynote-metrics'), 'admin: User Base Metrics shown');
            a.ok(await visible(page, '#drawer-pixlynote-promote-settings'), 'admin: Promote Settings shown');
            const order = await page.evaluate(() => {
              const top = (id) => document.getElementById(id).getBoundingClientRect().top;
              const prof = Array.from(document.querySelectorAll('#profile-drawer-card [onclick="handleDrawerProfileClick()"]'))[0];
              return { metrics: top('drawer-pixlynote-metrics'), profile: prof ? prof.getBoundingClientRect().top : 0 };
            });
            a.ok(order.metrics < order.profile, 'admin tools stay above the menu items');
          } else {
            a.ok(!(await visible(page, '#drawer-pixlynote-metrics')), 'no admin tools for other accounts');
          }
          await shot(page, 'account-menu-1280-' + me.u);
        } finally { await closeAll(page, h); await phone(page); }
      }
    },
    {
      name: 'Desktop columns search: lists matching accounts as you type and opens one; no match and a failed read say so honestly (never fake results)',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await size(page, 1280);
          await page.fill('#desk-search-input', 'fresh'); await tick(page, 400);
          let rows = await page.evaluate(() => Array.from(document.querySelectorAll('#desk-search-results .desk-search-row')).map((r) => r.dataset.username));
          a.equal(JSON.stringify(rows), JSON.stringify(['fresh_creator']), 'matching account listed');
          await page.fill('#desk-search-input', 'NEW'); await tick(page, 400);
          rows = await page.evaluate(() => Array.from(document.querySelectorAll('#desk-search-results .desk-search-row')).map((r) => r.dataset.username));
          a.ok(rows.includes('another_new') && rows.includes('fresh_creator'), 'name and bio matches, any case ' + JSON.stringify(rows));
          await shot(page, 'search-results-1280');
          await page.fill('#desk-search-input', 'zzqx-nobody'); await tick(page, 400);
          a.match(await txt(page, '#desk-search-results'), /No accounts found matching "zzqx-nobody"/, 'no match: honest');
          a.equal(await page.evaluate(() => document.querySelectorAll('#desk-search-results .desk-search-row').length), 0);
          // Failed read: no directory and the last read failed.
          await page.evaluate(() => { window.__deskDir = window._exploreUserDir; window.__deskFail = window._exploreUserDirLastFail; window._exploreUserDir = null; window._exploreUserDirLastFail = Date.now(); });
          await page.fill('#desk-search-input', 'fresh'); await tick(page, 400);
          a.match(await txt(page, '#desk-search-results'), /Couldn't search accounts right now/, 'failed read: honest error');
          a.equal(await page.evaluate(() => document.querySelectorAll('#desk-search-results .desk-search-row').length), 0, 'no rows on failure');
          await shot(page, 'search-failed-1280');
          // Still loading (no failure yet): says so, and does not loop.
          await page.evaluate(() => { window._exploreUserDirLastFail = 0; window.__deskLoads = 0; window.__deskLoadOrig = window.loadExploreUserDirectory; });
          await page.fill('#desk-search-input', 'fresh2'); await tick(page, 600);
          a.match(await txt(page, '#desk-search-results'), /Searching accounts/, 'loading: says so');
          await page.evaluate(() => { window._exploreUserDir = window.__deskDir; window._exploreUserDirLastFail = window.__deskFail || 0; window.pixlyDesk.renderLists(); });
          await page.fill('#desk-search-input', 'fresh'); await tick(page, 400);
          await page.click('#desk-search-results .desk-search-row[data-username="fresh_creator"]'); await tick(page, 600);
          const v = await page.evaluate(() => ({ tab: state.activeTab, u: state.viewedCreator && (state.viewedCreator.username || state.viewedCreator.user), q: document.getElementById('desk-search-input').value }));
          a.equal(v.tab, 'user-profile', 'clicking a result opens the profile'); a.equal(v.u, 'fresh_creator'); a.equal(v.q, '', 'search box cleared');
          await page.fill('#desk-search-input', 'fresh'); await page.press('#desk-search-input', 'Enter'); await tick(page, 500);
          a.equal(await page.evaluate(() => state.activeTab), 'explore', 'Enter opens the full Explore search');
          a.equal(await page.inputValue('#explore-search-input'), 'fresh');
        } finally {
          await page.evaluate(() => { if (window.__deskDir) window._exploreUserDir = window.__deskDir; window._exploreUserDirLastFail = window.__deskFail || 0; delete window.__deskDir; const i = document.getElementById('desk-search-input'); if (i) { i.value = ''; i.dispatchEvent(new Event('input')); } const e = document.getElementById('explore-search-input'); if (e) e.value = ''; }).catch(() => {});
          await phone(page); await h.gotoMainTab(page, 'feed');
        }
      }
    },
    {
      name: 'Desktop Explore: only one search box (the Explore one); the right-margin search stays on Feed and Profile; phones unchanged; inputs do not request password autofill',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        const autofillOk = (info, label) => {
          a.equal(info.type, 'search', label + ': type=search');
          a.equal((info.autocomplete || '').toLowerCase(), 'off', label + ': autocomplete=off');
          a.ok(info.name && !/user(name)?|email|password|login|tel/i.test(info.name), label + ': name is not a credential field (' + info.name + ')');
          a.ok(!info.inPasswordForm, label + ': not inside a form that has a password field');
          a.ok(!info.badAutocomplete, label + ': no username/password/email autocomplete token');
        };
        const readSearch = (sel) => page.evaluate((s) => {
          const el = document.querySelector(s);
          if (!el) return null;
          const form = el.closest('form');
          const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
          return {
            type: (el.getAttribute('type') || el.type || '').toLowerCase(),
            autocomplete: ac,
            name: el.getAttribute('name') || '',
            id: el.id,
            inPasswordForm: !!(form && form.querySelector('input[type="password"], input[autocomplete="current-password"], input[autocomplete="new-password"]')),
            badAutocomplete: /^(username|current-password|new-password|email|tel|one-time-code)$/i.test(ac)
          };
        }, sel);
        const vis = async (sel) => visible(page, sel);
        try {
          for (const w of [1024, 1280]) {
            await size(page, w);
            await h.gotoMainTab(page, 'feed'); await tick(page, 250);
            a.ok(await vis('#desk-search-input'), w + ' feed: right-margin search shown');
            a.ok(await vis('#desk-search-card'), w + ' feed: search card shown');
            a.ok(!(await vis('#explore-search-input')), w + ' feed: Explore search not on screen');
            a.ok(await vis('#desk-right'), w + ' feed: right column stays');
            await h.gotoMainTab(page, 'profile'); await tick(page, 250);
            a.ok(await vis('#desk-search-input'), w + ' profile: right-margin search shown');
            a.ok(!(await vis('#explore-search-input')), w + ' profile: Explore search not on screen');
            await h.gotoMainTab(page, 'explore'); await tick(page, 300);
            a.ok(await vis('#explore-search-input'), w + ' explore: Explore search shown');
            a.ok(await vis('#tab-explore'), w + ' explore: Explore content shown');
            a.ok(!(await vis('#desk-search-input')), w + ' explore: right-margin search hidden');
            a.ok(!(await vis('#desk-search-card')), w + ' explore: right-margin search card hidden');
            a.ok(await vis('#desk-right'), w + ' explore: the rest of the right column stays');
            a.ok(await vis('#desk-suggest-card') || await vis('#desk-trending-card'), w + ' explore: suggestions/trending still there');
            const both = await page.evaluate(() => {
              const shown = (s) => { const el = document.querySelector(s); if (!el) return false; const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
              return ['#explore-search-input', '#desk-search-input', '#header-search-input'].filter(shown);
            });
            a.equal(JSON.stringify(both), JSON.stringify(['#explore-search-input']), w + ' explore: exactly one search box ' + JSON.stringify(both));
            await shot(page, 'explore-one-search-' + w);
          }
          autofillOk(await readSearch('#desk-search-input'), 'desk search');
          autofillOk(await readSearch('#explore-search-input'), 'explore search');
          // Phones: still no right column, Explore still has its one search box, main layout unchanged.
          await size(page, 390, 812);
          await h.gotoMainTab(page, 'feed'); await tick(page, 200);
          const phoneFeed = await layout(page);
          a.ok(!phoneFeed.left.shown && !phoneFeed.right.shown, 'phone feed: no side columns');
          a.ok(phoneFeed.dock && phoneFeed.dock.shown, 'phone feed: bottom dock shown');
          a.ok(!(await vis('#desk-search-input')), 'phone feed: no right-margin search');
          a.equal(phoneFeed.main.x, 0, 'phone feed: main at left edge'); a.equal(phoneFeed.main.w, 390, 'phone feed: main full width');
          await h.gotoMainTab(page, 'explore'); await tick(page, 300);
          a.ok(await vis('#explore-search-input'), 'phone explore: Explore search shown');
          a.ok(!(await vis('#desk-search-input')), 'phone explore: no right-margin search');
          a.ok(!(await vis('#desk-right')) && !(await vis('#desk-search-card')), 'phone explore: right column stays hidden');
          const phoneExplore = await layout(page);
          a.ok(phoneExplore.dock && phoneExplore.dock.shown, 'phone explore: dock still shown');
          a.equal(phoneExplore.main.x, 0); a.equal(phoneExplore.main.w, 390);
          await shot(page, 'phone-explore-one-search-390');
        } finally { await phone(page); await h.gotoMainTab(page, 'feed'); }
      }
    },
    {
      name: 'Desktop Explore search: lists matches as you type; empty query, no results, and a failed read are honest (never fake results)',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await size(page, 1280);
          await h.gotoMainTab(page, 'explore'); await tick(page, 300);
          a.ok(await visible(page, '#explore-search-input'), 'Explore search is the one on screen');
          a.ok(!(await visible(page, '#desk-search-input')), 'right-margin search is hidden on Explore');
          // Empty query: no "no accounts found" empty-search message; no leftover query results.
          await page.fill('#explore-search-input', '');
          await page.evaluate(() => { const i = document.getElementById('explore-search-input'); if (i) i.dispatchEvent(new Event('input', { bubbles: true })); if (typeof renderExplore === 'function') renderExplore(''); });
          await tick(page, 300);
          const emptyQ = await page.evaluate(() => {
            const box = document.getElementById('explore-creators-container');
            return { text: box ? box.textContent.replace(/\s+/g, ' ').trim() : '', rows: document.querySelectorAll('#explore-creators-container .explore-account-row').length };
          });
          a.ok(!/No accounts found matching/.test(emptyQ.text), 'empty query: not a no-results message (' + emptyQ.text.slice(0, 120) + ')');
          await shot(page, 'explore-search-empty-query-1280');
          // Matches.
          await page.fill('#explore-search-input', 'fresh');
          await page.evaluate(() => { const i = document.getElementById('explore-search-input'); if (i) i.dispatchEvent(new Event('input', { bubbles: true })); if (typeof renderExplore === 'function') renderExplore((i && i.value) || 'fresh'); });
          await tick(page, 400);
          const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#explore-creators-container .explore-account-row, #explore-creators-container [data-username]')).map((r) => r.dataset.username));
          a.ok(rows.includes('fresh_creator'), 'matching account listed ' + JSON.stringify(rows));
          a.match(await txt(page, '#explore-creators-container'), /found/, 'result count shown');
          await shot(page, 'explore-search-results-1280');
          // No results.
          await page.fill('#explore-search-input', 'zzqx-nobody');
          await page.evaluate(() => { const i = document.getElementById('explore-search-input'); if (i) i.dispatchEvent(new Event('input', { bubbles: true })); if (typeof renderExplore === 'function') renderExplore((i && i.value) || 'zzqx-nobody'); });
          await tick(page, 400);
          a.match(await txt(page, '#explore-creators-container'), /No accounts found matching "zzqx-nobody"/, 'no match: honest');
          a.equal(await page.evaluate(() => document.querySelectorAll('#explore-creators-container .explore-account-row, #explore-creators-container [data-username]').length), 0, 'no fake rows');
          await shot(page, 'explore-search-no-results-1280');
          // Failed read: no directory and the last read failed — no fake accounts.
          await page.evaluate(() => { window.__deskDir = window._exploreUserDir; window.__deskFail = window._exploreUserDirLastFail; window._exploreUserDir = null; window._exploreUserDirLastFail = Date.now(); });
          await page.fill('#explore-search-input', 'fresh');
          await page.evaluate(() => { const i = document.getElementById('explore-search-input'); if (i) i.dispatchEvent(new Event('input', { bubbles: true })); if (typeof renderExplore === 'function') renderExplore((i && i.value) || 'fresh'); });
          await tick(page, 400);
          const failed = await page.evaluate(() => ({
            text: (document.getElementById('explore-creators-container') || {}).textContent || '',
            rows: document.querySelectorAll('#explore-creators-container .explore-account-row, #explore-creators-container [data-username]').length
          }));
          a.equal(failed.rows, 0, 'failed read: no fake accounts');
          a.ok(!/fresh_creator/.test(failed.text), 'failed read: does not show a leftover match');
          a.ok(/Searching accounts|Couldn't search/.test(failed.text.replace(/\s+/g, ' ')), 'failed read: does not claim success (' + failed.text.replace(/\s+/g, ' ').trim().slice(0, 160) + ')');
          await shot(page, 'explore-search-failed-1280');
        } finally {
          await page.evaluate(() => { if (window.__deskDir) window._exploreUserDir = window.__deskDir; window._exploreUserDirLastFail = window.__deskFail || 0; delete window.__deskDir; delete window.__deskFail; const e = document.getElementById('explore-search-input'); if (e) { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); } if (typeof renderExplore === 'function') renderExplore(''); }).catch(() => {});
          await phone(page); await h.gotoMainTab(page, 'feed');
        }
      }
    },
    {
      name: 'Desktop columns: Who to connect with lists real accounts you are not connected with; Connect uses the existing action; empty and failed states are honest',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await size(page, 1280);
          let rows = await page.evaluate(() => Array.from(document.querySelectorAll('#desk-suggest-list .desk-suggest-row')).map((r) => r.dataset.username));
          a.ok(rows.includes('fresh_creator') && rows.includes('another_new'), 'unconnected accounts suggested ' + JSON.stringify(rows));
          a.ok(!rows.includes('connected_user'), 'already connected not suggested'); a.ok(!rows.includes('reg_personal'), 'not yourself');
          a.ok(rows.length <= 3, 'at most 3');
          await page.evaluate(() => { window.__deskToggle = window.exploreToggleFollow; window.__deskCalls = []; window.exploreToggleFollow = (u) => window.__deskCalls.push(u); });
          await page.click('#desk-suggest-list .desk-suggest-row[data-username="fresh_creator"] button'); await tick(page, 200);
          a.equal(JSON.stringify(await page.evaluate(() => window.__deskCalls)), JSON.stringify(['fresh_creator']), 'Connect calls the existing connect action');
          a.equal(await page.evaluate(() => state.activeTab), 'feed', 'Connect does not open the profile');
          await page.click('#desk-suggest-list .desk-suggest-row[data-username="another_new"] img'); await tick(page, 500);
          a.equal(await page.evaluate(() => state.activeTab), 'user-profile', 'clicking the row opens the profile');
          // Everyone connected: honest empty state.
          await page.evaluate(() => { window.__deskFollowing = state.following; state.following = ['connected_user', 'fresh_creator', 'another_new'].map((u) => ({ username: u, isFollowing: true })); window.pixlyDesk.renderLists(); });
          a.match(await txt(page, '#desk-suggest-list'), /No suggestions right now/, 'empty: honest');
          // Failed read.
          await page.evaluate(() => { window.__deskDir = window._exploreUserDir; window._exploreUserDir = null; window._exploreUserDirLastFail = Date.now(); window.pixlyDesk.renderLists(); });
          a.match(await txt(page, '#desk-suggest-list'), /Couldn't load suggestions right now/, 'failed: honest');
          a.equal(await page.evaluate(() => document.querySelectorAll('#desk-suggest-list .desk-suggest-row').length), 0, 'no made-up accounts');
          await shot(page, 'suggest-failed-1280');
        } finally {
          await page.evaluate(() => {
            if (window.__deskToggle) window.exploreToggleFollow = window.__deskToggle;
            if (window.__deskFollowing) state.following = window.__deskFollowing;
            if (window.__deskDir) window._exploreUserDir = window.__deskDir;
            window._exploreUserDirLastFail = 0;
            ['__deskToggle', '__deskFollowing', '__deskDir', '__deskCalls'].forEach((k) => { delete window[k]; });
          }).catch(() => {});
          await phone(page); await h.gotoMainTab(page, 'feed');
        }
      }
    },
    {
      name: 'Desktop columns: Trending hashtags come from real public posts and notes, most used first; a tag opens Explore; empty and failed states are honest',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await size(page, 1280);
          await page.evaluate(() => {
            window.__deskCloud = window._exploreCloudPosts; window.__deskPaged = window._explorePaged;
            const img = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
            const mk = (id, author, caption) => [String(id), { id, author, authorName: author, image: img, caption, timestamp: Date.now() - id, likedBy: [], comments: [] }];
            window._exploreCloudPosts = new Map([
              mk(880001, 'fresh_creator', 'Golden light #Sunset #travel'),
              mk(880002, 'another_new', 'Again #sunset #sunset and #coffee'),
              mk(880003, 'fresh_creator', 'Morning #coffee #sunset'),
              mk(880004, 'reg_personal', 'my own #mine')
            ]);
            window._explorePaged = Object.assign({}, window.__deskPaged || {}, { posts: [], used: true, loading: false, hasMore: false });
            window.pixlyDesk.renderLists();
          });
          await tick(page, 200);
          const tags = await page.evaluate(() => Array.from(document.querySelectorAll('#desk-trending-list .desk-tag-row')).map((r) => r.dataset.tag + ':' + r.textContent.replace(/\s+/g, ' ').trim()));
          a.ok(tags[0] && tags[0].startsWith('sunset:'), 'most used first ' + JSON.stringify(tags));
          a.ok(/Used in 3 posts or notes/.test(tags[0]), 'counted once per post (3 posts)');
          a.ok(tags.some((t) => t.startsWith('coffee:') && /2 posts/.test(t)), 'coffee in 2 posts');
          a.ok(!tags.some((t) => t.startsWith('mine:')), 'your own posts are not counted (same as Explore)');
          await shot(page, 'trending-1280');
          await page.click('#desk-trending-list .desk-tag-row[data-tag="coffee"]'); await tick(page, 500);
          a.equal(await page.evaluate(() => state.activeTab), 'explore', 'tag opens Explore');
          a.equal(await page.inputValue('#explore-search-input'), '#coffee', 'searching that tag');
          // No hashtags at all.
          await page.evaluate(() => { window._exploreCloudPosts = new Map(); window.pixlyDesk.renderLists(); });
          const empty = await txt(page, '#desk-trending-list');
          a.ok(/No hashtags yet/.test(empty) || /No hashtags yet/.test(empty), 'empty: honest (' + empty + ')');
          // Failed read (the directory read failed and there is nothing to count).
          await page.evaluate(() => { window.__deskDir = window._exploreUserDir; window._exploreUserDir = null; window._exploreUserDirLastFail = Date.now(); window.pixlyDesk.renderLists(); });
          a.match(await txt(page, '#desk-trending-list'), /Couldn't load trending hashtags/, 'failed: honest');
          // Broken data: an error is caught and reported, not shown as fake tags.
          await page.evaluate(() => { window._exploreUserDir = window.__deskDir; window._exploreUserDirLastFail = 0; window._explorePaged = null; window.pixlyDesk.renderLists(); });
          a.match(await txt(page, '#desk-trending-list'), /Couldn't load trending hashtags/, 'broken data: honest');
        } finally {
          await page.evaluate(() => {
            window._exploreCloudPosts = window.__deskCloud; window._explorePaged = window.__deskPaged;
            if (window.__deskDir) window._exploreUserDir = window.__deskDir;
            window._exploreUserDirLastFail = 0;
            ['__deskCloud', '__deskPaged', '__deskDir'].forEach((k) => { delete window[k]; });
            const e = document.getElementById('explore-search-input'); if (e) e.value = '';
          }).catch(() => {});
          await phone(page); await h.gotoMainTab(page, 'feed');
        }
      }
    },
    {
      name: 'Desktop columns: Plus banner asks to subscribe, or thanks a subscriber (Plus and Business Plus); it opens Subscription; policy links and Help Center open',
      accounts: ['personal', 'business'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await size(page, 1280);
          const biz = await page.evaluate(() => typeof isBusinessAccount === 'function' && isBusinessAccount(state.currentUser));
          let b = { t: await txt(page, '#desk-plus-title'), c: await txt(page, '#desk-plus-copy'), btn: await txt(page, '#desk-plus-btn') };
          if (biz) { a.equal(b.t, 'Get Business Plus'); a.match(b.c, /green verification badge/); }
          else { a.equal(b.t, 'Get Pixlynote Plus'); a.match(b.c, /Plus checkmark/); }
          a.equal(b.btn, 'Subscribe');
          await page.click('#desk-plus-btn'); await tick(page, 400);
          a.ok(await visible(page, '#modal-subscription'), 'Subscribe opens Subscription');
          await closeAll(page, h);
          await page.evaluate((isBiz) => {
            window.__deskSub = { p: state.currentUser.isPlus, v: state.currentUser.isVerified, b: state.currentUser.isBusinessPlus };
            if (isBiz) state.currentUser.isBusinessPlus = true; else { state.currentUser.isPlus = true; state.currentUser.isVerified = true; }
            window.pixlyDesk.sync();
          }, biz);
          b = { t: await txt(page, '#desk-plus-title'), c: await txt(page, '#desk-plus-copy'), btn: await txt(page, '#desk-plus-btn') };
          a.equal(b.t, biz ? "You're on Business Plus ✓" : "You're on Pixlynote Plus ✓", 'subscriber copy'); a.match(b.c, /Thanks for subscribing/); a.equal(b.btn, 'Manage membership');
          await shot(page, 'plus-subscribed-1280-' + (biz ? 'business' : 'personal'));
          await page.click('#desk-plus-btn'); await tick(page, 400);
          a.ok(await visible(page, '#modal-subscription'), 'Manage membership opens Subscription');
          await closeAll(page, h);
          for (const [id, tab] of [['desk-link-privacy', 'privacy'], ['desk-link-tos', 'tos'], ['desk-link-guidelines', 'guidelines'], ['desk-link-cookies', 'cookies'], ['desk-link-dmca', 'dmca']]) {
            await page.click('#' + id); await tick(page, 350);
            a.ok(await visible(page, '#modal-terms-policies'), id + ' opens Terms & Policies');
            const active = await page.evaluate((t) => (document.getElementById('btn-policy-tab-' + t) || {}).className || '', tab);
            a.ok(/bg-violet-600/.test(active), id + ' opens on its own section');
            await closeAll(page, h);
          }
          await page.click('#desk-link-help'); await tick(page, 350);
          a.ok(await visible(page, '#modal-help-center'), 'Help Center opens');
        } finally {
          await page.evaluate(() => { const s = window.__deskSub; if (s) { state.currentUser.isPlus = s.p; state.currentUser.isVerified = s.v; state.currentUser.isBusinessPlus = s.b; delete window.__deskSub; } if (window.pixlyDesk) window.pixlyDesk.sync(); }).catch(() => {});
          await closeAll(page, h); await phone(page);
        }
      }
    }
  ]
};
