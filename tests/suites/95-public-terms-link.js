'use strict';

/**
 * Public shareable Terms and Privacy links: /terms and /privacy (plus .html
 * aliases) open the existing Terms & Policies modal for signed-out and
 * signed-in users. Unknown paths still 404.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..', '..');
const PREVIEW = path.join('/workspace/pixlynote/public-terms-preview');

const COVERS = [
  'handler:openTermsPoliciesModal',
  'handler:closeTermsPoliciesModal',
  'handler:switchPolicyTab',
  'handler:legalSectionFromLocation',
  'handler:openLegalFromLocation',
  'handler:clearLegalPublicUrl',
  'el:#modal-terms-policies',
  'el:#btn-policy-tab-tos',
  'el:#btn-policy-tab-privacy'
];

function originOf(page) {
  return new URL(page.url()).origin;
}

function get(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
  });
}

async function waitReady(page) {
  await page.waitForFunction(() => typeof performLogin === 'function' && window.state && typeof openTermsPoliciesModal === 'function', null, { timeout: 45000 });
}

async function afterNavigate(page, h) {
  await waitReady(page);
  await h.installAppStubs(page);
  await h.seedAccountsStore(page);
}

async function gotoPath(page, pathAndQuery) {
  await page.goto(originOf(page) + pathAndQuery, { waitUntil: 'domcontentloaded', timeout: 45000 });
}

async function waitModal(page, section) {
  await page.waitForFunction((sec) => {
    const modal = document.getElementById('modal-terms-policies');
    if (!modal) return false;
    const cs = getComputedStyle(modal);
    const open = cs.display !== 'none' && !modal.classList.contains('hidden');
    if (!open) return false;
    if (!sec) return true;
    const btn = document.getElementById('btn-policy-tab-' + sec);
    return !!(btn && /\bbg-violet-600\b/.test(btn.className));
  }, section, { timeout: 20000 });
}

async function waitModalClosed(page) {
  await page.waitForFunction(() => {
    const modal = document.getElementById('modal-terms-policies');
    if (!modal) return true;
    const cs = getComputedStyle(modal);
    return cs.display === 'none' || modal.classList.contains('hidden');
  }, null, { timeout: 15000 });
}

function modalState(page) {
  return page.evaluate(() => {
    const modal = document.getElementById('modal-terms-policies');
    const cs = modal ? getComputedStyle(modal) : null;
    const r = modal ? modal.getBoundingClientRect() : null;
    const open = !!(modal && cs && cs.display !== 'none' && !modal.classList.contains('hidden') && r && r.width > 0 && r.height > 0);
    const active = ['privacy', 'tos', 'guidelines', 'cookies', 'dmca'].find((t) => {
      const btn = document.getElementById('btn-policy-tab-' + t);
      return btn && /\bbg-violet-600\b/.test(btn.className);
    }) || '';
    const isApp = typeof openTermsPoliciesModal === 'function' && !!document.getElementById('modal-terms-policies');
    return {
      open,
      active,
      path: location.pathname,
      search: location.search,
      hash: location.hash,
      loggedIn: !!(window.state && state.isLoggedIn),
      username: (window.state && state.currentUser && state.currentUser.username) || '',
      isApp,
      legal: typeof legalSectionFromLocation === 'function' ? legalSectionFromLocation() : ''
    };
  });
}

async function shot(page, name) {
  try {
    fs.mkdirSync(PREVIEW, { recursive: true });
    await page.screenshot({ path: path.join(PREVIEW, name + '.png'), fullPage: false });
  } catch (e) {}
}

async function ensureSignedIn(page, h, account) {
  const logged = await page.evaluate(() => !!(window.state && state.isLoggedIn));
  if (!logged) await h.loginAs(page, account);
  await page.evaluate(() => {
    if (typeof openLegalFromLocation === 'function') openLegalFromLocation();
  });
}

module.exports = {
  name: 'Public Terms and Privacy links',
  tests: [
    {
      name: 'Public Terms link: Unit: /terms files redirect to the hash, /privacy files are the standalone policy page, and legalSectionFromLocation maps paths',
      accounts: ['signed-out'],
      covers: COVERS,
      async run(ctx) {
        const { a } = ctx;
        const terms = fs.readFileSync(path.join(ROOT, 'terms/index.html'), 'utf8');
        const privacy = fs.readFileSync(path.join(ROOT, 'privacy/index.html'), 'utf8');
        const termsHtml = fs.readFileSync(path.join(ROOT, 'terms.html'), 'utf8');
        const privacyHtml = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
        a.ok(/location\.replace\([^)]*#terms/.test(terms), 'terms/index.html redirects to #terms');
        a.ok(!/location\.replace|http-equiv="refresh"|<script/i.test(privacy), 'privacy/index.html is a standalone page: no redirect and no script');
        a.ok(privacy.includes('Information We Collect'), 'privacy/index.html carries the policy text itself');
        a.ok(/location\.replace\([^)]*#terms/.test(termsHtml), 'terms.html redirects to #terms');
        a.equal(privacyHtml, privacy, 'privacy.html and privacy/index.html are identical (GitHub Pages serves /privacy from privacy.html)');
        a.ok(/canonical[^>]+pixlynote\.com\/terms/.test(terms), 'terms canonical is pixlynote.com/terms');
        a.ok(/canonical[^>]+pixlynote\.com\/privacy/.test(privacy), 'privacy canonical is pixlynote.com/privacy');

        const src = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
        a.ok(src.includes('function legalSectionFromLocation'), 'index.html maps public legal locations');
        a.ok(src.includes('function openLegalFromLocation'), 'index.html opens the modal from a public legal location');
        a.ok(/clearLegalPublicUrl\(\)/.test(src), 'closing the modal clears a public legal URL');

        const mapped = await ctx.page.evaluate(() => {
          const fn = legalSectionFromLocation;
          const fake = (pathname, search, hash) => fn({ pathname, search: search || '', hash: hash || '' });
          return {
            terms: fake('/terms'),
            termsSlash: fake('/terms/'),
            termsIndex: fake('/terms/index.html'),
            termsHtml: fake('/terms.html'),
            privacy: fake('/privacy'),
            privacyHtml: fake('/privacy.html'),
            hashTerms: fake('/', '', '#terms'),
            hashTos: fake('/', '', '#tos'),
            hashPrivacy: fake('/', '', '#privacy'),
            queryTos: fake('/', '?legal=tos', ''),
            queryPrivacy: fake('/', '?legal=privacy', ''),
            badQuery: fake('/', '?legal=not-a-section', ''),
            home: fake('/'),
            junk: fake('/this-path-does-not-exist-xyz')
          };
        });
        a.equal(mapped.terms, 'tos', '/terms → tos');
        a.equal(mapped.termsSlash, 'tos', '/terms/ → tos');
        a.equal(mapped.termsIndex, 'tos', '/terms/index.html → tos');
        a.equal(mapped.termsHtml, 'tos', '/terms.html → tos');
        a.equal(mapped.privacy, 'privacy', '/privacy → privacy');
        a.equal(mapped.privacyHtml, 'privacy', '/privacy.html → privacy');
        a.equal(mapped.hashTerms, 'tos', '#terms → tos');
        a.equal(mapped.hashTos, 'tos', '#tos → tos');
        a.equal(mapped.hashPrivacy, 'privacy', '#privacy → privacy');
        a.equal(mapped.queryTos, 'tos', '?legal=tos → tos');
        a.equal(mapped.queryPrivacy, 'privacy', '?legal=privacy → privacy');
        a.equal(mapped.badQuery, '', 'unknown ?legal= value is not a legal section');
        a.equal(mapped.home, '', 'home is not a legal section');
        a.equal(mapped.junk, '', 'unknown path is not treated as a legal section');
      }
    },
    {
      name: 'Public Terms link: SUCCESS signed-out /terms, /terms/, /terms.html and #terms open the Terms tab',
      accounts: ['signed-out'],
      covers: COVERS,
      async run(ctx) {
        const { page, a, h } = ctx;
        const paths = ['/terms', '/terms/', '/terms.html', '/index.html#terms'];
        for (const p of paths) {
          await gotoPath(page, p);
          await afterNavigate(page, h);
          await waitModal(page, 'tos');
          const st = await modalState(page);
          a.ok(st.open, p + ' opens the Terms & Policies modal: ' + JSON.stringify(st));
          a.equal(st.active, 'tos', p + ' shows the Terms of Service tab: ' + JSON.stringify(st));
          a.ok(!st.loggedIn, p + ' stays signed out');
          a.ok(st.legal === 'tos' || /\/terms/.test(st.path) || st.hash === '#terms', p + ' keeps a shareable legal location: ' + JSON.stringify(st));
        }
        await shot(page, 'signed-out-terms');
      }
    },
    {
      name: 'Public Terms link: SUCCESS signed-out /privacy and /privacy.html serve the standalone policy; ?legal=privacy opens the Privacy tab',
      accounts: ['signed-out'],
      covers: COVERS,
      async run(ctx) {
        const { page, a, h } = ctx;
        const base = originOf(page);
        for (const p of ['/privacy', '/privacy.html']) {
          const res = await get(base + p);
          a.equal(res.status, 200, p + ' returns 200, got ' + res.status);
          a.ok(res.body.includes('Information We Collect') && res.body.includes('Business Verification Records'), p + ' HTML contains the policy text without running scripts');
          a.ok(!/<script/i.test(res.body) && !/http-equiv="refresh"/i.test(res.body), p + ' has no script and no redirect');
        }
        await gotoPath(page, '/?legal=privacy');
        await afterNavigate(page, h);
        await waitModal(page, 'privacy');
        const st = await modalState(page);
        a.ok(st.open, '/?legal=privacy opens the modal: ' + JSON.stringify(st));
        a.equal(st.active, 'privacy', '/?legal=privacy shows the Privacy Policy tab: ' + JSON.stringify(st));
        await shot(page, 'signed-out-privacy');
      }
    },
    {
      name: 'Public Terms link: SUCCESS signed-out refresh keeps Terms open; Back closes it',
      accounts: ['signed-out'],
      covers: COVERS,
      async run(ctx) {
        const { page, a, h } = ctx;
        await gotoPath(page, '/');
        await afterNavigate(page, h);
        let st = await modalState(page);
        a.ok(!st.open, 'home does not open the Terms modal by itself: ' + JSON.stringify(st));

        await gotoPath(page, '/terms');
        await afterNavigate(page, h);
        await waitModal(page, 'tos');

        await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
        await afterNavigate(page, h);
        await waitModal(page, 'tos');
        st = await modalState(page);
        a.ok(st.open && st.active === 'tos', 'refresh keeps the Terms modal open: ' + JSON.stringify(st));
        await shot(page, 'signed-out-terms-refresh');

        await page.goBack();
        await page.waitForTimeout(400);
        try { await afterNavigate(page, h); } catch (e) {}
        await waitModalClosed(page);
        st = await modalState(page);
        a.ok(!st.open, 'back button closes the Terms modal or leaves the legal page: ' + JSON.stringify(st));
        a.ok(st.legal !== 'tos', 'back button leaves the public Terms URL: ' + JSON.stringify(st));
      }
    },
    {
      name: 'Public Terms link: SUCCESS signed-out modal Back button closes Terms and clears the legal URL',
      accounts: ['signed-out'],
      covers: COVERS,
      async run(ctx) {
        const { page, a, h } = ctx;
        await gotoPath(page, '/terms');
        await afterNavigate(page, h);
        await waitModal(page, 'tos');
        const clicked = await page.evaluate(() => {
          const modal = document.getElementById('modal-terms-policies');
          const btn = modal && Array.from(modal.querySelectorAll('button')).find((b) => /\bBack\b/.test(b.textContent || ''));
          if (!btn) return false;
          btn.click();
          return true;
        });
        a.ok(clicked, 'Terms modal Back button is present');
        await waitModalClosed(page);
        const st = await modalState(page);
        a.ok(!st.open, 'Back button closes the modal: ' + JSON.stringify(st));
        a.ok(st.legal !== 'tos' && st.hash !== '#terms' && !/\/terms/.test(st.path.replace(/\.html$/, '')), 'legal URL is cleared after close: ' + JSON.stringify(st));
      }
    },
    {
      name: 'Public Terms link: FAILURE signed-out unknown path stays 404 and a bad ?legal= value does not open the modal',
      accounts: ['signed-out'],
      covers: COVERS,
      async run(ctx) {
        const { page, a, h } = ctx;
        const base = originOf(page);
        const res = await get(base + '/this-path-does-not-exist-xyz');
        a.equal(res.status, 404, 'unknown path returns HTTP 404, got ' + res.status);
        a.ok(!/id="modal-terms-policies"|openTermsPoliciesModal|splash-footer-terms-tools/.test(res.body), '404 body is not the Pixlynote app');
        a.ok(/not found/i.test(res.body) || /404/.test(res.body), '404 body reads as not found');

        const also404 = ['/termss', '/privacy-policy-secret', '/terms/../terms-missing'];
        for (const p of also404) {
          const r = await get(base + p);
          a.equal(r.status, 404, p + ' returns 404, got ' + r.status);
          a.ok(!/id="modal-terms-policies"/.test(r.body), p + ' is not the app');
        }

        await gotoPath(page, '/this-path-does-not-exist-xyz');
        const content = await page.content();
        a.ok(!/id="modal-terms-policies"/.test(content), 'opening the 404 URL does not load the app');
        await shot(page, 'bad-path-404');

        await gotoPath(page, '/?legal=not-a-section');
        await afterNavigate(page, h);
        const st = await modalState(page);
        a.ok(!st.open, 'unknown ?legal= value does not open the modal: ' + JSON.stringify(st));
        a.equal(st.legal, '', 'unknown ?legal= value is not treated as a legal section');
      }
    },
    {
      name: 'Public Terms link: SUCCESS signed-in /terms and ?legal=privacy open the modal and leave the account signed in; /privacy is the standalone page',
      accounts: ['all'],
      covers: COVERS,
      async run(ctx) {
        const { page, a, h, account } = ctx;
        await h.loadApp(page, { port: Number(new URL(page.url()).port) });
        await h.loginAs(page, account);
        a.ok(await page.evaluate(() => !!(state && state.isLoggedIn)), 'account is signed in before opening /terms');

        await gotoPath(page, '/terms');
        await afterNavigate(page, h);
        await ensureSignedIn(page, h, account);
        await waitModal(page, 'tos');
        let st = await modalState(page);
        a.ok(st.open && st.active === 'tos', '/terms signed-in opens Terms: ' + JSON.stringify(st));
        a.ok(st.loggedIn, '/terms signed-in keeps the user signed in: ' + JSON.stringify(st));
        a.equal(st.username, account.username, '/terms signed-in stays on the same account');
        if (account.username === 'reg_personal') await shot(page, 'signed-in-terms');

        // /privacy is now the standalone static policy page (no app, no script); the in-app modal opens from ?legal=privacy.
        await gotoPath(page, '/privacy');
        const staticText = await page.evaluate(() => document.body.textContent);
        a.ok(/Pixlynote Privacy Policy/.test(staticText) && /Information We Collect/.test(staticText), '/privacy signed-in shows the standalone policy page');
        a.ok(await page.evaluate(() => !document.getElementById('modal-terms-policies')), '/privacy is not the app page');

        await gotoPath(page, '/?legal=privacy');
        await afterNavigate(page, h);
        await ensureSignedIn(page, h, account);
        await waitModal(page, 'privacy');
        st = await modalState(page);
        a.ok(st.open && st.active === 'privacy', '/?legal=privacy signed-in opens Privacy: ' + JSON.stringify(st));
        a.ok(st.loggedIn, '/?legal=privacy signed-in keeps the user signed in: ' + JSON.stringify(st));
        if (account.username === 'reg_personal') await shot(page, 'signed-in-privacy');
      }
    },
    {
      name: 'Public Terms link: SUCCESS signed-in refresh keeps Terms open; Back closes it; unknown path still 404s',
      accounts: ['personal'],
      covers: COVERS,
      async run(ctx) {
        const { page, a, h, account } = ctx;
        const port = Number(new URL(page.url()).port);
        await h.loadApp(page, { port });
        await h.loginAs(page, account);

        await gotoPath(page, '/terms');
        await afterNavigate(page, h);
        await ensureSignedIn(page, h, account);
        await waitModal(page, 'tos');

        await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
        await afterNavigate(page, h);
        await ensureSignedIn(page, h, account);
        await waitModal(page, 'tos');
        let st = await modalState(page);
        a.ok(st.open && st.active === 'tos', 'signed-in refresh keeps Terms open: ' + JSON.stringify(st));
        a.ok(st.loggedIn, 'signed-in refresh stays signed in');
        await shot(page, 'signed-in-terms-refresh');

        await page.goBack();
        await page.waitForTimeout(400);
        try { await afterNavigate(page, h); } catch (e) {}
        await waitModalClosed(page);
        st = await modalState(page);
        a.ok(!st.open, 'signed-in back button closes Terms: ' + JSON.stringify(st));

        const res = await get(originOf(page) + '/this-path-does-not-exist-xyz');
        a.equal(res.status, 404, 'signed-in unknown path still 404s, got ' + res.status);
        a.ok(!/id="modal-terms-policies"/.test(res.body), 'signed-in 404 is not the app');
      }
    }
  ]
};
