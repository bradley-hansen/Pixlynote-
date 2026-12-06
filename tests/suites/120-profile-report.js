'use strict';

/**
 * Report on another user's profile, from the "..." menu to the right of Message,
 * as the last item. Destination is the existing Worker /support/feedback path
 * (category "safety") which emails support@pixlynote.com, then the mailto fallback.
 * The live Worker was missing this route as of 2026-12-06; see tools/support-feedback/SHIP.md.
 */

const path = require('path');
const SUPPORT = 'support@pixlynote.com';
const TARGET = 'rpt_ria';
const SHOTS = path.resolve(__dirname, '..', '..', '..', 'profile-report-notes');

const COVERS = [
  'el:#btn-menu-report',
  'el:#form-report-profile',
  'form:#form-report-profile:submit',
  'el:#report-profile-reason',
  'el:#report-profile-details',
  'el:#report-profile-mailto-link',
  'el:#btn-report-close',
  'el:#btn-report-cancel',
  'el:#btn-report-send',
  'handler:closeReportProfileModal',
  'handler:submitProfileReport',
  'listener:#btn-menu-report:click'
];

async function fresh(page, h, account) {
  const port = Number(new URL(page.url()).port);
  await page.setViewportSize({ width: 390, height: 844 });
  await h.loadApp(page, { port });
  await h.loginAs(page, account);
  return port;
}

async function reset(page, h, account, port) {
  await page.unroute('**/support/feedback').catch(() => {});
  await page.setViewportSize({ width: 390, height: 844 });
  await h.loadApp(page, { port });
  await h.loginAs(page, account);
}

const txt = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
}, sel);

const vis = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return false;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
}, sel);

async function openMoreMenu(page) {
  await page.evaluate((u) => { viewUserProfile(u); }, TARGET);
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    const m = document.getElementById('menu-user-profile-more');
    if (m) m.classList.add('hidden');
  });
  await page.click('#btn-user-profile-more');
  await page.waitForTimeout(80);
}

async function menuItems(page) {
  return page.evaluate(() => {
    const m = document.getElementById('menu-user-profile-more');
    if (!m) return [];
    return Array.from(m.querySelectorAll('[role="menuitem"]')).map((el) => ({
      id: el.id,
      text: (el.textContent || '').replace(/\s+/g, ' ').trim()
    }));
  });
}

async function captureToasts(page) {
  await page.evaluate(() => {
    window.__rptToasts = [];
    const orig = window.showToast;
    window.__rptToastOrig = orig;
    window.showToast = function (m) {
      window.__rptToasts.push(String(m || ''));
      try { return orig && orig.apply(this, arguments); } catch (e) {}
    };
    try { showToast = window.showToast; } catch (e) {}
  });
}

async function toasts(page) {
  return page.evaluate(() => (window.__rptToasts || []).slice());
}

async function shot(page, name) {
  try {
    const fs = require('fs');
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, name), fullPage: false });
  } catch (e) {}
}

async function openAndroidPage(page, h, account) {
  const p2 = await page.context().newPage();
  p2._errors = [];
  p2.on('pageerror', (err) => p2._errors.push(String(err)));
  await p2.addInitScript(() => {
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      isPluginAvailable: () => true,
      Plugins: {}
    };
  });
  const port = Number(new URL(page.url()).port);
  await p2.setViewportSize({ width: 390, height: 844 });
  await h.loadApp(p2, { port });
  await h.loginAs(p2, account);
  await p2.evaluate(() => {
    try { localStorage.setItem('pixly_push_ask', JSON.stringify({ n: 3, at: Date.now(), choice: 'later' })); } catch (e) {}
    const card = document.getElementById('pixly-native-push-ask');
    if (card) { card.classList.add('hidden'); card.style.display = 'none'; }
  });
  return p2;
}

async function runSuccessPath(page, h, a, account, label) {
  let captured = null;
  await page.route('**/support/feedback', async (route) => {
    captured = JSON.parse(route.request().postData() || '{}');
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await captureToasts(page);
  await openMoreMenu(page);
  a.ok(await vis(page, '#btn-menu-report'), label + ': Report is visible in the ... menu');
  const items = await menuItems(page);
  a.ok(items.length >= 1 && items[items.length - 1].id === 'btn-menu-report' && items[items.length - 1].text === 'Report',
    label + ': Report is the last ... menu item: ' + JSON.stringify(items));
  await shot(page, label.replace(/\s+/g, '-').toLowerCase() + '-menu.png');
  await page.click('#btn-menu-report');
  await page.waitForTimeout(80);
  a.ok(await vis(page, '#modal-report-profile'), label + ': report modal opens');
  a.ok((await txt(page, '#report-profile-context')).includes('@' + TARGET), label + ': modal names the account');
  await shot(page, label.replace(/\s+/g, '-').toLowerCase() + '-modal.png');
  const empty = await page.evaluate(() => submitProfileReport());
  a.ok(empty && empty.ok === false && empty.reason === 'no_reason', label + ': send without a reason is rejected');
  a.equal(captured, null, label + ': no Worker request when reason is missing');
  a.ok((await txt(page, '#report-profile-status')).includes('Please choose a reason'), label + ': asks for a reason');
  await page.selectOption('#report-profile-reason', 'spam');
  await page.fill('#report-profile-details', 'This account is posting junk.');
  await page.click('#btn-report-send');
  await page.waitForTimeout(400);
  const msgs = await toasts(page);
  a.ok(msgs.some((m) => m.includes('We received your report of @' + TARGET)), label + ': success toast: ' + JSON.stringify(msgs));
  a.ok(!(await vis(page, '#modal-report-profile')), label + ': modal closes after a successful send');
  a.ok(captured && captured.to === SUPPORT && captured.category === 'safety', label + ': Worker payload category/to: ' + JSON.stringify(captured));
  a.ok(captured.username === account.username.toLowerCase(), label + ': reporter is the signed-in user');
  a.ok(captured.postAuthor === TARGET, label + ': reported username is in postAuthor');
  a.ok(typeof captured.url === 'string' && captured.url.indexOf('/@' + TARGET) !== -1, label + ': profile URL in payload: ' + captured.url);
  a.ok(String(captured.message).includes('Profile report: @' + TARGET) && String(captured.message).includes('Reason: Spam') && String(captured.message).includes('This account is posting junk.'),
    label + ': message names the profile, reason, and details: ' + captured.message);
  a.ok(!captured.askGrokbot, label + ': reports do not ask Grokbot');
}

async function runFailurePath(page, h, a, account, label) {
  await page.unroute('**/support/feedback').catch(() => {});
  await page.route('**/support/feedback', (route) => route.fulfill({
    status: 500,
    contentType: 'application/json',
    body: JSON.stringify({ ok: false, error: 'send_failed' })
  }));
  await page.evaluate(() => {
    window.__mailto = [];
    window.__pixlyOpenMailto = (href) => window.__mailto.push(href);
  });
  await openMoreMenu(page);
  await page.click('#btn-menu-report');
  await page.waitForTimeout(80);
  await page.selectOption('#report-profile-reason', 'harassment');
  const r = await page.evaluate(() => submitProfileReport());
  a.ok(r && r.ok === true && r.via === 'mailto', label + ': failure returns mailto fallback: ' + JSON.stringify(r));
  const mt = await page.evaluate(() => (window.__mailto || []).slice());
  a.equal(mt.length, 1, label + ': opens the email app once');
  a.ok(mt[0].startsWith('mailto:' + SUPPORT), label + ': mailto goes to support@: ' + mt[0].slice(0, 120));
  const body = decodeURIComponent(mt[0]);
  a.ok(body.includes('Profile report: @' + TARGET) && body.includes('Harassment or hate'), label + ': mailto body has the report: ' + body.slice(0, 240));
  a.ok(await vis(page, '#modal-report-profile'), label + ': modal stays open so the person can use the email link');
  a.ok(await vis(page, '#report-profile-mailto-link'), label + ': Email support@ link is shown');
  const status = await txt(page, '#report-profile-status');
  a.ok(status.includes(SUPPORT), label + ': status names support@: ' + status);
}

module.exports = {
  name: 'Profile report',
  tests: [
    {
      name: 'Profile report: Report is the last ... menu item; Worker success path sends a safety report to support@',
      accounts: ['personal', 'business'],
      covers: COVERS,
      async run({ page, h, a, account }) {
        const port = await fresh(page, h, account);
        try {
          await runSuccessPath(page, h, a, account, 'web ' + account.username);
        } finally {
          await reset(page, h, account, port);
        }
      }
    },
    {
      name: 'Profile report: when the Worker fails, the mailto fallback opens to support@pixlynote.com',
      accounts: ['personal'],
      covers: ['el:#report-profile-mailto-link', 'handler:submitProfileReport'],
      async run({ page, h, a, account }) {
        const port = await fresh(page, h, account);
        try {
          await runFailurePath(page, h, a, account, 'web fail');
        } finally {
          await reset(page, h, account, port);
        }
      }
    },
    {
      name: 'Profile report: Cancel and self-report do not send anything; Escape closes the modal',
      accounts: ['personal'],
      covers: ['el:#btn-report-cancel', 'el:#btn-report-close', 'handler:closeReportProfileModal'],
      async run({ page, h, a, account }) {
        const port = await fresh(page, h, account);
        try {
          let hits = 0;
          await page.route('**/support/feedback', async (route) => {
            hits += 1;
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
          });
          await captureToasts(page);
          await openMoreMenu(page);
          await page.click('#btn-menu-report');
          await page.waitForTimeout(80);
          await page.selectOption('#report-profile-reason', 'other');
          await page.click('#btn-report-cancel');
          await page.waitForTimeout(80);
          a.ok(!(await vis(page, '#modal-report-profile')), 'Cancel closes the modal');
          a.equal(hits, 0, 'Cancel does not call the Worker');
          await openMoreMenu(page);
          await page.click('#btn-menu-report');
          await page.waitForTimeout(80);
          await page.keyboard.press('Escape');
          await page.waitForTimeout(80);
          a.ok(!(await vis(page, '#modal-report-profile')), 'Escape closes the modal');
          const me = account.username.toLowerCase();
          const self = await page.evaluate((u) => openReportProfileModal(u), me);
          a.equal(self, false, 'openReportProfileModal refuses the signed-in account');
          a.ok(!(await vis(page, '#modal-report-profile')), 'self-report modal does not open');
          const msgs = await toasts(page);
          a.ok(msgs.some((m) => /cannot report your own account/i.test(m)), 'self-report toast: ' + JSON.stringify(msgs));
          a.equal(hits, 0, 'self-report does not call the Worker');
        } finally {
          await reset(page, h, account, port);
        }
      }
    },
    {
      name: 'Android app Profile report: success and Worker-failure mailto fallback',
      accounts: ['personal'],
      covers: ['el:#btn-menu-report', 'handler:submitProfileReport'],
      async run({ page, h, a, account }) {
        const p2 = await openAndroidPage(page, h, account);
        try {
          a.ok(await p2.evaluate(() => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())), 'Capacitor is present');
          a.ok(await p2.evaluate(() => document.documentElement.classList.contains('pixly-android-app') || (window.Capacitor && window.Capacitor.getPlatform && window.Capacitor.getPlatform() === 'android')),
            'running as the Android app');
          await runSuccessPath(p2, h, a, account, 'android');
          await runFailurePath(p2, h, a, account, 'android fail');
          a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
        } finally {
          await p2.unroute('**/support/feedback').catch(() => {});
          await p2.close();
        }
      }
    }
  ]
};
