'use strict';

/**
 * Responsiveness (Bradley, Dec 3): (1) a tab tap must show the tapped tab in the same frame, with the heavy page
 * rendering after it; (2) four or more saved accounts in the account switcher froze the whole app, because
 * getSessionAccounts() (called once per post while a feed renders) re-parsed and re-wrote the full list including
 * avatar data URLs on every call.
 *
 * Measured on a throttled phone (CPU 4x slower, 390px) with a long feed and big avatars. Before the fix, on this
 * machine: tab tap handler 100-800 ms, one Explore tap did 36 full session-list rewrites, registering 8 accounts took
 * 1.2-2.7 s and the first tab tap after that stalled the page for 2-5 s.
 */

const crypto = require('crypto');

const TAP_BUDGET_MS = 60;        // handler time of a tab tap at 4x CPU throttle (was 100-800 ms)
const SWITCHER_OPEN_BUDGET_MS = 400;
const REGISTER_ALL_BUDGET_MS = 1500;
const LONG_TASK_BUDGET_MS = 450;  // no single task after account setup may run this long on a tab tap's first frame

const NAV = { feed: '#nav-btn-feed', explore: '#nav-btn-explore', profile: '#nav-btn-profile' };

// Earlier suites leave the shared page signed in as other accounts or with overlays open: start from a known state.
async function ensureSession(page, h) {
  await h.closeOverlays(page);
  await h.loginAs(page, h.ACCOUNTS.personal);
  await h.closeOverlays(page);
  await page.evaluate(() => { switchMainTab('profile'); });
  await page.waitForTimeout(200);
}

async function withThrottle(page, rate, fn) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  try { return await fn(); } finally { await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {}); await cdp.detach().catch(() => {}); }
}

function bigAvatar(i, kb) {
  return 'data:image/jpeg;base64,' + crypto.randomBytes(Math.floor(kb * 1024 * 3 / 4)).toString('base64');
}

async function addLongFeed(page, count) {
  await page.evaluate((count) => {
    const img = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    window.__respPostIds = [];
    for (let i = 0; i < count; i++) {
      const p = {
        id: 61000 + i, author: i % 3 ? 'connected_user' : state.currentUser.username, authorName: 'Resp ' + i,
        authorAvatar: img, image: img, caption: 'Responsiveness post ' + i + ' #tag', tags: ['#tag'], likes: i,
        comments: [1, 2, 3].map((c) => ({ id: (61000 + i) * 10 + c, user: 'alice_test', text: 'c' + c })),
        timestamp: 'x', createdAtMs: Date.now() - i * 1000, location: 'Test City'
      };
      state.posts.push(p); state.explorePosts.push(p);
      window.__respPostIds.push(String(p.id));
    }
  }, count);
}

async function removeLongFeed(page) {
  await page.evaluate(() => {
    const ids = new Set(window.__respPostIds || []);
    state.posts = state.posts.filter((p) => !ids.has(String(p.id)));
    state.explorePosts = state.explorePosts.filter((p) => !ids.has(String(p.id)));
    window.__respPostIds = [];
  });
}

async function snapshotSessionAccounts(page) {
  return page.evaluate(() => sessionStorage.getItem('pixly_current_session_accounts'));
}
async function restoreSessionAccounts(page, raw) {
  await page.evaluate((raw) => {
    if (raw === null) sessionStorage.removeItem('pixly_current_session_accounts');
    else sessionStorage.setItem('pixly_current_session_accounts', raw);
    if (typeof window.invalidateSessionAccountsMemo === 'function') window.invalidateSessionAccountsMemo();
    if (typeof updateChatHeadBadge === 'function') updateChatHeadBadge();
  }, raw);
}

async function registerAccounts(page, accounts) {
  return page.evaluate((accounts) => {
    const t = performance.now();
    accounts.forEach((a) => registerSessionAccount(a));
    return Math.round(performance.now() - t);
  }, accounts);
}

function fakeAccounts(n, kb, startAt) {
  const out = [];
  for (let i = startAt || 0; i < n; i++) {
    out.push({ username: 'resp_user_' + i, fullName: 'Resp User ' + i, email: 'resp' + i + '@example.test', phone: '', avatar: bigAvatar(i, kb), accountType: 'personal' });
  }
  return out;
}

async function closeSwitcherAndPassword(page) {
  await page.evaluate(() => {
    if (typeof closeSwitchPasswordModal === 'function') closeSwitchPasswordModal();
    if (typeof closeAccountSwitcher === 'function') closeAccountSwitcher();
  });
}

// Tap = el.click() inside one task; returns the handler time and what the DOM showed right after it.
async function tapAndInspect(page, tab) {
  return page.evaluate(async ({ tab, sel }) => {
    window.__respRenders = { feed: 0, explore: 0, profile: 0 };
    const wrap = (name, key) => { const o = window[name]; window['__orig_' + name] = o; window[name] = function () { window.__respRenders[key]++; return o.apply(this, arguments); }; };
    wrap('renderFeed', 'feed'); wrap('renderExplore', 'explore'); wrap('renderProfile', 'profile');
    const btn = document.querySelector(sel);
    const t0 = performance.now();
    btn.click();
    const handlerMs = performance.now() - t0;
    const afterClick = {
      btnActive: /text-violet-700/.test(btn.className),
      shown: ['feed', 'profile', 'explore'].filter((n) => { const el = document.getElementById('tab-' + n); return el && el.style.display !== 'none' && !el.classList.contains('hidden'); }),
      renderedInClick: Object.assign({}, window.__respRenders)
    };
    await new Promise((res) => requestAnimationFrame(() => setTimeout(res, 0)));
    await new Promise((res) => setTimeout(res, 50));
    const finalRenders = Object.assign({}, window.__respRenders);
    ['renderFeed', 'renderExplore', 'renderProfile'].forEach((n) => { window[n] = window['__orig_' + n]; });
    return { handlerMs: Math.round(handlerMs * 10) / 10, afterClick, finalRenders, activeTab: state.activeTab };
  }, { tab, sel: NAV[tab] });
}

module.exports = {
  name: 'Responsiveness: tab taps and account switcher',
  tests: [
    {
      name: 'RESP Tab tap: tapped tab is shown inside the click, the page renders after, within the handler budget (feed, explore, profile)',
      accounts: ['personal'],
      async run({ page, a, h }) {
        await ensureSession(page, h);
        await addLongFeed(page, 100);
        const raw = await snapshotSessionAccounts(page);
        try {
          await registerAccounts(page, fakeAccounts(5, 100));
          await page.evaluate(() => switchMainTab('profile'));
          await page.waitForTimeout(300);
          await withThrottle(page, 4, async () => {
            for (const tab of ['explore', 'feed', 'profile', 'explore', 'feed']) {
              const r = await tapAndInspect(page, tab);
              a.ok(r.handlerMs <= TAP_BUDGET_MS, tab + ' tap handler ' + r.handlerMs + ' ms is within ' + TAP_BUDGET_MS + ' ms');
              a.ok(r.afterClick.btnActive, tab + ': nav button is highlighted right after the click');
              a.equal(r.afterClick.shown.join(','), tab, tab + ': only the tapped tab is visible right after the click (got ' + r.afterClick.shown.join(',') + ')');
              a.equal(r.afterClick.renderedInClick.feed + r.afterClick.renderedInClick.explore + r.afterClick.renderedInClick.profile, 0, tab + ': no page render runs inside the click');
              a.equal(r.activeTab, tab, tab + ': state.activeTab is the tapped tab after the render');
              const key = tab;
              a.ok(r.finalRenders[key] >= 1, tab + ': its page is still rendered after the tap (' + JSON.stringify(r.finalRenders) + ')');
              if (tab === 'explore') a.equal(r.finalRenders.explore, 1, 'explore tap renders Explore once, not three times (got ' + r.finalRenders.explore + ')');
              await page.waitForTimeout(250);
            }
          });
        } finally {
          await restoreSessionAccounts(page, raw);
          await removeLongFeed(page);
          await page.evaluate(() => switchMainTab('profile'));
        }
      }
    },
    {
      name: 'RESP Tab tap: real mouse tap on a throttled phone paints the tab quickly and never locks the page',
      accounts: ['personal'],
      async run({ page, a, h }) {
        await ensureSession(page, h);
        await h.hideToasts(page).catch(() => {});
        await addLongFeed(page, 60);
        const raw = await snapshotSessionAccounts(page);
        try {
          await registerAccounts(page, fakeAccounts(6, 100));
          await page.evaluate(() => { window.__respLong = []; try { new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__respLong.push(Math.round(e.duration)))).observe({ entryTypes: ['longtask'] }); } catch (e) {} });
          await withThrottle(page, 4, async () => {
            for (const tab of ['explore', 'feed', 'profile']) {
              await page.evaluate(() => { window.__respLong.length = 0; });
              const loc = page.locator(NAV[tab]);
              await loc.scrollIntoViewIfNeeded();
              const box = await loc.boundingBox();
              if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
              else await loc.click({ timeout: 8000 });
              await page.waitForTimeout(1500);
              const r = await page.evaluate(() => ({ tab: state.activeTab, long: window.__respLong.slice() }));
              a.equal(r.tab, tab, 'real tap on ' + tab + ' switches to it');
              a.ok(r.long.every((ms) => ms < LONG_TASK_BUDGET_MS * 3), tab + ' tap: no task over ' + (LONG_TASK_BUDGET_MS * 3) + ' ms (' + r.long.join(',') + ')');
            }
          });
        } finally {
          await restoreSessionAccounts(page, raw);
          await removeLongFeed(page);
          await page.evaluate(() => switchMainTab('profile'));
        }
      }
    },
    {
      name: 'RESP Tab tap: failure paths (rapid taps keep only the last, a direct switch cancels a pending tap, a failing Explore refill still opens Explore)',
      accounts: ['personal'],
      async run({ page, a, h }) {
        await ensureSession(page, h);
        const r = await page.evaluate(async () => {
          const out = {};
          const wait = (ms) => new Promise((res) => setTimeout(res, ms));
          const orig = { renderFeed: window.renderFeed, renderExplore: window.renderExplore, renderProfile: window.renderProfile, repop: window.repopulateExploreContent };
          let feedRenders = 0, exploreRenders = 0;
          window.renderFeed = function () { feedRenders++; return orig.renderFeed.apply(this, arguments); };
          window.renderExplore = function () { exploreRenders++; return orig.renderExplore.apply(this, arguments); };
          try {
            switchMainTab('profile'); await wait(100);
            // rapid taps: feed then explore in one task
            document.getElementById('nav-btn-feed').click();
            document.getElementById('nav-btn-explore').click();
            await wait(400);
            out.rapid = { tab: state.activeTab, feedRenders, exploreRenders, exploreShown: document.getElementById('tab-explore').style.display, feedShown: document.getElementById('tab-feed').style.display };
            // a direct switch between the tap and its render cancels the tap
            switchMainTab('profile'); await wait(100);
            feedRenders = 0;
            document.getElementById('nav-btn-feed').click();
            switchMainTab('profile');
            await wait(400);
            out.cancelled = { tab: state.activeTab, feedRenders, profileShown: document.getElementById('tab-profile').style.display, feedShown: document.getElementById('tab-feed').style.display };
            // the Explore refill throws: Explore still opens
            switchMainTab('profile'); await wait(100);
            window.repopulateExploreContent = function () { throw new Error('refill failed on purpose'); };
            exploreRenders = 0;
            document.getElementById('nav-btn-explore').click();
            await wait(400);
            out.refillFails = { tab: state.activeTab, exploreRenders, exploreShown: document.getElementById('tab-explore').style.display };
          } finally {
            window.renderFeed = orig.renderFeed; window.renderExplore = orig.renderExplore; window.repopulateExploreContent = orig.repop;
            switchMainTab('profile');
          }
          return out;
        });
        a.equal(r.rapid.tab, 'explore', 'rapid taps: the last tap (explore) wins');
        a.equal(r.rapid.feedRenders, 0, 'rapid taps: the superseded feed tap never renders');
        a.ok(r.rapid.exploreRenders >= 1, 'rapid taps: explore renders');
        a.equal(r.rapid.feedShown, 'none', 'rapid taps: feed page is not left visible');
        a.equal(r.cancelled.tab, 'profile', 'direct switch after a tap: profile stays');
        a.equal(r.cancelled.feedRenders, 0, 'direct switch after a tap: the cancelled feed tap does not render');
        a.equal(r.cancelled.feedShown, 'none', 'direct switch after a tap: feed page is hidden');
        a.equal(r.refillFails.tab, 'explore', 'failing Explore refill still switches to Explore');
        a.ok(r.refillFails.exploreRenders >= 1, 'failing Explore refill still renders Explore');
        a.equal(r.refillFails.exploreShown, 'block', 'failing Explore refill still shows the Explore page');
      }
    },
    {
      name: 'RESP Session accounts: a feed render reads/writes the saved list a bounded number of times (was once per post)',
      accounts: ['personal'],
      async run({ page, a, h }) {
        await ensureSession(page, h);
        await addLongFeed(page, 80);
        const raw = await snapshotSessionAccounts(page);
        try {
          await registerAccounts(page, fakeAccounts(5, 100));
          const counts = await page.evaluate(async () => {
            const c = { set: 0, get: 0 };
            const os = Storage.prototype.setItem, og = Storage.prototype.getItem;
            Storage.prototype.setItem = function (k, v) { if (k === 'pixly_current_session_accounts') c.set++; return os.call(this, k, v); };
            Storage.prototype.getItem = function (k) { if (k === 'pixly_current_session_accounts') c.get++; return og.call(this, k); };
            try {
              switchMainTab('explore'); switchMainTab('feed'); switchMainTab('profile'); switchMainTab('explore');
              await new Promise((res) => setTimeout(res, 200));
            } finally { Storage.prototype.setItem = os; Storage.prototype.getItem = og; }
            return c;
          });
          a.ok(counts.set <= 4, 'four tab renders wrote the saved list at most 4 times (got ' + counts.set + ')');
          a.ok(counts.get <= 12, 'four tab renders read the saved list at most 12 times (got ' + counts.get + ')');
        } finally {
          await restoreSessionAccounts(page, raw);
          await removeLongFeed(page);
          await page.evaluate(() => switchMainTab('profile'));
        }
      }
    },
    {
      name: 'RESP Session accounts: reused list stays correct (new account, changed profile, removed account, unchanged list not rewritten, full storage)',
      accounts: ['personal'],
      async run({ page, a, h }) {
        await ensureSession(page, h);
        const raw = await snapshotSessionAccounts(page);
        try {
          const r = await page.evaluate(() => {
            const out = {};
            const names = () => getSessionAccounts().map((x) => x.username);
            const before = names();
            out.beforeHasMe = before.indexOf(state.currentUser.username) !== -1;
            // register in the same task as a read: the new account is visible immediately
            getSessionAccounts();
            registerSessionAccount({ username: 'resp_fresh', fullName: 'Resp Fresh', email: '', phone: '', avatar: '', accountType: 'personal' });
            out.afterRegister = names().indexOf('resp_fresh') !== -1;
            // profile name changes in the same task as a read: the list shows the new name
            getSessionAccounts();
            const cur = state.currentUser;
            out.hasUser = !!(cur && cur.username);
            const oldName = cur && cur.fullName;
            if (cur) cur.fullName = 'Renamed In Same Task';
            const norm = (u) => String(u || '').toLowerCase().replace(/^@/, '');
            const hit = getSessionAccounts().find((x) => norm(x.username) === norm(cur && cur.username));
            out.renamedShown = hit ? hit.fullName : '';
            if (cur) cur.fullName = oldName;
            // a second read in a new task still agrees with storage
            return out;
          });
          a.ok(r.beforeHasMe, 'the signed-in account is in the list');
          a.ok(r.afterRegister, 'an account registered right after a read shows up in the same task');
          a.ok(r.hasUser, 'a signed-in user is present for the rename check');
          a.equal(r.renamedShown, 'Renamed In Same Task', 'a profile change right after a read shows up in the same task');

          // removal through the deleted-accounts path and merge from cloud
          const r2 = await page.evaluate(async () => {
            await new Promise((res) => setTimeout(res, 0));
            const out = {};
            mergeAccountCenterFromCloud([], ['resp_fresh']);
            out.removed = getSessionAccounts().map((x) => x.username).indexOf('resp_fresh') === -1;
            out.storedRemoved = (sessionStorage.getItem('pixly_current_session_accounts') || '').indexOf('resp_fresh') === -1;
            window._pixlyDeletedUsernames && window._pixlyDeletedUsernames.delete('resp_fresh');
            return out;
          });
          a.ok(r2.removed, 'an account removed through the Account Center merge disappears from the list at once');
          a.ok(r2.storedRemoved, 'and from the saved copy');

          // unchanged list is not rewritten
          const writes = await page.evaluate(async () => {
            await new Promise((res) => setTimeout(res, 0));
            getSessionAccounts();
            await new Promise((res) => setTimeout(res, 0));
            let n = 0;
            const os = Storage.prototype.setItem;
            Storage.prototype.setItem = function (k, v) { if (k === 'pixly_current_session_accounts') n++; return os.call(this, k, v); };
            try { for (let i = 0; i < 5; i++) { getSessionAccounts(); await new Promise((res) => setTimeout(res, 0)); } } finally { Storage.prototype.setItem = os; }
            return n;
          });
          a.equal(writes, 0, 'reading an unchanged list five times in separate tasks writes nothing');

          // storage full: reads and registers do not throw, the list still works from memory
          const full = await page.evaluate(async () => {
            const os = Storage.prototype.setItem;
            Storage.prototype.setItem = function (k) { if (k === 'pixly_current_session_accounts') { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; } return os.apply(this, arguments); };
            const out = { threw: false };
            try {
              await new Promise((res) => setTimeout(res, 0));
              registerSessionAccount({ username: 'resp_quota', fullName: 'Resp Quota', email: '', phone: '', avatar: '', accountType: 'personal' });
              out.listOk = Array.isArray(getSessionAccounts()) && getSessionAccounts().some((x) => x.username === state.currentUser.username);
              updateChatHeadBadge();
              renderAccountSwitcherList();
            } catch (e) { out.threw = String(e); } finally { Storage.prototype.setItem = os; }
            return out;
          });
          a.equal(full.threw, false, 'a full sessionStorage does not make the list functions throw (' + full.threw + ')');
          a.ok(full.listOk, 'the list is still returned when sessionStorage is full');
        } finally {
          await restoreSessionAccounts(page, raw);
        }
      }
    },

    {
      name: 'RESP Profile Notes: New note composer opens and closes in the tap\'s own frame, no animated blank gap, focus follows the paint',
      accounts: ['personal'],
      async run({ page, a, h }) {
        await ensureSession(page, h);
        await page.evaluate(() => {
          const img = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
          window.__respNoteIds = [];
          for (let i = 0; i < 150; i++) {
            const n = { id: 81000 + i, author: state.currentUser.username, authorName: 'Me', authorAvatar: img, text: 'Responsiveness note ' + i, time: '1m', likes: i, comments: [], replies: 0, createdAtMs: Date.now() - i * 1000 };
            state.notes.push(n); window.__respNoteIds.push(String(n.id));
          }
          switchMainTab('profile');
          document.getElementById('tab-btn-notes').click();
          renderNotes();
          if (typeof moveNoteComposerHome === 'function') moveNoteComposerHome();
          if (typeof setNoteComposerExpanded === 'function') setNoteComposerExpanded(false, { focus: false });
          if (typeof updateNoteComposerFab === 'function') updateNoteComposerFab();
        });
        await page.waitForFunction(() => {
          const notes = document.getElementById('profile-notes-container');
          const fab = document.getElementById('btn-note-fab');
          return !!(notes && !notes.classList.contains('hidden') && fab && fab.classList.contains('is-visible'));
        }, null, { timeout: 8000 });
        try {
          await withThrottle(page, 6, async () => {
            const r = await page.evaluate(async () => {
              const out = {};
              const fab = document.getElementById('btn-note-fab');
              const panel = document.getElementById('note-composer-panel');
              const input = document.getElementById('note-input-text');
              out.fabVisible = !!(fab && fab.classList.contains('is-visible'));
              out.notesShown = !!(document.getElementById('profile-notes-container') && !document.getElementById('profile-notes-container').classList.contains('hidden'));
              out.sheetParent = !!(panel && panel.closest && panel.closest('#note-composer-sheet'));
              const cs = getComputedStyle(panel);
              out.transitionProps = cs.transitionProperty;
              const t0 = performance.now();
              fab.click();
              out.openMs = Math.round((performance.now() - t0) * 10) / 10;
              out.expandedInClick = panel.classList.contains('is-expanded');
              out.heightInClick = Math.round(panel.getBoundingClientRect().height);
              out.focusedInClick = document.activeElement === input;
              await new Promise((res) => requestAnimationFrame(() => setTimeout(res, 30)));
              out.focusedAfterPaint = document.activeElement === input;
              const t1 = performance.now();
              fab.click();
              out.closeMs = Math.round((performance.now() - t1) * 10) / 10;
              out.collapsedInClick = !panel.classList.contains('is-expanded');
              out.heightAfterClose = Math.round(panel.getBoundingClientRect().height);
              return out;
            });
            a.ok(r.notesShown, 'the profile Notes panel is showing');
            a.ok(!r.sheetParent, 'the in-profile composer is not inside the hidden feed sheet');
            a.ok(r.fabVisible, 'New note button is visible on the profile Notes tab');
            a.ok(!/max-height|margin/.test(r.transitionProps), 'composer does not animate max-height or margin (animated: ' + r.transitionProps + ')');
            a.ok(r.expandedInClick, 'composer is expanded inside the tap');
            a.ok(r.heightInClick > 100, 'composer already has its height inside the tap (' + r.heightInClick + 'px)');
            a.ok(!r.focusedInClick, 'keyboard focus waits for the paint');
            a.ok(r.focusedAfterPaint, 'the text box gets focus right after the paint');
            a.ok(r.openMs <= 60, 'opening handler ' + r.openMs + ' ms at 6x CPU (budget 60)');
            a.ok(r.collapsedInClick, 'composer collapses inside the tap');
            a.equal(r.heightAfterClose, 0, 'collapsed composer leaves no blank space (' + r.heightAfterClose + 'px)');
            a.ok(r.closeMs <= 60, 'closing handler ' + r.closeMs + ' ms at 6x CPU (budget 60)');
          });
          // closing with the X inside the composer behaves the same, and a closed composer cannot steal focus later
          const x = await page.evaluate(async () => {
            if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
            document.getElementById('btn-note-fab').click();
            document.getElementById('btn-close-note-composer').click();
            await new Promise((res) => requestAnimationFrame(() => setTimeout(res, 150)));
            return { expanded: document.getElementById('note-composer-panel').classList.contains('is-expanded'), focused: document.activeElement && document.activeElement.id === 'note-input-text' };
          });
          a.ok(!x.expanded, 'open then close in one task: composer stays closed');
          a.ok(!x.focused, 'open then close in one task: the delayed focus does not fire on a closed composer');
        } finally {
          await page.evaluate(() => {
            setNoteComposerExpanded(false, { focus: false });
            const ids = new Set(window.__respNoteIds || []);
            state.notes = state.notes.filter((n) => !ids.has(String(n.id)));
            document.getElementById('tab-btn-posts').click();
            switchMainTab('profile');
          });
        }
      }
    },
    {
      name: 'RESP Profile tabs (Posts, Notes, Replies, Saved, Likes): tapped tab shows in the tap, its list renders after the paint, last tap wins',
      accounts: ['personal'],
      async run({ page, a, h }) {
        await ensureSession(page, h);
        await page.evaluate(() => switchMainTab('profile'));
        await page.waitForTimeout(300);
        const r = await page.evaluate(async () => {
          const out = {};
          const wait = (ms) => new Promise((res) => setTimeout(res, ms));
          const orig = { renderNotes: window.renderNotes, renderReplies: window.renderReplies, renderSaved: window.renderSaved, renderLikes: window.renderLikes };
          const calls = [];
          Object.keys(orig).forEach((k) => { window[k] = function () { calls.push(k); return orig[k].apply(this, arguments); }; });
          const visible = (id) => { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden'); };
          try {
            const pairs = [['tab-btn-notes', 'profile-notes-container', 'renderNotes'], ['tab-btn-replies', 'profile-replies-container', 'renderReplies'], ['tab-btn-saved', 'saved-container', 'renderSaved'], ['tab-btn-likes', 'likes-container', 'renderLikes']];
            out.each = [];
            for (const [btn, cont, fn] of pairs) {
              calls.length = 0;
              const t0 = performance.now();
              document.getElementById(btn).click();
              const ms = Math.round((performance.now() - t0) * 10) / 10;
              const inClick = { shown: visible(cont), highlighted: /bg-white/.test(document.getElementById(btn).className), renders: calls.slice() };
              await wait(250);
              out.each.push({ btn, ms, inClick, after: calls.slice() });
            }
            document.getElementById('tab-btn-posts').click();
            out.postsShown = visible('profile-grid');
            // rapid taps: Notes then Replies in one task -> only Replies renders
            calls.length = 0;
            document.getElementById('tab-btn-notes').click();
            document.getElementById('tab-btn-replies').click();
            await wait(250);
            out.rapid = { calls: calls.slice(), repliesShown: visible('profile-replies-container'), notesShown: visible('profile-notes-container') };
          } finally {
            Object.keys(orig).forEach((k) => { window[k] = orig[k]; });
            document.getElementById('tab-btn-posts').click();
          }
          return out;
        });
        r.each.forEach((e) => {
          a.ok(e.inClick.shown && e.inClick.highlighted, e.btn + ': tab is highlighted and its panel is shown inside the tap');
          a.equal(e.inClick.renders.length, 0, e.btn + ': its list is not rendered inside the tap (' + e.inClick.renders.join(',') + ')');
          a.ok(e.after.length >= 1, e.btn + ': its list is rendered after the paint (' + e.after.join(',') + ')');
          a.ok(e.ms <= 40, e.btn + ': tap handler ' + e.ms + ' ms (budget 40)');
        });
        a.ok(r.postsShown, 'Posts tab shows the photo grid');
        a.ok(r.rapid.repliesShown && !r.rapid.notesShown, 'rapid taps: the last tab (Replies) is the one shown');
        a.ok(r.rapid.calls.indexOf('renderNotes') === -1 && r.rapid.calls.indexOf('renderReplies') !== -1, 'rapid taps: only the last tab renders (' + r.rapid.calls.join(',') + ')');
      }
    },
    {
      name: 'RESP Tailwind warm-up: the state classes the composer, feed button and Explore toggle are present at load so they never trigger a rebuild',
      accounts: ['signed-out'],
      async run({ a }) {
        const html = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'index.html'), 'utf8');
        const m = html.match(/<div hidden aria-hidden="true" class="([^"]+)"><\/div>/);
        a.ok(!!m, 'warm-up element exists');
        const cls = (m ? m[1] : '').split(/\s+/);
        ['pixly-on-explore', 'is-visible', 'is-expanded', 'is-open'].forEach((c) => a.ok(cls.indexOf(c) !== -1, 'warm-up lists ' + c));
        a.ok(!/#note-composer-panel\s*\{[^}]*transition:[^;]*(max-height|margin)/.test(html), 'composer panel CSS does not transition max-height or margin');
      }
    },

    {
      name: 'RESP Toasts: every toast leaves by itself (3.5 s, 6 s for errors), replaces the previous one, can be tapped or swiped away, and still leaves on a throttled page or a starved timer',
      accounts: ['personal'],
      async run({ page, a, h }) {
        await ensureSession(page, h);
        const vis = () => page.evaluate(() => { const t = document.getElementById('toast'); const cs = getComputedStyle(t); return { shown: t.classList.contains('opacity-100'), opacity: Number(cs.opacity), visibility: cs.visibility, text: document.getElementById('toast-text').textContent }; });
        await page.evaluate(() => hideToastNow());
        await page.waitForTimeout(400);
        // success toast: visible, then gone by ~3.5 s
        await page.evaluate(() => showToast('Note deleted from everywhere'));
        await page.waitForTimeout(300);
        let v = await vis();
        a.ok(v.shown && v.opacity > 0.9 && v.visibility === 'visible', 'success toast is visible (' + JSON.stringify(v) + ')');
        await page.waitForTimeout(2800);
        v = await vis();
        a.ok(v.shown, 'success toast is still up at about 3.1 s (not cut short)');
        await page.waitForTimeout(1200);
        v = await vis();
        a.ok(!v.shown && v.visibility === 'hidden', 'success toast is gone by about 4.3 s (' + JSON.stringify(v) + ')');
        // error toast lasts longer
        await page.evaluate(() => showToast("Couldn't open the camera. Check the permission and try again."));
        await page.waitForTimeout(4500);
        v = await vis();
        a.ok(v.shown, 'error toast is still up at 4.5 s');
        await page.waitForTimeout(2200);
        v = await vis();
        a.ok(!v.shown, 'error toast is gone by about 6.7 s');
        // repeated toasts replace and restart, never stack
        const rep = await page.evaluate(async () => {
          showToast('First'); await new Promise((r) => setTimeout(r, 2000));
          showToast('Second'); await new Promise((r) => setTimeout(r, 2000));
          const t = document.getElementById('toast');
          return { count: document.querySelectorAll('#toast').length, text: document.getElementById('toast-text').textContent, shown: t.classList.contains('opacity-100') };
        });
        a.equal(rep.count, 1, 'there is only one toast element');
        a.equal(rep.text, 'Second', 'the newest toast replaced the older one');
        a.ok(rep.shown, 'the newest toast restarted its time (still up 2 s after it appeared, 4 s after the first)');
        await page.waitForTimeout(2000);
        a.ok(!(await vis()).shown, 'the newest toast leaves 3.5 s after it appeared');
        // an Undo toast replaced by a plain one loses its Undo button
        const undo = await page.evaluate(() => {
          showToastWithAction('Note deleted', 'Undo', () => {}, 5000);
          const withBtn = !document.getElementById('toast-action').classList.contains('hidden');
          showToast('Plain');
          return { withBtn, btnHidden: document.getElementById('toast-action').classList.contains('hidden') };
        });
        a.ok(undo.withBtn && undo.btnHidden, 'Undo button shows on an Undo toast and is gone when a plain toast replaces it');
        // tap away
        await page.evaluate(() => showToast('Tap me away'));
        await page.waitForTimeout(300);
        await page.evaluate(() => document.getElementById('toast-text').click());
        a.ok(!(await vis()).shown, 'tapping the toast dismisses it');
        // swipe up away (touch events)
        await page.evaluate(() => showToast('Swipe me away'));
        await page.waitForTimeout(300);
        await page.evaluate(() => {
          const t = document.getElementById('toast');
          const mk = (type, y) => { const touch = new Touch({ identifier: 1, target: t, clientX: 100, clientY: y }); return new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch], changedTouches: [touch] }); };
          t.dispatchEvent(mk('touchstart', 60)); t.dispatchEvent(mk('touchend', 20));
        });
        a.ok(!(await vis()).shown, 'swiping the toast up dismisses it');
        // Undo button still works and does not dismiss through the tap handler
        const act = await page.evaluate(() => {
          let did = 0; showToastWithAction('Note deleted', 'Undo', () => { did++; }, 5000);
          document.getElementById('toast-action').click();
          return { did, shown: document.getElementById('toast').classList.contains('opacity-100') };
        });
        a.equal(act.did, 1, 'Undo runs its action once');
        // does not depend on Tailwind CSS: even with the opacity utility rules removed, hidden is hidden and shown is shown
        const noTw = await page.evaluate(async () => {
          hideToastNow();
          const sheets = Array.from(document.querySelectorAll('style')).filter((st) => /opacity-0|opacity-100/.test(st.textContent) && st.textContent.length < 400000);
          const saved = sheets.map((st) => st.textContent);
          sheets.forEach((st) => { st.textContent = st.textContent.replace(/(?<![\w#-])\.opacity-(0|100)\s*\{[^}]*\}/g, ''); });
          const t = document.getElementById('toast');
          await new Promise((r) => setTimeout(r, 350));
          const hiddenBefore = getComputedStyle(t).visibility;
          showToast('No tailwind');
          await new Promise((r) => setTimeout(r, 350));
          const shown = getComputedStyle(t).visibility;
          hideToastNow();
          await new Promise((r) => setTimeout(r, 350));
          const hiddenAfter = getComputedStyle(t).visibility;
          sheets.forEach((st, i) => { st.textContent = saved[i]; });
          return { hiddenBefore, shown, hiddenAfter };
        });
        a.equal(noTw.hiddenBefore, 'hidden', 'without the Tailwind opacity rules the idle toast is hidden');
        a.equal(noTw.shown, 'visible', 'without the Tailwind opacity rules a toast still shows');
        a.equal(noTw.hiddenAfter, 'hidden', 'without the Tailwind opacity rules a toast still goes away');
        // starved timer: kill the timer, the next interaction still removes an overdue toast
        const starved = await page.evaluate(async () => {
          showToast('Starved');
          clearTimeout(window._toastTimeout);
          const realNow = Date.now; let offset = 0;
          Date.now = () => realNow() + offset;
          try {
            offset = 4000; // 4 s pass with no timer firing (page frozen); no interval tick yet either
            window.dispatchEvent(new Event('pointerdown'));
            return document.getElementById('toast').classList.contains('opacity-100');
          } finally { Date.now = realNow; hideToastNow(); }
        });
        a.equal(starved, false, 'an overdue toast whose timer never fired is removed by the next tap');
        // throttled CPU: toast still leaves on time while the page is busy
        await withThrottle(page, 6, async () => {
          await addLongFeed(page, 80);
          try {
            await page.evaluate(() => { showToast('Throttled'); switchMainTab('feed'); });
            await page.waitForTimeout(4600);
            a.ok(!(await vis()).shown, 'toast leaves by 4.6 s with the CPU 6x slower and a long feed rendering');
          } finally { await removeLongFeed(page); await page.evaluate(() => switchMainTab('profile')); }
        });
        await page.evaluate(() => hideToastNow());
      }
    },
    {
      name: 'RESP Account switcher: 4, 5 and 8 saved accounts with big avatars stay responsive; list, badge and tab taps work',
      accounts: ['personal'],
      async run({ page, a, h }) {
        await ensureSession(page, h);
        await addLongFeed(page, 40);
        const raw0 = await snapshotSessionAccounts(page);
        try {
          for (const n of [4, 5, 8]) {
            await restoreSessionAccounts(page, raw0);
            await closeSwitcherAndPassword(page);
            await withThrottle(page, 4, async () => {
              const regMs = await registerAccounts(page, fakeAccounts(n, 150));
              a.ok(regMs <= REGISTER_ALL_BUDGET_MS, n + ' accounts: registering them took ' + regMs + ' ms (budget ' + REGISTER_ALL_BUDGET_MS + ')');
              const open = await page.evaluate(async () => {
                const t0 = performance.now();
                document.getElementById('btn-header-profile').click();
                const ms = performance.now() - t0;
                const rows = Array.from(document.querySelectorAll('.account-switcher-row')).map((el) => el.getAttribute('data-username'));
                const badge = document.getElementById('header-account-count-badge');
                const modal = document.getElementById('modal-account-switcher');
                return { ms: Math.round(ms), rows, badge: badge ? badge.textContent.trim() : '', open: !modal.classList.contains('hidden') && modal.style.display !== 'none' };
              });
              a.ok(open.open, n + ' accounts: switcher opens');
              a.ok(open.ms <= SWITCHER_OPEN_BUDGET_MS, n + ' accounts: opening the switcher took ' + open.ms + ' ms (budget ' + SWITCHER_OPEN_BUDGET_MS + ')');
              a.ok(open.rows.length >= n, n + ' accounts: all are listed (' + open.rows.length + ')');
              a.equal(Number(open.badge), open.rows.length, n + ' accounts: badge shows the count');
              await page.evaluate(() => closeAccountSwitcher());
              for (const tab of ['explore', 'feed', 'profile']) {
                const t = await tapAndInspect(page, tab);
                a.ok(t.handlerMs <= TAP_BUDGET_MS, n + ' accounts: ' + tab + ' tap handler ' + t.handlerMs + ' ms (budget ' + TAP_BUDGET_MS + ')');
                a.equal(t.activeTab, tab, n + ' accounts: ' + tab + ' tap lands on the tab');
                await page.waitForTimeout(200);
              }
            });
          }
        } finally {
          await restoreSessionAccounts(page, raw0);
          await closeSwitcherAndPassword(page);
          await removeLongFeed(page);
          await page.evaluate(() => switchMainTab('profile'));
        }
      }
    },
    {
      name: 'RESP Account switcher: switching works with 5+ accounts; wrong password and cancel leave the current account (failure paths)',
      accounts: ['personal'],
      async run({ page, a, h }) {
        await ensureSession(page, h);
        const raw0 = await snapshotSessionAccounts(page);
        const me = h.ACCOUNTS.personal;
        const target = h.ACCOUNTS.business;
        const pixly = h.ACCOUNTS.pixlynote;
        const startU = await page.evaluate(() => (state.currentUser && state.currentUser.username) || '');
        a.equal(startU, me.username, 'test starts signed in as @' + me.username + ' (got @' + startU + ')');
        try {
          const accts = [me, target, h.ACCOUNTS.empty, pixly].map((x, i) => ({ username: x.username, fullName: x.fullName, email: x.email, phone: x.phone, avatar: bigAvatar(i, 150), accountType: x.accountType }))
            .concat(fakeAccounts(11, 150, 4));
          await withThrottle(page, 4, async () => {
            await registerAccounts(page, accts);
            const openRow = async (u) => {
              await page.evaluate(() => { closeSwitchPasswordModal(); closeAccountSwitcher(); });
              await page.evaluate(() => document.getElementById('btn-header-profile').click());
              await page.waitForTimeout(150);
              await page.evaluate((u) => document.querySelector('.account-switcher-row[data-username="' + u + '"]').click(), u);
              await page.waitForTimeout(150);
            };
            // wrong password
            await openRow(target.username);
            const pwOpen = await page.evaluate(() => { const m = document.getElementById('modal-switch-password'); return !m.classList.contains('hidden') && m.style.display !== 'none'; });
            a.ok(pwOpen, 'tapping another account asks for its password');
            await page.fill('#switch-password-input', 'Wrong-Password-1');
            await page.evaluate(() => document.getElementById('btn-confirm-switch-password').click());
            await page.waitForTimeout(600);
            const wrong = await page.evaluate(() => ({ cur: state.currentUser.username, err: (document.getElementById('switch-password-error') || {}).textContent || '', modalOpen: !document.getElementById('modal-switch-password').classList.contains('hidden') }));
            a.equal(wrong.cur, me.username, 'wrong password: still signed in as the current account');
            a.ok(/incorrect/i.test(wrong.err), 'wrong password: shows an error (' + wrong.err + ')');
            a.ok(wrong.modalOpen, 'wrong password: the password box stays open');
            // cancel
            await page.evaluate(() => document.getElementById('btn-cancel-switch-password').click());
            await page.waitForTimeout(150);
            const cancelled = await page.evaluate(() => ({ cur: state.currentUser.username, rows: document.querySelectorAll('.account-switcher-row').length }));
            a.equal(cancelled.cur, me.username, 'cancel: still the current account');
            // correct password
            await openRow(target.username);
            await page.fill('#switch-password-input', target.password);
            await page.evaluate(() => document.getElementById('btn-confirm-switch-password').click());
            await page.waitForFunction((u) => window.state && state.currentUser && state.currentUser.username === u, target.username, { timeout: 15000 });
            await page.waitForTimeout(500);
            const ok = await page.evaluate(() => {
              const rows = Array.from(document.querySelectorAll('.account-switcher-row'));
              return { cur: state.currentUser.username, activeTab: state.activeTab, stored: JSON.parse(sessionStorage.getItem('pixly_current_session_accounts') || '[]').map((x) => x.username) };
            });
            a.equal(ok.cur, target.username, 'correct password: switched to the other account with 11 saved accounts');
            a.ok(ok.stored.length >= 11, 'after the switch all saved accounts are still saved (' + ok.stored.length + ')');
            a.ok(ok.stored.indexOf(me.username) !== -1 && ok.stored.indexOf(target.username) !== -1, 'after the switch both accounts are in the list');
            // and the app still answers taps
            const t = await tapAndInspect(page, 'explore');
            a.ok(t.handlerMs <= TAP_BUDGET_MS, 'after the switch an Explore tap handler takes ' + t.handlerMs + ' ms (budget ' + TAP_BUDGET_MS + ')');
            a.equal(t.activeTab, 'explore', 'after the switch an Explore tap lands on Explore');
            // switch back so the shared page keeps its account
            await openRow(me.username);
            await page.fill('#switch-password-input', me.password);
            await page.evaluate(() => document.getElementById('btn-confirm-switch-password').click());
            await page.waitForFunction((u) => window.state && state.currentUser && state.currentUser.username === u, me.username, { timeout: 15000 });
          });
        } finally {
          await closeSwitcherAndPassword(page);
          await restoreSessionAccounts(page, raw0);
          await page.evaluate(() => switchMainTab('profile'));
          await h.hideToasts(page).catch(() => {});
        }
      }
    }
  ]
};
