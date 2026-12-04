'use strict';

/**
 * 3-year inactivity disable (to-do #14, Bradley Nov 28-29, 2026). App side:
 *  - The nightly worker sweep (tools/inactivity/sweep.js, unit tests in tests/worker/inactivity-sweep.test.js) disables
 *    with users/{u} { deactivated: true, deactivationReason: 'inactivity' } and no deletion date.
 *  - A real sign-in restores it, only after that sign-in's lastLoginAt was saved; success is shown only after the write;
 *    a failed lastLoginAt or restore write says so and leaves the account disabled.
 *  - Terms holds and active accounts are untouched; the admin Deactivated list shows inactivity disables without a
 *    deletion date and never purges them client-side.
 *  - Account standing card: disabled (inactivity), recent login active, missing lastLoginAt NOT disabled.
 * Mock Firestore only (installed and removed in try/finally); never touches production.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const DAY = 24 * 60 * 60 * 1000;
const YEAR4_AGO = () => Date.now() - 4 * 366 * DAY;
const TEXT = (page, sel) => page.evaluate((sel) => { const el = document.querySelector(sel); return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : ''; }, sel);
const mockDoc = (page, p) => page.evaluate((p) => JSON.parse(JSON.stringify((window.__pfs && window.__pfs.docs[p]) || null)), p);
async function waitFor(page, fn, arg, ms) {
  try { await page.waitForFunction(fn, arg, { timeout: ms || 8000 }); return true; } catch (e) { return false; }
}
function login(page, account, opts) {
  return page.evaluate(({ a, opts }) => {
    performLogin(a.username, a.fullName, a.email, null, a.phone, a.accountType, null, opts || null);
  }, { a: account, opts: opts || null });
}
const held = (u, extra) => Object.assign({ username: u, accountType: 'personal', tosAcceptedAt: 1764000000000, tosVersion: '2026-11-28',
  deactivated: true, deactivatedAt: Date.now() - 2 * DAY, deactivationReason: 'inactivity', scheduledDeletionAt: null }, extra || {});

async function prep(page, account, seed) {
  await page.evaluate(() => {
    try { window.pixlyTos.hideHold(); } catch (e) {}
    try { window.pixlyTos.hide(); } catch (e) {}
  });
  // The page is shared across suites: make sure an earlier test's recordLastLoginAt stub did not leak in.
  const real = await page.evaluate(() => typeof window.recordLastLoginAt === 'function' && /LAST_LOGIN_THROTTLE_MS/.test(String(window.recordLastLoginAt)));
  if (!real) throw new Error('recordLastLoginAt is stubbed by an earlier test (leaked); suite 86 needs the real one');
  await page.evaluate(installPixlyMockFirestore, seed);
  await page.evaluate((u) => {
    localStorage.setItem('pixly_tos_consent_' + u, JSON.stringify({ tosAcceptedAt: 1764000000000, tosVersion: '2026-11-28' }));
    localStorage.setItem('pixly_age_confirm_' + u, JSON.stringify({ confirmedAt: 1764000000000, kind: '13+', version: '13+' }));
    window._pixlyLastLoginWrite = {};
    window.__t86toasts = [];
    if (!window.__t86origToast) window.__t86origToast = window.showToast;
    const orig = window.__t86origToast;
    window.showToast = function (m) { window.__t86toasts.push(String(m || '')); try { return orig.apply(this, arguments); } catch (e) {} };
    try { showToast = window.showToast; } catch (e) {}
  }, account.username);
}
const toasts = (page) => page.evaluate(() => (window.__t86toasts || []).slice());

async function cleanup(page, h, account) {
  await page.evaluate((u) => {
    try { window.pixlyTos.hideHold(); } catch (e) {}
    try { if (window.__t86origToast) { window.showToast = window.__t86origToast; try { showToast = window.__t86origToast; } catch (e) {} } } catch (e) {}
    try { const map = JSON.parse(localStorage.getItem('pixly_deactivated_accounts') || '{}'); delete map[u]; localStorage.setItem('pixly_deactivated_accounts', JSON.stringify(map)); } catch (e) {}
    try { closeAccountCenterModal(); } catch (e) {}
  }, account.username);
  await page.evaluate(uninstallPixlyMockFirestore);
  await page.setViewportSize({ width: 390, height: 844 });
  if (h && h.loginAs) { try { await h.loginAs(page, account); await h.installAppStubs(page); } catch (e) {} }
}

// Refuse writes to one path (like the database refusing them) while everything else works.
async function refuse(page, re) {
  await page.evaluate((re) => {
    const fb = window.firebase; const rx = new RegExp(re); const orig = fb.setDoc;
    fb.setDoc = function (r) { if (r && rx.test(r.path)) { const e = new Error('Missing or insufficient permissions.'); e.code = 'permission-denied'; return Promise.reject(e); } return orig.apply(this, arguments); };
  }, re);
}

module.exports = {
  name: 'Inactivity disable (3 years without a login)',
  tests: [
    {
      name: 'Inactivity: signing in saves lastLoginAt first, then lifts the inactivity disable and says so (all account types)',
      accounts: ['personal', 'business', 'empty', 'pixlynote'],
      covers: ['handler:restoreInactivityHoldAfterLogin', 'handler:recordLastLoginAt'],
      async run(ctx) {
        const { page, a, account, h } = ctx;
        const u = account.username;
        try {
          const old = YEAR4_AGO();
          await prep(page, account, { ['users/' + u]: held(u, { accountType: account.accountType || 'personal' }), ['users/' + u + '/private/account']: { lastLoginAt: old } });
          const t0 = Date.now();
          await login(page, account);
          a.ok(await waitFor(page, (u) => (window.__pfs.docs['users/' + u] || {}).deactivated === false, u), 'Cloud doc reactivated');
          const d = await mockDoc(page, 'users/' + u);
          a.ok(d.deactivationReason === null && d.deactivatedAt === null && d.scheduledDeletionAt === null, 'Disable fields cleared: ' + JSON.stringify(d));
          a.ok(d.tosAcceptedAt === 1764000000000, 'Other fields kept');
          const priv = await mockDoc(page, 'users/' + u + '/private/account');
          a.ok(priv.lastLoginAt >= t0, 'This sign-in recorded lastLoginAt');
          const order = await page.evaluate((u) => window.__pfs.writes.map((w) => w.path).filter((p) => p === 'users/' + u + '/private/account' || p === 'users/' + u), u);
          const iLast = order.indexOf('users/' + u + '/private/account');
          const iRestore = await page.evaluate((u) => window.__pfs.writes.findIndex((w) => w.path === 'users/' + u && w.data && w.data.deactivated === false && w.data.deactivationReason === null), u);
          const iLastAbs = await page.evaluate((u) => window.__pfs.writes.findIndex((w) => w.path === 'users/' + u + '/private/account'), u);
          a.ok(iLast >= 0 && iRestore > iLastAbs, 'lastLoginAt saved before the restore write: ' + JSON.stringify(order));
          a.ok(await waitFor(page, () => (window.__t86toasts || []).some((m) => /is active again/.test(m))), 'Says it is active again');
          a.ok((await toasts(page)).some((m) => m === 'Welcome back, @' + u + '! Your account was disabled after 3 years without a login and is active again.'), 'Exact message');
          a.ok(!(await page.evaluate(() => !!(window.pixlyTos && window.pixlyTos.isHoldOpen && window.pixlyTos.isHoldOpen()))), 'No Terms hold screen');
        } finally { await cleanup(page, h, account); }
      }
    },
    {
      name: 'Inactivity FAIL SAFE: a refused restore write says Couldn\'t reactivate, never "active again", and the account stays disabled',
      accounts: ['personal'],
      covers: ['handler:restoreInactivityHoldAfterLogin'],
      async run(ctx) {
        const { page, a, account, h } = ctx;
        const u = account.username;
        try {
          await prep(page, account, { ['users/' + u]: held(u), ['users/' + u + '/private/account']: { lastLoginAt: YEAR4_AGO() } });
          await refuse(page, '^users/' + u + '$');
          await login(page, account);
          a.ok(await waitFor(page, () => (window.__t86toasts || []).some((m) => /Couldn't reactivate/.test(m))), 'Error message: ' + JSON.stringify(await toasts(page)));
          a.ok(!(await toasts(page)).some((m) => /active again/.test(m)), 'Never says active again');
          const d = await mockDoc(page, 'users/' + u);
          a.ok(d.deactivated === true && d.deactivationReason === 'inactivity', 'Still disabled in the cloud');
          a.ok(((await mockDoc(page, 'users/' + u + '/private/account')) || {}).lastLoginAt > Date.now() - 60000, 'lastLoginAt was still saved (the nightly sweep restores it next)');
        } finally { await cleanup(page, h, account); }
      }
    },
    {
      name: 'Inactivity FAIL SAFE: when lastLoginAt cannot be saved the hold is not lifted (the sweep would disable it again) and the error shows',
      accounts: ['personal'],
      covers: ['handler:restoreInactivityHoldAfterLogin'],
      async run(ctx) {
        const { page, a, account, h } = ctx;
        const u = account.username;
        try {
          await prep(page, account, { ['users/' + u]: held(u), ['users/' + u + '/private/account']: { lastLoginAt: 123456789 } });
          await refuse(page, '^users/' + u + '/private/account$');
          await login(page, account);
          a.ok(await waitFor(page, () => (window.__t86toasts || []).some((m) => /Couldn't reactivate/.test(m)), null, 12000), 'Error message after the lastLoginAt retry: ' + JSON.stringify(await toasts(page)));
          const d = await mockDoc(page, 'users/' + u);
          a.ok(d.deactivated === true && d.deactivationReason === 'inactivity', 'Still disabled');
          a.ok(!(await page.evaluate((u) => window.__pfs.writes.some((w) => w.path === 'users/' + u && w.data && w.data.deactivated === false), u)), 'No restore write');
          a.ok(!(await toasts(page)).some((m) => /active again/.test(m)), 'Never says active again');
        } finally { await cleanup(page, h, account); }
      }
    },
    {
      name: 'Inactivity FAIL SAFE: a lastLoginAt save that reports success but stored nothing new, or a failed read-back, never lifts the hold or says active again',
      accounts: ['personal'],
      covers: ['handler:restoreInactivityHoldAfterLogin'],
      async run(ctx) {
        const { page, a, account, h } = ctx;
        const u = account.username;
        const old = YEAR4_AGO();
        const noRestore = async (label) => {
          a.ok(await waitFor(page, () => (window.__t86toasts || []).some((m) => /Couldn't reactivate/.test(m)), null, 8000), label + ': error message: ' + JSON.stringify(await toasts(page)));
          const d = await mockDoc(page, 'users/' + u);
          a.ok(d.deactivated === true && d.deactivationReason === 'inactivity', label + ': still disabled');
          a.ok(!(await page.evaluate((u) => window.__pfs.writes.some((w) => w.path === 'users/' + u && w.data && w.data.deactivated === false), u)), label + ': no restore write');
          a.ok(!(await toasts(page)).some((m) => /active again/.test(m)), label + ': never says active again');
        };
        try {
          // 1. recordLastLoginAt claims success but nothing was written (stored value is still 4 years old).
          await prep(page, account, { ['users/' + u]: held(u), ['users/' + u + '/private/account']: { lastLoginAt: old } });
          await page.evaluate(() => { window.__t86realRecord = window.recordLastLoginAt; window.recordLastLoginAt = () => Promise.resolve(true); });
          await login(page, account);
          await noRestore('Claimed save');
          a.equal((await mockDoc(page, 'users/' + u + '/private/account')).lastLoginAt, old, 'Stored lastLoginAt unchanged');
          await page.evaluate(() => { window.recordLastLoginAt = window.__t86realRecord; });
          await cleanup(page, h, account);
          // 2. lastLoginAt saves, but reading it back fails.
          await prep(page, account, { ['users/' + u]: held(u), ['users/' + u + '/private/account']: { lastLoginAt: old } });
          await page.evaluate((u) => {
            const fb = window.firebase; const orig = fb.getDoc;
            fb.getDoc = function (r) { if (r && r.path === 'users/' + u + '/private/account') { const e = new Error('unavailable'); e.code = 'unavailable'; return Promise.reject(e); } return orig.apply(this, arguments); };
          }, u);
          const t0 = Date.now();
          await login(page, account);
          await noRestore('Failed read-back');
          a.ok((await mockDoc(page, 'users/' + u + '/private/account')).lastLoginAt >= t0, 'lastLoginAt itself was saved');
        } finally {
          await page.evaluate(() => { if (window.__t86realRecord) { window.recordLastLoginAt = window.__t86realRecord; delete window.__t86realRecord; } });
          await cleanup(page, h, account);
        }
      }
    },
    {
      name: 'Inactivity: an active account and an account with no lastLoginAt are never touched; a Terms hold and a self-deactivation keep their own flows',
      accounts: ['personal'],
      covers: ['handler:restoreInactivityHoldAfterLogin'],
      async run(ctx) {
        const { page, a, account, h } = ctx;
        const u = account.username;
        const restoreWrites = () => page.evaluate((u) => window.__pfs.writes.filter((w) => w.path === 'users/' + u && w.data && 'deactivationReason' in w.data).length, u);
        try {
          // Active, no private doc at all (lastLoginAt missing): stays active, nothing disables it.
          await prep(page, account, { ['users/' + u]: { username: u, accountType: 'personal', tosAcceptedAt: 1764000000000 } });
          await login(page, account);
          await page.waitForTimeout(800);
          a.equal(await restoreWrites(), 0, 'Active account: no deactivation fields written');
          a.ok((await mockDoc(page, 'users/' + u)).deactivated !== true, 'Active account stays active');
          a.equal(await page.evaluate((u) => restoreInactivityHoldAfterLogin(u, true), u), 'none', 'Nothing to restore');
          // Terms hold: the inactivity restore never lifts it.
          await prep(page, account, { ['users/' + u]: held(u, { deactivationReason: 'terms', termsDisabledAt: Date.now() - DAY, scheduledDeletionAt: Date.now() + 29 * DAY }) });
          await page.evaluate((u) => localStorage.removeItem('pixly_tos_consent_' + u), u);
          await login(page, account);
          await page.waitForTimeout(800);
          a.equal(await restoreWrites(), 0, 'Terms hold not lifted by the inactivity restore');
          a.equal((await mockDoc(page, 'users/' + u)).deactivationReason, 'terms', 'Terms hold stays');
          await page.evaluate(() => { try { window.pixlyTos.hideHold(); } catch (e) {} });
          // Self-deactivation (with a local record): still auto-reactivates at sign-in as before.
          const now = Date.now();
          const rec = { username: u, deactivated: true, deactivatedAt: now - DAY, scheduledDeletionAt: now + 29 * DAY };
          await prep(page, account, { ['users/' + u]: Object.assign({ accountType: 'personal', tosAcceptedAt: 1764000000000 }, rec) });
          await page.evaluate(({ u, rec }) => { const m = JSON.parse(localStorage.getItem('pixly_deactivated_accounts') || '{}'); m[u] = rec; localStorage.setItem('pixly_deactivated_accounts', JSON.stringify(m)); }, { u, rec });
          await login(page, account);
          a.ok(await waitFor(page, (u) => window.__pfs.docs['users/' + u].deactivated === false, u), 'Self-deactivation still reactivates');
          // Inactivity hold with a local cached record: not cleared before lastLoginAt is saved, cleared after the restore.
          await prep(page, account, { ['users/' + u]: held(u), ['users/' + u + '/private/account']: { lastLoginAt: YEAR4_AGO() } });
          await page.evaluate((u) => { const m = JSON.parse(localStorage.getItem('pixly_deactivated_accounts') || '{}'); m[u] = { username: u, deactivated: true, deactivatedAt: Date.now() - 86400000, deactivationReason: 'inactivity' }; localStorage.setItem('pixly_deactivated_accounts', JSON.stringify(m)); }, u);
          await login(page, account);
          a.ok(await waitFor(page, (u) => window.__pfs.docs['users/' + u].deactivated === false && !getDeactivationRecord(u), u), 'Restored and the local record cleared');
        } finally { await cleanup(page, h, account); }
      }
    },
    {
      name: 'Inactivity: admin Deactivated list tags "No login for 3 years", shows no deletion date, never purges it client-side (even after 30+ days); other admin tools stay',
      accounts: ['personal'],
      covers: ['el:#drawer-pending-deactivations-list', 'el:#pending-deactivations-count'],
      async run(ctx) {
        const { page, a, account, h } = ctx;
        try {
          const now = Date.now();
          await h.loginAs(page, h.ACCOUNTS.pixlynote);
          await h.installAppStubs(page);
          await page.evaluate(installPixlyMockFirestore, {
            'users/in_idle': { username: 'in_idle', accountType: 'personal', deactivated: true, deactivationReason: 'inactivity', deactivatedAt: now - 400 * DAY, scheduledDeletionAt: null },
            'users/in_self': { username: 'in_self', accountType: 'personal', deactivated: true, deactivatedAt: now - 2 * DAY, scheduledDeletionAt: now + 28 * DAY - 60000 },
            'users/in_active': { username: 'in_active', accountType: 'personal' }
          });
          await h.openOwnerMenu(page);
          await page.evaluate(() => { window.__pixlyDeleteCalls = []; });
          await page.evaluate(async () => { await refreshPendingDeactivations(true); });
          const got = await page.evaluate(() => ({
            rows: Array.from(document.querySelectorAll('#drawer-pending-deactivations-list [data-pending-user]')).map((r) => ({
              u: r.getAttribute('data-pending-user'), reason: r.getAttribute('data-reason'),
              tag: (r.querySelector('.pending-deact-reason') || {}).textContent || '',
              countdown: (r.querySelector('.pending-deact-countdown') || {}).textContent || '',
              text: r.innerText.replace(/\s+/g, ' ')
            })),
            count: document.getElementById('pending-deactivations-count').textContent,
            calls: (window.__pixlyDeleteCalls || []).map(String),
            docIdle: !!window.__pfs.docs['users/in_idle']
          }));
          const by = Object.fromEntries(got.rows.map((r) => [r.u, r]));
          a.ok(by.in_idle && by.in_idle.tag === 'No login for 3 years' && by.in_idle.reason === 'inactivity', 'Inactivity tagged: ' + JSON.stringify(by.in_idle));
          a.ok(by.in_idle && /Not scheduled for deletion/.test(by.in_idle.text) && !/Deletes/.test(by.in_idle.text) && by.in_idle.countdown === 'Disabled', 'No deletion date or countdown: ' + (by.in_idle || {}).text);
          a.ok(!got.calls.some((c) => c.toLowerCase() === 'in_idle') && got.docIdle, 'Never purged client-side: ' + JSON.stringify(got.calls));
          a.ok(by.in_self && by.in_self.tag === 'Self-deactivated' && by.in_self.countdown === '28d left', 'Self-deactivated unchanged');
          a.ok(!by.in_active, 'Active account not listed');
          a.equal(got.count, '2', 'Count 2');
          a.ok(await page.evaluate(() => typeof refreshDrawerUserMetrics === 'function' && !!document.getElementById('drawer-pixlynote-metrics')), 'Other admin tools still present');
        } finally {
          await page.evaluate(uninstallPixlyMockFirestore);
          await h.loginAs(page, account);
          await h.installAppStubs(page);
        }
      }
    },
    {
      name: 'Inactivity: Account standing card shows disabled while held (restore failed), active after a recent login, and NOT disabled with no lastLoginAt',
      accounts: ['personal'],
      covers: ['el:#ac-standing-card'],
      async run(ctx) {
        const { page, a, account, h } = ctx;
        const u = account.username;
        const openCard = async () => {
          await page.evaluate(() => { openAccountCenterModal(); setAccountCenterView('accountInfo'); });
          await page.evaluate(() => window.pixlyStanding.refresh());
          await waitFor(page, () => document.getElementById('ac-standing-card').getAttribute('data-state') !== 'loading');
          return page.evaluate(() => document.getElementById('ac-standing-card').getAttribute('data-state'));
        };
        try {
          await page.setViewportSize({ width: 390, height: 844 });
          // Held, restore refused.
          await prep(page, account, { ['users/' + u]: held(u), ['users/' + u + '/private/account']: { lastLoginAt: YEAR4_AGO() } });
          await refuse(page, '^users/' + u + '$');
          await login(page, account);
          await waitFor(page, () => (window.__t86toasts || []).some((m) => /Couldn't reactivate/.test(m)));
          a.equal(await openCard(), 'disabled', 'Held: disabled state');
          a.equal(await TEXT(page, '#ac-standing-text'), 'Your account is deactivated and hidden from public view.', 'Held: text');
          await page.evaluate(() => { try { closeAccountCenterModal(); } catch (e) {} });
          // Restored after a real sign-in: active.
          await prep(page, account, { ['users/' + u]: held(u), ['users/' + u + '/private/account']: { lastLoginAt: YEAR4_AGO() } });
          await login(page, account);
          a.ok(await waitFor(page, (u) => window.__pfs.docs['users/' + u].deactivated === false, u), 'Restored');
          a.equal(await openCard(), 'good', 'Recent login: good standing');
          a.ok(/\d{4}/.test(await TEXT(page, '#ac-standing-last-login')) && !/Not recorded/.test(await TEXT(page, '#ac-standing-last-login')), 'Recent login time shown');
          await page.evaluate(() => { try { closeAccountCenterModal(); } catch (e) {} });
          // No lastLoginAt at all and its write fails: still active, "Not recorded yet".
          await prep(page, account, { ['users/' + u]: { username: u, accountType: 'personal', tosAcceptedAt: 1764000000000 } });
          await refuse(page, '/private/account$');
          await login(page, account);
          a.equal(await openCard(), 'good', 'Missing lastLoginAt: NOT disabled');
          a.equal(await TEXT(page, '#ac-standing-last-login'), 'Not recorded yet', 'Missing lastLoginAt shown honestly');
        } finally { await cleanup(page, h, account); }
      }
    }
  ]
};
