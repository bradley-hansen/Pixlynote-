'use strict';

/**
 * Child Safety Standards (Google Play "Child safety standards" declaration, Bradley 2026-12-11).
 * /child-safety is a standalone plain-HTML page like /privacy (child-safety.html answers /child-safety,
 * child-safety/index.html answers /child-safety/). The same standards are in the app under
 * Terms & Policies > Child Safety Standards, and the Report form has a "Child safety / CSAE" reason.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '..', '..');
const SUPPORT = 'support@pixlynote.com';
const TARGET = 'rpt_ria';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

function decode(s) {
  return s.replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
function lines(html) {
  return decode(html.replace(/<[^>]+>/g, '\n')).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}
function inAppSectionLines() {
  const src = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const start = src.indexOf('<section id="policy-section-child-safety"');
  if (start < 0) return [];
  const end = src.indexOf('</section>', start);
  const out = lines(src.slice(start, end));
  return out.filter((l) => l !== '🧒')
    .map((l) => l.replace(/^6\.\s+/, ''))
    .filter((l) => !/^View the Child Safety Standards page/.test(l));
}

const REQUIRED = [
  ['zero tolerance', /zero tolerance for child sexual abuse and exploitation \(CSAE\) and child sexual abuse material \(CSAM\)/i],
  ['prohibits CSAE and CSAM', /prohibits child sexual abuse and exploitation \(CSAE\) and child sexual abuse material \(CSAM\)/i],
  ['minimum age 13 or 16', /at least 13 years old to use Pixlynote, or 16 where the law requires it/i],
  ['in-app Report on account, post, note, comment, reply, story, or story comment', /Report button on any account, post, note, comment, reply, story, or story comment/i],
  ['direct message reporting', /To report a direct message, report the account that sent it, or email support@pixlynote\.com/i],
  ['AI-generated and synthetic CSAM', /This includes real, fictional, AI-generated, AI-edited, computer-generated, or drawn depictions of a minor, and any sexualized image of a minor made by altering a real photo\./],
  ['under-13 reports by email to privacy@', /If you believe a child under 13 has an account, report the account and choose "Under 13", or email privacy@pixlynote\.com\s*\./],
  ['Child safety / CSAE reason named', /Child safety \/ CSAE/],
  ['email reporting', /Email support@pixlynote\.com/],
  ['priority review', /Priority review:/],
  ['content removal', /Content removal:/],
  ['account termination', /Account termination:/],
  ['preservation of evidence', /Preservation of evidence:/],
  ['compliance with child safety laws', /Pixlynote complies with applicable child safety laws\./],
  ['authorities reporting', /When we obtain actual knowledge of CSAM, we report it to the relevant regional and national authorities and cooperate with law enforcement as required by law\./],
  ['summary reports CSAM to relevant authorities', /report CSAM to relevant authorities as required by law\./],
  ['designated contact', /designated point of contact for child safety matters[\s\S]*support@pixlynote\.com/]
];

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

async function modalState(page) {
  return page.evaluate(() => {
    const m = document.getElementById('modal-terms-policies');
    const open = !!m && getComputedStyle(m).display !== 'none' && !m.classList.contains('hidden');
    const btn = document.getElementById('btn-policy-tab-child-safety');
    const active = !!btn && /bg-violet-600/.test(btn.className);
    const sec = document.getElementById('policy-section-child-safety');
    const box = document.getElementById('policy-content-scroll');
    let inView = false;
    if (sec && box) {
      const r = sec.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      inView = r.top >= b.top - 40 && r.top < b.bottom;
    }
    return { open, active, inView, text: sec ? sec.textContent.replace(/\s+/g, ' ') : '' };
  });
}

async function waitForSection(page) {
  for (let i = 0; i < 20; i++) {
    const st = await modalState(page);
    if (st.open && st.active && st.inView) return st;
    await page.waitForTimeout(150);
  }
  return modalState(page);
}

async function openAndroidPage(page, h, account) {
  const p2 = await page.context().newPage();
  p2._errors = [];
  p2.on('pageerror', (err) => p2._errors.push(String(err)));
  await p2.addInitScript(() => {
    window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: () => true, Plugins: {} };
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

async function openDrawerTerms(page) {
  await page.evaluate(() => {
    if (typeof openProfileMenu === 'function') openProfileMenu();
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    const panel = document.getElementById('drawer-settings-info-panel');
    if (panel && panel.classList.contains('hidden') && typeof toggleDrawerSettingsInfo === 'function') toggleDrawerSettingsInfo();
  });
  await page.waitForTimeout(100);
  await page.evaluate(() => handleDrawerTermsClick());
  await page.waitForTimeout(200);
}

async function captureToasts(page) {
  await page.evaluate(() => {
    window.__csToasts = [];
    const orig = window.showToast;
    window.showToast = function (m) { window.__csToasts.push(String(m || '')); try { return orig && orig.apply(this, arguments); } catch (e) {} };
    try { showToast = window.showToast; } catch (e) {}
  });
}

async function openAccountReport(page) {
  await page.evaluate((u) => { viewUserProfile(u); }, TARGET);
  await page.waitForTimeout(150);
  await page.evaluate((u) => openReportProfileModal(u), TARGET);
  await page.waitForTimeout(80);
}

async function seedContent(page) {
  await page.evaluate(({ A, png }) => {
    const now = Date.now();
    const post = { id: 881001, author: A, authorName: 'Ria', authorAvatar: png, image: png, caption: 'A post to report', location: '', likes: 0, likedBy: [], timestamp: now, time: 'now', comments: [] };
    const note = { id: 881002, author: A, authorName: 'Ria', text: 'A note to report', timestamp: now, time: 'now', likedBy: [], views: 0, comments: [] };
    state.explorePosts = [post].concat(state.explorePosts || []);
    state.exploreNotes = [note].concat(state.exploreNotes || []);
    window.__csStory = { id: 'st_cs_1', username: A, author: A, avatar: png, image: png, timestamp: now, comments: [] };
  }, { A: TARGET, png: PNG });
}

async function reasonOptions(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('#report-profile-reason option')).map((o) => ({ v: o.value, t: o.textContent.trim() })));
}

module.exports = {
  name: 'Child safety standards',
  tests: [
    {
      name: 'Child safety standards: SUCCESS /child-safety, /child-safety.html and /child-safety/ serve the standalone page with no script, and it matches the in-app section',
      accounts: ['signed-out'],
      async run({ page, a }) {
        const origin = new URL(page.url()).origin;
        const f1 = fs.readFileSync(path.join(ROOT, 'child-safety.html'), 'utf8');
        const f2 = fs.readFileSync(path.join(ROOT, 'child-safety', 'index.html'), 'utf8');
        a.equal(f1, f2, 'child-safety.html and child-safety/index.html are identical');
        const inApp = inAppSectionLines();
        a.ok(inApp.length >= 20, 'found the in-app Child Safety Standards section (' + inApp.length + ' lines)');
        for (const p of ['/child-safety', '/child-safety.html', '/child-safety/']) {
          const res = await get(origin + p);
          a.equal(res.status, 200, p + ' returns 200, got ' + res.status);
          a.ok(/text\/html/.test(res.headers['content-type'] || ''), p + ' is HTML');
          a.ok(!/<script/i.test(res.body), p + ' has no <script>');
          a.ok(!/http-equiv=["']?refresh/i.test(res.body), p + ' has no meta refresh redirect');
          a.ok(!/location\.(replace|href|assign)/.test(res.body), p + ' has no script redirect');
          a.ok(/<title>Child Safety Standards — Pixlynote<\/title>/.test(res.body), p + ' title');
          a.ok(res.body.includes('rel="canonical" href="https://pixlynote.com/child-safety"'), p + ' canonical');
          a.ok(res.body.includes('property="og:url" content="https://pixlynote.com/child-safety"'), p + ' og:url');
          a.ok(res.body.includes('content="index,follow"'), p + ' indexable');
          a.ok(res.body.includes('linear-gradient(135deg, #fb7185 0%, #e879f9 35%, #818cf8 65%, #22d3ee 100%)'), p + ' has the gradient bar');
          const main = res.body.slice(res.body.indexOf('<main'), res.body.indexOf('</main>'));
          const text = lines(main).join(' ');
          REQUIRED.forEach(([label, re]) => a.ok(re.test(text), p + ' covers ' + label));
          a.ok(res.body.includes('href="mailto:support@pixlynote.com"'), p + ' links the support email');
          a.ok(res.body.includes('href="mailto:privacy@pixlynote.com"'), p + ' links privacy@ for under-13 reports');
          a.ok(!/NCMEC|National Center for Missing/i.test(res.body), p + ' has no NCMEC reference');
          const foot = res.body.slice(res.body.indexOf('<footer'), res.body.indexOf('</footer>'));
          a.ok(foot.includes('Digital AssetPro LLC d/b/a Pixlynote'), p + ' footer names Digital AssetPro LLC d/b/a Pixlynote');
          for (const href of ['https://pixlynote.com/', 'https://pixlynote.com/privacy', 'https://pixlynote.com/terms', 'https://pixlynote.com/delete-account/']) {
            a.ok(res.body.includes('href="' + href + '"'), p + ' links ' + href);
          }
          const set = new Set(lines(main));
          const missing = inApp.filter((l) => !set.has(l));
          a.equal(missing.length, 0, p + ' contains every in-app Child Safety line; missing: ' + JSON.stringify(missing.slice(0, 3)));
        }
        const privacyStyle = (fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/) || [''])[0];
        const csStyle = (f1.match(/<style>[\s\S]*?<\/style>/) || [''])[0];
        a.ok(privacyStyle.length > 500 && privacyStyle === csStyle, 'same stylesheet as the standalone Privacy Policy page');
        const src = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
        const st = src.indexOf('<section id="policy-section-child-safety"');
        const inAppSec = src.slice(st, src.indexOf('</section>', st));
        a.ok(st > 0 && !/NCMEC|National Center for Missing/i.test(inAppSec), 'in-app Child Safety section has no NCMEC reference');
        REQUIRED.forEach(([label, re]) => a.ok(re.test(inAppSectionLines().join(' ')), 'in-app section covers ' + label));
      }
    },
    {
      name: 'Child safety standards: SUCCESS robots.txt and sitemap.xml list /child-safety, and the Android preview bundle includes the page',
      accounts: ['signed-out'],
      async run({ a }) {
        const robots = fs.readFileSync(path.join(ROOT, 'robots.txt'), 'utf8');
        const sitemap = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
        a.ok(/Allow:\s*\/child-safety\s*$/m.test(robots), 'robots.txt allows /child-safety');
        a.ok(!/Disallow:\s*\/child-safety/.test(robots), 'robots.txt does not disallow /child-safety');
        a.ok(sitemap.includes('<loc>https://pixlynote.com/child-safety</loc>'), 'sitemap lists /child-safety');
        const build = fs.readFileSync(path.join(ROOT, 'native-app', 'scripts', 'build-preview.sh'), 'utf8');
        a.ok(/child-safety\.html/.test(build) && /child-safety; do/.test(build), 'Android preview bundle copies the child safety page');
      }
    },
    {
      name: 'Child safety standards: FAILURE a missing page is a 404, and removed authorities reporting text, a removed required line, or an added redirect is detected',
      accounts: ['signed-out'],
      async run({ page, a }) {
        const origin = new URL(page.url()).origin;
        const res = await get(origin + '/child-safety-does-not-exist');
        a.equal(res.status, 404, 'unknown child-safety path is 404, got ' + res.status);
        const html = fs.readFileSync(path.join(ROOT, 'child-safety.html'), 'utf8');
        const broken = html.replace(/report it to the relevant regional and national authorities and cooperate with law enforcement as required by law/g, 'REMOVED');
        a.ok(broken !== html, 'authorities sentence was present before removal');
        const text = lines(broken.slice(broken.indexOf('<main'), broken.indexOf('</main>'))).join(' ');
        const auth = REQUIRED.find(([l]) => l === 'authorities reporting')[1];
        a.ok(!auth.test(text), 'content check notices when the authorities reporting sentence is removed');
        const withNcmec = html.replace('relevant authorities as required by law.', 'the NCMEC as required by law.');
        a.ok(/NCMEC|National Center for Missing/i.test(withNcmec), 'NCMEC check notices an NCMEC reference if one is added back');
        const redirected = html.replace('</head>', '<meta http-equiv="refresh" content="0;url=/#child-safety"></head>');
        a.ok(/http-equiv=["']?refresh/i.test(redirected), 'redirect check notices a meta refresh');
        const set = new Set(lines(html.replace('Preservation of evidence:', 'REMOVED').split('<main')[1]));
        a.ok(inAppSectionLines().some((l) => !set.has(l)), 'parity check notices a changed line');
      }
    },
    {
      name: 'Child safety standards: SUCCESS in-app entry points (Terms & Policies tab, desktop links, splash footer, menu) open the Child Safety Standards section with the public page link',
      accounts: ['personal'],
      covers: ['el:#btn-policy-tab-child-safety', 'el:#desk-link-child-safety', 'el:#link-child-safety-public-page'],
      async run({ page, h, a, account }) {
        const port = Number(new URL(page.url()).port);
        await page.setViewportSize({ width: 1366, height: 900 });
        await h.loadApp(page, { port });
        await h.loginAs(page, account);
        try {
          // Menu > Settings and info > Terms & Policies, then the Child Safety Standards tab.
          await openDrawerTerms(page);
          a.ok((await modalState(page)).open, 'Terms & Policies opens from the menu');
          a.ok(await vis(page, '#btn-policy-tab-child-safety'), 'Child Safety Standards tab is visible');
          await page.click('#btn-policy-tab-child-safety');
          let st = await waitForSection(page);
          a.ok(st.open && st.active && st.inView, 'tab shows the Child Safety Standards section: ' + JSON.stringify({ open: st.open, active: st.active, inView: st.inView }));
          REQUIRED.forEach(([label, re]) => a.ok(re.test(st.text), 'in-app section covers ' + label));
          const link = await page.evaluate(() => {
            const l = document.getElementById('link-child-safety-public-page');
            return l ? { href: l.getAttribute('href'), target: l.getAttribute('target'), shown: l.getBoundingClientRect().width > 0 } : null;
          });
          a.ok(link && link.href === 'https://pixlynote.com/child-safety' && link.shown, 'section links to https://pixlynote.com/child-safety: ' + JSON.stringify(link));
          await page.evaluate(() => closeTermsPoliciesModal());
          await page.waitForTimeout(100);

          // Desktop right-column links.
          a.ok(await vis(page, '#desk-link-child-safety'), 'desktop links include Child Safety Standards');
          await page.click('#desk-link-child-safety');
          st = await waitForSection(page);
          a.ok(st.open && st.active && st.inView, 'desktop link opens the Child Safety Standards section: ' + JSON.stringify({ open: st.open, active: st.active, inView: st.inView }));
          await page.evaluate(() => closeTermsPoliciesModal());
        } finally {
          await page.setViewportSize({ width: 390, height: 844 });
          await h.loadApp(page, { port });
        }
      }
    },
    {
      name: 'Child safety standards: SUCCESS signed-out desktop splash footer has Child Safety Standards and opens the section',
      accounts: ['signed-out'],
      covers: ['el:#splash-footer-child-safety', 'listener:#splash-footer-child-safety:click'],
      async run({ page, h, a }) {
        const port = Number(new URL(page.url()).port);
        await page.setViewportSize({ width: 1366, height: 900 });
        await h.loadApp(page, { port });
        try {
          await page.evaluate(() => { if (typeof setAuthMode === 'function') setAuthMode('splash'); });
          await page.waitForTimeout(150);
          a.ok(await vis(page, '#splash-footer-child-safety'), 'splash footer shows Child Safety Standards on desktop');
          a.equal(await txt(page, '#splash-footer-child-safety'), 'Child Safety Standards', 'splash footer label');
          await page.click('#splash-footer-child-safety');
          const st = await waitForSection(page);
          a.ok(st.open && st.active && st.inView, 'splash footer opens the Child Safety Standards section: ' + JSON.stringify({ open: st.open, active: st.active, inView: st.inView }));
          await page.evaluate(() => closeTermsPoliciesModal());
        } finally {
          await page.setViewportSize({ width: 390, height: 844 });
          await h.loadApp(page, { port });
        }
      }
    },
    {
      name: 'Child safety standards: SUCCESS Android app Terms & Policies shows Child Safety Standards; FAILURE closing it hides the modal and other tabs still work',
      accounts: ['personal'],
      covers: ['el:#btn-policy-tab-child-safety', 'handler:switchPolicyTab'],
      async run({ page, h, a, account }) {
        const p2 = await openAndroidPage(page, h, account);
        try {
          await openDrawerTerms(p2);
          a.ok(await vis(p2, '#btn-policy-tab-child-safety'), 'android: Child Safety Standards tab is visible');
          await p2.evaluate(() => switchPolicyTab('child-safety'));
          let st = await waitForSection(p2);
          a.ok(st.open && st.active && st.inView, 'android: section shown: ' + JSON.stringify({ open: st.open, active: st.active, inView: st.inView }));
          a.ok(/zero tolerance/i.test(st.text), 'android: section has the standards');
          await p2.evaluate(() => switchPolicyTab('privacy'));
          st = await modalState(p2);
          a.ok(st.open && !st.active, 'android: switching to Privacy un-highlights Child Safety Standards');
          await p2.evaluate(() => closeTermsPoliciesModal());
          await p2.waitForTimeout(100);
          a.ok(!(await modalState(p2)).open, 'android: closing hides the modal');
          a.equal((p2._errors || []).length, 0, 'android: no page errors: ' + (p2._errors || []).join(' | '));
        } finally {
          await p2.close();
        }
      }
    },
    {
      name: 'Child safety standards: SUCCESS reporting an account with "Child safety / CSAE" sends the reason to support@',
      accounts: ['personal', 'business'],
      covers: ['el:#report-profile-reason', 'handler:submitProfileReport'],
      async run({ page, h, a, account }) {
        const port = Number(new URL(page.url()).port);
        await page.setViewportSize({ width: 390, height: 844 });
        await h.loadApp(page, { port });
        await h.loginAs(page, account);
        let captured = null;
        try {
          await page.route('**/support/feedback', async (route) => {
            captured = JSON.parse(route.request().postData() || '{}');
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
          });
          await captureToasts(page);
          await openAccountReport(page);
          a.ok(await vis(page, '#modal-report-profile'), 'account report form opens');
          const opts = await reasonOptions(page);
          a.ok(opts.some((o) => o.v === 'child_safety' && o.t === 'Child safety / CSAE'), 'reason list has Child safety / CSAE: ' + JSON.stringify(opts));
          ['spam', 'harassment', 'impersonation', 'underage', 'inappropriate', 'other'].forEach((v) => a.ok(opts.some((o) => o.v === v), 'existing reason kept: ' + v));
          await page.selectOption('#report-profile-reason', 'child_safety');
          await page.fill('#report-profile-details', 'Child safety concern on this account.');
          await page.click('#btn-report-send');
          await page.waitForTimeout(400);
          const toasts = await page.evaluate(() => (window.__csToasts || []).slice());
          a.ok(toasts.some((m) => m.includes('We received your report of @' + TARGET)), 'success toast: ' + JSON.stringify(toasts));
          a.ok(!(await vis(page, '#modal-report-profile')), 'form closes after sending');
          a.ok(captured && captured.to === SUPPORT && captured.category === 'safety', 'payload goes to support@ as safety: ' + JSON.stringify(captured));
          a.ok(captured && String(captured.message).includes('Reason: Child safety / CSAE'), 'message carries the child safety reason: ' + (captured && captured.message));
          a.ok(captured && captured.postAuthor === TARGET, 'reported account named');
        } finally {
          await page.unroute('**/support/feedback').catch(() => {});
          await h.loadApp(page, { port });
          await h.loginAs(page, account);
        }
      }
    },
    {
      name: 'Child safety standards: FAILURE account child safety report when the Worker fails falls back to email, and missing reason or self-report sends nothing',
      accounts: ['personal'],
      covers: ['el:#report-profile-mailto-link', 'handler:submitProfileReport'],
      async run({ page, h, a, account }) {
        const port = Number(new URL(page.url()).port);
        await page.setViewportSize({ width: 390, height: 844 });
        await h.loadApp(page, { port });
        await h.loginAs(page, account);
        let hits = 0;
        try {
          await page.route('**/support/feedback', (route) => {
            hits += 1;
            route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'send_failed' }) });
          });
          await page.evaluate(() => { window.__mailto = []; window.__pixlyOpenMailto = (href) => window.__mailto.push(href); });
          await captureToasts(page);
          await openAccountReport(page);
          const none = await page.evaluate(() => submitProfileReport());
          a.ok(none && none.ok === false && none.reason === 'no_reason', 'no reason is rejected');
          a.equal(hits, 0, 'nothing sent without a reason');
          await page.selectOption('#report-profile-reason', 'child_safety');
          const r = await page.evaluate(() => submitProfileReport());
          a.equal(hits, 1, 'Worker was tried once');
          a.ok(r && r.ok === true && r.via === 'mailto', 'Worker failure falls back to mailto: ' + JSON.stringify(r));
          const mt = await page.evaluate(() => (window.__mailto || []).slice());
          a.equal(mt.length, 1, 'email app opened once');
          a.ok(mt[0] && mt[0].startsWith('mailto:' + SUPPORT), 'mailto goes to support@');
          a.ok(mt[0] && decodeURIComponent(mt[0]).includes('Reason: Child safety / CSAE'), 'mailto body carries the child safety reason');
          a.ok(await vis(page, '#modal-report-profile'), 'form stays open for the email link');
          a.ok(await vis(page, '#report-profile-mailto-link'), 'Email support@ link shown');
          await page.evaluate(() => closeReportProfileModal());
          const self = await page.evaluate((u) => openReportProfileModal(u), account.username.toLowerCase());
          a.equal(self, false, 'cannot open a report on your own account');
          a.equal(hits, 1, 'self-report sends nothing');

          // Network error (fetch rejects) also falls back to email.
          await page.unroute('**/support/feedback').catch(() => {});
          await page.route('**/support/feedback', (route) => route.abort('failed'));
          await page.evaluate(() => { window.__mailto = []; });
          await openAccountReport(page);
          await page.selectOption('#report-profile-reason', 'child_safety');
          const r2 = await page.evaluate(() => submitProfileReport());
          a.ok(r2 && r2.ok === true && r2.via === 'mailto', 'network error falls back to mailto: ' + JSON.stringify(r2));
          const mt2 = await page.evaluate(() => (window.__mailto || []).slice());
          a.ok(mt2.length === 1 && decodeURIComponent(mt2[0]).includes('Child safety / CSAE'), 'network error mailto carries the reason');
        } finally {
          await page.unroute('**/support/feedback').catch(() => {});
          await h.loadApp(page, { port });
          await h.loginAs(page, account);
        }
      }
    },
    {
      name: 'Child safety standards: SUCCESS and FAILURE reporting a post, note and story with "Child safety / CSAE"',
      accounts: ['personal'],
      covers: ['handler:submitContentReport', 'el:#report-profile-reason'],
      async run({ page, h, a, account }) {
        const port = Number(new URL(page.url()).port);
        await page.setViewportSize({ width: 390, height: 844 });
        await h.loadApp(page, { port });
        await h.loginAs(page, account);
        await seedContent(page);
        const cases = [
          { label: 'post', open: () => page.evaluate(() => openReportContent({ kind: 'post', id: 881001 })) },
          { label: 'note', open: () => page.evaluate(() => openReportContent({ kind: 'note', id: 881002 })) },
          { label: 'story', open: () => page.evaluate(async () => { openStoryViewer(window.__csStory); await new Promise((r) => setTimeout(r, 200)); openReportContent({ kind: 'story', id: 'st_cs_1' }); }) }
        ];
        try {
          for (const c of cases) {
            // success
            let captured = null;
            await page.unroute('**/support/feedback').catch(() => {});
            await page.route('**/support/feedback', async (route) => {
              captured = JSON.parse(route.request().postData() || '{}');
              await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
            });
            await captureToasts(page);
            await c.open();
            await page.waitForTimeout(120);
            a.ok(await vis(page, '#modal-report-profile'), c.label + ': report form opens');
            const opts = await reasonOptions(page);
            a.ok(opts.some((o) => o.v === 'child_safety' && o.t === 'Child safety / CSAE'), c.label + ': reason list has Child safety / CSAE');
            await page.selectOption('#report-profile-reason', 'child_safety');
            await page.click('#btn-report-send');
            await page.waitForTimeout(400);
            a.ok(captured && captured.to === SUPPORT && captured.category === 'safety', c.label + ': sent to support@ as safety');
            a.ok(captured && String(captured.message).includes('Reason: Child safety / CSAE'), c.label + ': message carries the child safety reason: ' + (captured && captured.message));
            a.ok(captured && captured.contentType === c.label, c.label + ': content type named');
            a.ok(!(await vis(page, '#modal-report-profile')), c.label + ': form closes after sending');

            // failure
            await page.unroute('**/support/feedback').catch(() => {});
            await page.route('**/support/feedback', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false }) }));
            await c.open();
            await page.waitForTimeout(120);
            await page.selectOption('#report-profile-reason', 'child_safety');
            const r = await page.evaluate(() => submitProfileReport());
            a.ok(r && r.ok === false && r.reason === 'send_failed', c.label + ': Worker failure is reported as a failure: ' + JSON.stringify(r && { ok: r.ok, reason: r.reason }));
            a.ok(await vis(page, '#modal-report-profile'), c.label + ': form stays open after failure');
            a.ok(await vis(page, '#report-profile-mailto-link'), c.label + ': email fallback link shown');
            const href = await page.evaluate(() => document.getElementById('report-profile-mailto-link').getAttribute('href'));
            a.ok(href && href.startsWith('mailto:' + SUPPORT) && decodeURIComponent(href).includes('Child safety / CSAE'), c.label + ': fallback email carries the reason');
            a.ok((await txt(page, '#report-profile-status')).includes(SUPPORT), c.label + ': failure message names support@');
            await page.evaluate(() => { try { closeReportProfileModal(); } catch (e) {} try { closeStoryViewer(); } catch (e) {} });
            await page.waitForTimeout(80);
          }
        } finally {
          await page.unroute('**/support/feedback').catch(() => {});
          await h.loadApp(page, { port });
          await h.loginAs(page, account);
        }
      }
    }
  ]
};
