'use strict';

/**
 * Signed-out home for desktop and laptop widths only. Phones keep the existing
 * splash card. Sign up / Sign in open the existing auth flows. Footer links
 * reuse existing Help Center, Terms & Policies, support email, and the
 * Digital AssetPro site. Sign in with Google is on this splash (and on the login form next to passkey) at every width.
 */

const fs = require('fs');
const path = require('path');

const SHOTS = path.join(__dirname, '..', '..', 'shots', 'desktop-home');
const COVERS = [
  'el:#btn-splash-get-started',
  'el:#btn-splash-login',
  'el:#btn-splash-google',
  'el:#btn-login-google',
  'listener:#btn-splash-google:click',
  'listener:#btn-login-google:click',
  'el:#splash-business-link',
  'el:#splash-footer-about',
  'el:#splash-footer-help',
  'el:#splash-footer-tos',
  'el:#splash-footer-privacy',
  'el:#splash-footer-communications',
  'el:#splash-footer-terms-tools',
  'listener:#splash-footer-help:click',
  'listener:#splash-footer-tos:click',
  'listener:#splash-footer-privacy:click',
  'listener:#splash-footer-terms-tools:click',
  'href:https://digitalassetpro.io',
  'href:mailto:support@pixlynote.com?subject=Pixlynote%20Support'
];

const tick = (page, ms) => page.waitForTimeout(ms || 150);

async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true });
}

async function size(page, width, height) {
  await page.setViewportSize({ width, height: height || (width >= 1024 ? 800 : 844) });
  await tick(page, 120);
}

async function showSplash(page) {
  await page.evaluate(() => {
    if (typeof setAuthMode === 'function') setAuthMode('splash');
  });
  await tick(page, 80);
}

function vis(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }, sel);
}

function txt(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }, sel);
}

function layout(page) {
  return page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return { missing: true, shown: false };
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const shown = cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      return {
        shown,
        display: cs.display,
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.width),
        h: Math.round(r.height),
        r: Math.round(r.right),
        b: Math.round(r.bottom)
      };
    };
    const tag = document.getElementById('splash-desktop-hero-tagline');
    const tagCs = tag ? getComputedStyle(tag) : null;
    const tagR = tag ? tag.getBoundingClientRect() : null;
    const getStarted = document.getElementById('btn-splash-get-started');
    const login = document.getElementById('btn-splash-login');
    const visibleText = (el) => {
      if (!el) return '';
      const parts = [];
      const walk = (n) => {
        if (n.nodeType === 3) {
          const t = n.textContent.replace(/\s+/g, ' ').trim();
          if (t) parts.push(t);
          return;
        }
        if (n.nodeType !== 1) return;
        const cs = getComputedStyle(n);
        if (cs.display === 'none' || cs.visibility === 'hidden') return;
        for (const c of n.childNodes) walk(c);
      };
      walk(el);
      return parts.join(' ').replace(/\s+/g, ' ').trim();
    };
    const google = Array.from(document.querySelectorAll('#splash-container button, #splash-container a, #splash-container [role="button"]'))
      .filter((el) => /google/i.test(el.textContent || '') || /google/i.test(el.getAttribute('aria-label') || ''));
    const body = document.body.getBoundingClientRect();
    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      sw: document.documentElement.scrollWidth,
      hero: box('#splash-desktop-hero'),
      frame: box('#splash-desktop-hero-frame'),
      img: box('#splash-desktop-hero-img'),
      phoneImg: box('#splash-hero-img'),
      brand: box('#splash-desktop-brand'),
      deskHead: box('#splash-desktop-headings'),
      footer: box('#splash-desktop-footer'),
      phoneCardImgWrap: box('#splash-hero-img'),
      phoneTagline: box('.splash-copy-phone.text-center'),
      panel: box('#splash-panel'),
      getStarted: visibleText(getStarted),
      login: visibleText(login),
      headline: (document.querySelector('#splash-desktop-headings h1') && getComputedStyle(document.querySelector('#splash-desktop-headings h1')).display !== 'none')
        ? (document.querySelector('#splash-desktop-headings h1').textContent || '').trim()
        : (document.querySelector('.splash-copy-phone h1') ? (document.querySelector('.splash-copy-phone h1').textContent || '').trim() : ''),
      subline: (document.getElementById('splash-desktop-subline') && getComputedStyle(document.getElementById('splash-desktop-subline')).display !== 'none')
        ? (document.getElementById('splash-desktop-subline').textContent || '').trim()
        : '',
      tagline: tag ? (tag.textContent || '').trim() : '',
      tagShown: !!(tag && tagCs && tagCs.display !== 'none' && tagR && tagR.height > 0 && tagR.width > 0),
      tagClipped: !!(tag && tagR && (tagR.bottom > window.innerHeight + 1 || tagR.top < -1 || tag.scrollWidth > tag.clientWidth + 1)),
      tagWhiteSpace: tagCs ? tagCs.whiteSpace : '',
      googleCount: google.length,
      hasHappeningNow: /happening now/i.test(document.getElementById('splash-container') ? document.getElementById('splash-container').textContent : ''),
      authSignup: box('#auth-signup-container'),
      authLogin: box('#auth-login-container'),
      splash: box('#splash-container'),
      card: box('#auth-card-container')
    };
  });
}

function pageErrors(page) {
  return (page._errors || []).filter((e) => !/firebase blocked/i.test(String(e)));
}

module.exports = {
  name: 'Desktop signed-out home',
  tests: [
    {
      name: 'Desktop 1280/1366/1920: split layout, our headline, Sign up, footer, Google, tagline fits',
      accounts: ['signed-out'],
      covers: COVERS,
      async run(ctx) {
        const { page, h, a } = ctx;
        await showSplash(page);
        const widths = [
          [1280, 800],
          [1366, 768],
          [1920, 1080]
        ];
        for (const [w, ht] of widths) {
          await size(page, w, ht);
          a.ok(await vis(page, '#splash-container'), w + ': splash is visible');
          const L = await layout(page);
          a.ok(L.googleCount >= 1, w + ': Sign in with Google is on the desktop home');
          a.ok(await vis(page, '#btn-splash-google'), w + ': splash Google button is visible');
          a.ok(!L.hasHappeningNow, w + ': does not use X\'s "Happening now" headline');
          a.ok(L.hero.shown, w + ': left collage is shown');
          a.ok(L.frame.shown, w + ': collage frame is shown');
          a.ok(L.brand.shown, w + ': logo and Beta are shown on the right');
          a.ok(L.deskHead.shown, w + ': desktop headline is shown');
          a.equal(L.headline, 'Capture. Share. Remember.', w + ': headline is our tagline (got ' + L.headline + ')');
          a.equal(L.subline, 'Join Pixlynote today.', w + ': subline (got ' + L.subline + ')');
          a.equal(L.getStarted, 'Sign up', w + ': primary button reads Sign up (got ' + L.getStarted + ')');
          a.ok(/I already have a profile,\s*Sign in/.test(L.login), w + ': sign-in line (got ' + L.login + ')');
          a.ok(L.footer.shown, w + ': footer links are shown');
          a.ok(await vis(page, '#splash-footer-about'), w + ': About');
          a.ok(await vis(page, '#splash-footer-help'), w + ': Help Center');
          a.ok(await vis(page, '#splash-footer-tos'), w + ': Terms of Service');
          a.ok(await vis(page, '#splash-footer-privacy'), w + ': Privacy Policy');
          a.ok(await vis(page, '#splash-footer-communications'), w + ': Communications');
          a.ok(await vis(page, '#splash-footer-terms-tools'), w + ': Terms and Tools');
          a.ok(await vis(page, '#splash-business-link'), w + ': Digital AssetPro mark is shown');
          a.ok(!L.phoneImg.shown, w + ': phone collage is hidden');
          a.ok(!L.phoneTagline.shown, w + ': phone footer tagline is hidden');
          a.ok(L.hero.x < L.panel.x, w + ': collage is on the left of the signup column');
          a.ok(L.sw <= L.vw + 1, w + ': no sideways scroll (' + L.sw + ' vs ' + L.vw + ')');
          a.ok(L.tagShown, w + ': one-line tagline under the photo is visible');
          a.equal(L.tagline, 'Photos, stories, and the people you care about.', w + ': tagline copy');
          a.equal(L.tagWhiteSpace, 'nowrap', w + ': tagline is one line');
          a.ok(!L.tagClipped, w + ': tagline is not clipped');
          a.ok(L.frame.b <= L.vh + 1 && L.hero.b <= L.vh + 1, w + ': left column fits the laptop/desktop viewport');
          a.equal(pageErrors(page).length, 0, w + ': no page errors ' + pageErrors(page).join(' | '));
        }
      }
    },
    {
      name: 'Phones 375/390 keep the current splash card',
      accounts: ['signed-out'],
      covers: ['el:#btn-splash-get-started', 'el:#btn-splash-login', 'el:#splash-business-link'],
      async run(ctx) {
        const { page, h, a } = ctx;
        await showSplash(page);
        for (const [w, ht] of [[375, 667], [390, 844]]) {
          await size(page, w, ht);
          const L = await layout(page);
          a.ok(L.splash.shown, w + ': splash is visible');
          a.ok(!L.hero.shown, w + ': desktop collage is hidden');
          a.ok(!L.brand.shown, w + ': desktop logo lockup is hidden');
          a.ok(!L.deskHead.shown, w + ': desktop headline is hidden');
          a.ok(!L.footer.shown, w + ': desktop footer is hidden');
          a.ok(L.phoneImg.shown, w + ': existing splash picture is shown');
          a.ok(L.phoneTagline.shown, w + ': existing Capture • Share • Remember line is shown');
          a.equal(L.getStarted, 'Get Started', w + ': primary button still says Get Started (got ' + L.getStarted + ')');
          a.equal(L.login, 'I already have a profile', w + ': login line unchanged (got ' + L.login + ')');
          const phoneHeading = await page.evaluate(() => {
            const h1 = document.querySelector('#splash-panel .splash-copy-phone h1');
            const p = document.querySelector('#splash-panel .splash-copy-phone p');
            const csH = h1 ? getComputedStyle(h1) : null;
            return {
              h: h1 && csH && csH.display !== 'none' ? (h1.textContent || '').replace(/\s+/g, ' ').trim() : '',
              p: p && getComputedStyle(p).display !== 'none' ? (p.textContent || '').replace(/\s+/g, ' ').trim() : ''
            };
          });
          a.equal(phoneHeading.h, 'Join Pixlynote', w + ': phone heading');
          a.equal(phoneHeading.p, 'Connect with the ones who understand your vibe', w + ': phone subline');
          a.ok(await vis(page, '#splash-business-link'), w + ': Digital AssetPro mark stays on the phone splash');
          a.ok(L.googleCount >= 1, w + ': Sign in with Google is on the phone home');
          a.ok(await vis(page, '#btn-splash-google'), w + ': phone splash Google button is visible');
          a.ok(L.sw <= L.vw + 1, w + ': no sideways scroll');
          a.equal(pageErrors(page).length, 0, w + ': no page errors ' + pageErrors(page).join(' | '));
        }
      }
    },
    {
      name: 'Sign up and Sign in open the existing flows (success at phone and 1366)',
      accounts: ['signed-out'],
      covers: ['el:#btn-splash-get-started', 'el:#btn-splash-login', 'el:#btn-auth-back-to-splash'],
      async run(ctx) {
        const { page, h, a } = ctx;
        for (const [w, ht, label] of [[390, 844, 'phone'], [1366, 768, 'laptop']]) {
          await size(page, w, ht);
          await showSplash(page);
          a.ok(await vis(page, '#splash-container'), label + ': splash first');
          await page.click('#btn-splash-get-started');
          await tick(page, 80);
          a.ok(await vis(page, '#auth-signup-container'), label + ': Sign up / Get Started opens sign-up');
          a.ok(await vis(page, '#auth-card-container'), label + ': auth card is shown');
          a.ok(!(await vis(page, '#splash-container')), label + ': splash hides for sign-up');
          await page.click('#btn-auth-back-to-splash');
          await tick(page, 80);
          a.ok(await vis(page, '#splash-container'), label + ': back returns to splash');
          await page.click('#btn-splash-login');
          await tick(page, 80);
          a.ok(await vis(page, '#auth-login-container'), label + ': Sign in / I already have a profile opens log-in');
          a.ok(!(await vis(page, '#splash-container')), label + ': splash hides for log-in');
          await page.click('#btn-auth-back-to-splash');
          await tick(page, 80);
          a.ok(await vis(page, '#splash-container'), label + ': back from log-in returns to splash');
          a.equal(pageErrors(page).length, 0, label + ': no page errors ' + pageErrors(page).join(' | '));
        }
      }
    },
    {
      name: 'Failure: a missing collage does not break the layout; footer links open the right places',
      accounts: ['signed-out'],
      covers: [
        'el:#splash-footer-about',
        'el:#splash-footer-help',
        'el:#splash-footer-tos',
        'el:#splash-footer-privacy',
        'el:#splash-footer-communications',
        'el:#splash-footer-terms-tools'
      ],
      async run(ctx) {
        const { page, h, a } = ctx;
        await size(page, 1366, 768);
        await showSplash(page);

        // Failure path: break the hero image the way a 404 would.
        const before = await page.evaluate(() => {
          const frame = document.getElementById('splash-desktop-hero-frame');
          const img = document.getElementById('splash-desktop-hero-img');
          const r = frame.getBoundingClientRect();
          return { fw: Math.round(r.width), fh: Math.round(r.height), src: img ? img.getAttribute('src') : '' };
        });
        a.ok(before.fw > 200 && before.fh > 200, 'collage frame has size before the failure (' + JSON.stringify(before) + ')');
        await page.evaluate(() => {
          const img = document.getElementById('splash-desktop-hero-img');
          if (!img) return;
          img.src = 'assets/splash-desktop-missing-preview.webp';
        });
        await tick(page, 200);
        const after = await page.evaluate(() => {
          const frame = document.getElementById('splash-desktop-hero-frame');
          const img = document.getElementById('splash-desktop-hero-img');
          const overlay = document.querySelector('.splash-desktop-hero-overlay');
          const r = frame.getBoundingClientRect();
          const or_ = overlay ? overlay.getBoundingClientRect() : { width: 0, height: 0 };
          return {
            fw: Math.round(r.width),
            fh: Math.round(r.height),
            fallback: frame.classList.contains('is-fallback') || frame.classList.contains('splash-hero-fallback'),
            imgShown: !!(img && getComputedStyle(img).display !== 'none' && img.getAttribute('src')),
            overlayShown: !!(overlay && or_.width > 0 && or_.height > 0),
            heroShown: getComputedStyle(document.getElementById('splash-desktop-hero')).display !== 'none',
            panelShown: getComputedStyle(document.getElementById('splash-panel')).display !== 'none'
          };
        });
        a.ok(after.fallback, 'missing image trips the fallback class ' + JSON.stringify(after));
        a.ok(after.fw > 200 && after.fh > 200, 'frame keeps a usable size after a missing image ' + JSON.stringify(after));
        a.ok(after.heroShown && after.panelShown, 'left and right columns still show after a missing image');
        a.ok(after.overlayShown, 'logo and tagline on the photo still show on the fallback');
        a.ok(await vis(page, '#btn-splash-get-started'), 'Sign up still visible after a missing image');
        a.ok(await vis(page, '#splash-desktop-hero-tagline'), 'tagline under the photo still visible after a missing image');
        a.equal(pageErrors(page).length, 0, 'missing image does not throw ' + pageErrors(page).join(' | '));

        // Restore a valid src so later assertions photograph a healthy page if needed.
        await page.evaluate(() => {
          const img = document.getElementById('splash-desktop-hero-img');
          const frame = document.getElementById('splash-desktop-hero-frame');
          if (frame) {
            frame.classList.remove('is-fallback');
            frame.classList.remove('splash-hero-fallback');
          }
          if (img) {
            img.classList.remove('is-fallback');
            img.src = 'assets/splash-desktop.webp';
          }
        });
        await tick(page, 80);

        const hrefs = await page.evaluate(() => {
          const about = document.getElementById('splash-footer-about');
          const comms = document.getElementById('splash-footer-communications');
          return {
            aboutHref: about ? about.getAttribute('href') : '',
            aboutTarget: about ? about.getAttribute('target') : '',
            aboutRel: about ? (about.getAttribute('rel') || '') : '',
            commsHref: comms ? comms.getAttribute('href') : ''
          };
        });
        a.equal(hrefs.aboutHref, 'https://digitalassetpro.io', 'About reuses the company site already linked from the Digital AssetPro mark');
        a.equal(hrefs.aboutTarget, '_blank', 'About opens in a new tab');
        a.ok(/\bnoopener\b/.test(hrefs.aboutRel) && /\bnoreferrer\b/.test(hrefs.aboutRel), 'About has noopener noreferrer');
        a.equal(hrefs.commsHref, 'mailto:support@pixlynote.com?subject=Pixlynote%20Support', 'Communications reuses the existing support email link');

        await page.click('#splash-footer-help');
        await tick(page, 80);
        a.ok(await vis(page, '#modal-help-center'), 'Help Center footer link opens the Help Center');
        await page.evaluate(() => { if (typeof closeHelpCenterModal === 'function') closeHelpCenterModal(); });
        await tick(page, 40);

        await page.click('#splash-footer-tos');
        await tick(page, 80);
        const tosOpen = await page.evaluate(() => {
          const modal = document.getElementById('modal-terms-policies');
          const btn = document.getElementById('btn-policy-tab-tos');
          const shown = !!(modal && getComputedStyle(modal).display !== 'none' && !modal.classList.contains('hidden'));
          return { shown, tab: btn ? btn.className : '' };
        });
        a.ok(tosOpen.shown, 'Terms of Service footer link opens Terms & Policies');
        a.ok(/bg-violet-600/.test(tosOpen.tab), 'Terms of Service tab is selected');
        await page.evaluate(() => { if (typeof closeTermsPoliciesModal === 'function') closeTermsPoliciesModal(); });
        await tick(page, 40);

        await page.click('#splash-footer-privacy');
        await tick(page, 80);
        const privOpen = await page.evaluate(() => {
          const modal = document.getElementById('modal-terms-policies');
          const btn = document.getElementById('btn-policy-tab-privacy');
          const shown = !!(modal && getComputedStyle(modal).display !== 'none' && !modal.classList.contains('hidden'));
          return { shown, tab: btn ? btn.className : '' };
        });
        a.ok(privOpen.shown, 'Privacy Policy footer link opens Terms & Policies');
        a.ok(/bg-violet-600/.test(privOpen.tab), 'Privacy Policy tab is selected');
        await page.evaluate(() => { if (typeof closeTermsPoliciesModal === 'function') closeTermsPoliciesModal(); });
        await tick(page, 40);

        await page.click('#splash-footer-terms-tools');
        await tick(page, 80);
        a.ok(await vis(page, '#modal-terms-policies'), 'Terms and Tools opens the existing Terms & Policies modal');
        await page.evaluate(() => { if (typeof closeTermsPoliciesModal === 'function') closeTermsPoliciesModal(); });

        a.equal(pageErrors(page).length, 0, 'no page errors after footer flows ' + pageErrors(page).join(' | '));
      }
    }
  ]
};
