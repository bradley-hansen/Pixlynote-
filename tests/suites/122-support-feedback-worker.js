'use strict';
/**
 * Full Report + Submit feedback path against a LOCAL patched Worker
 * (EMAIL_MODE=test, captured mail, never production Resend / support@ inbox).
 * Cancel must send nothing. Worker failure still falls back to mailto.
 */
const path = require('path');
const hWorker = require('../helpers/support-feedback-worker');

const SUPPORT = 'support@pixlynote.com';
const GROKBOT = 'grokbot@pixlynote.com';
const TARGET = 'rpt_ria';
const SHOTS = path.resolve(__dirname, '..', '..', '..', 'support-feedback-notes');
const BASE = hWorker.liveBase();

let local = null;

async function ensureLocal() {
  if (local) return local;
  if (!BASE) throw new Error('no live Worker base (set SUPPORT_FEEDBACK_BASE)');
  const { mod } = await hWorker.loadPatchedWorker(BASE);
  const made = hWorker.makeEnv(mod);
  const srv = await hWorker.startLocalWorkerServer(mod, made.env, made.emails);
  local = { mod, env: made.env, emails: made.emails, url: srv.url, close: srv.close };
  return local;
}

async function resetLocal() {
  const L = await ensureLocal();
  const res = await fetch(L.url + '/__reset', { method: 'POST' });
  if (!res.ok) throw new Error('local worker reset failed');
  L.emails.length = 0;
}

async function getEmails() {
  const L = await ensureLocal();
  const res = await fetch(L.url + '/__emails');
  return res.json();
}

async function installProxy(page, opts) {
  const L = await ensureLocal();
  const fail = !!(opts && opts.fail);
  await page.unroute('**/support/feedback').catch(() => {});
  await page.route('**/support/feedback', async (route) => {
    const req = route.request();
    if (fail) {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: 'send_failed' })
      });
      return;
    }
    if (req.method() === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': req.headers()['origin'] || '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization'
        }
      });
      return;
    }
    const headers = Object.assign({}, req.headers(), { 'Content-Type': 'application/json' });
    const res = await fetch(L.url + '/support/feedback', {
      method: req.method(),
      headers: headers,
      body: req.method() === 'POST' ? req.postData() : undefined
    });
    const body = await res.text();
    const out = { 'content-type': res.headers.get('content-type') || 'application/json' };
    const acao = res.headers.get('access-control-allow-origin');
    if (acao) out['access-control-allow-origin'] = acao;
    await route.fulfill({ status: res.status, headers: out, body: body });
  });
}

async function fresh(page, h, account, opts) {
  const port = Number(new URL(page.url()).port);
  await page.setViewportSize({ width: 390, height: 844 });
  await h.loadApp(page, { port });
  await h.loginAs(page, account);
  await installProxy(page, opts);
  return port;
}

const vis = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return false;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
}, sel);

const txt = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
}, sel);

async function captureToasts(page) {
  await page.evaluate(() => {
    window.__rptToasts = [];
    const orig = window.showToast;
    window.showToast = function (m) {
      window.__rptToasts.push(String(m || ''));
      try { return orig && orig.apply(this, arguments); } catch (e) {}
    };
    try { showToast = window.showToast; } catch (e) {}
  });
}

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

async function shot(page, name) {
  try {
    const fs = require('fs');
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, name), fullPage: false });
  } catch (e) {}
}

module.exports = {
  name: 'Support feedback Worker (local)',
  tests: [
    {
      name: 'Local Worker: Report success emails support@ (captured, no Resend); Cancel sends nothing',
      accounts: ['personal'],
      covers: ['handler:submitProfileReport', 'el:#btn-report-cancel', 'el:#btn-report-send'],
      async run({ page, h, a, account }) {
        a.ok(BASE, 'live Worker base is present');
        const port = await fresh(page, h, account);
        try {
          await resetLocal();
          await captureToasts(page);
          await page.evaluate(() => { window.__mailto = []; window.__pixlyOpenMailto = (href) => window.__mailto.push(href); });
          await openMoreMenu(page);
          await page.click('#btn-menu-report');
          await page.waitForTimeout(80);
          await page.selectOption('#report-profile-reason', 'spam');
          await page.fill('#report-profile-details', 'Local worker success path.');
          // Cancel first: nothing should be sent
          await page.click('#btn-report-cancel');
          await page.waitForTimeout(80);
          a.ok(!(await vis(page, '#modal-report-profile')), 'Cancel closes the modal');
          a.equal((await getEmails()).length, 0, 'Cancel does not send email');
          const mt0 = await page.evaluate(() => (window.__mailto || []).slice());
          a.equal(mt0.length, 0, 'Cancel does not open mailto');

          await openMoreMenu(page);
          await page.click('#btn-menu-report');
          await page.waitForTimeout(80);
          await page.selectOption('#report-profile-reason', 'spam');
          await page.fill('#report-profile-details', 'Local worker success path.');
          await page.click('#btn-report-send');
          await page.waitForTimeout(600);
          const msgs = await page.evaluate(() => (window.__rptToasts || []).slice());
          a.ok(msgs.some((m) => m.includes('We received your report of @' + TARGET)), 'success toast: ' + JSON.stringify(msgs));
          a.ok(!(await vis(page, '#modal-report-profile')), 'modal closes after success');
          const mt = await page.evaluate(() => (window.__mailto || []).slice());
          a.equal(mt.length, 0, 'success does not open mailto');
          const sent = await getEmails();
          a.equal(sent.length, 1, 'one captured email: ' + JSON.stringify(sent));
          a.equal(JSON.stringify(sent[0].to), JSON.stringify([SUPPORT]), 'to support@ only: ' + JSON.stringify(sent[0].to));
          a.ok(sent[0].subject.includes('Pixlynote profile report'), sent[0].subject);
          a.ok(String(sent[0].html).includes('Local worker success path.') && String(sent[0].html).includes('@' + account.username.toLowerCase()), 'body has details and reporter');
          await shot(page, 'local-worker-report-success.png');
        } finally {
          await page.evaluate((p) => { /* keep page usable */ void p; }, port);
        }
      }
    },
    {
      name: 'Local Worker: Report failure falls back to mailto and sends no captured email',
      accounts: ['personal'],
      covers: ['el:#report-profile-mailto-link', 'handler:submitProfileReport'],
      async run({ page, h, a, account }) {
        await fresh(page, h, account, { fail: true });
        try {
          await resetLocal();
          await page.evaluate(() => { window.__mailto = []; window.__pixlyOpenMailto = (href) => window.__mailto.push(href); });
          await openMoreMenu(page);
          await page.click('#btn-menu-report');
          await page.waitForTimeout(80);
          await page.selectOption('#report-profile-reason', 'harassment');
          const r = await page.evaluate(() => submitProfileReport());
          a.ok(r && r.ok === true && r.via === 'mailto', 'failure returns mailto: ' + JSON.stringify(r));
          const mt = await page.evaluate(() => (window.__mailto || []).slice());
          a.equal(mt.length, 1, 'opens the email app once');
          a.ok(mt[0].startsWith('mailto:' + SUPPORT), 'mailto goes to support@');
          a.equal((await getEmails()).length, 0, 'failed path does not capture/send an email');
          a.ok(await vis(page, '#modal-report-profile'), 'modal stays open');
        } finally {
          await resetLocal();
        }
      }
    },
    {
      name: 'Local Worker: Submit feedback success emails support@; ask Grokbot also addresses grokbot@',
      accounts: ['personal'],
      covers: ['handler:submitPostFeedback', 'el:#btn-feedback-send'],
      async run({ page, h, a, account }) {
        await fresh(page, h, account);
        try {
          await resetLocal();
          await captureToasts(page);
          await page.evaluate(() => { window.__mailto = []; window.__pixlyOpenMailto = (href) => window.__mailto.push(href); });
          await page.evaluate(() => openSubmitFeedbackModal(''));
          await page.waitForTimeout(80);
          await page.fill('#feedback-message', 'Existing feedback feature against the local Worker.');
          await page.click('#btn-feedback-send');
          await page.waitForTimeout(600);
          const msgs = await page.evaluate(() => (window.__rptToasts || []).slice());
          a.ok(msgs.some((m) => /thanks.*sent to pixlynote support/i.test(m)), 'feedback toast: ' + JSON.stringify(msgs));
          a.equal((await page.evaluate(() => (window.__mailto || []).length)), 0, 'feedback success does not mailto');
          let sent = await getEmails();
          a.equal(sent.length, 1, 'one feedback email');
          a.equal(JSON.stringify(sent[0].to), JSON.stringify([SUPPORT]), 'to support@ only: ' + JSON.stringify(sent[0].to));
          a.ok(sent[0].subject.includes('Pixlynote feedback'), sent[0].subject);
          a.ok(String(sent[0].html).includes('Existing feedback feature against the local Worker.'));

          await resetLocal();
          await page.evaluate(() => openSubmitFeedbackModal(''));
          await page.waitForTimeout(80);
          await page.fill('#feedback-message', 'Please ask Grokbot about this idea.');
          await page.click('#feedback-ai-toggle');
          await page.click('#btn-feedback-send');
          await page.waitForTimeout(600);
          sent = await getEmails();
          a.equal(sent.length, 1, 'one ask-Grokbot email');
          a.equal(JSON.stringify(sent[0].to), JSON.stringify([SUPPORT, GROKBOT]), 'to support@ and grokbot@: ' + JSON.stringify(sent[0].to));
        } finally {
          await resetLocal();
        }
      }
    }
  ]
};
