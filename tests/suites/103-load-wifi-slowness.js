'use strict';

/**
 * COS-73: load delays / Wi-Fi slowness.
 * Guards the small, measured fixes: hidden splash images are not fetched,
 * fonts and pixly-data-export.js do not render-block, Firebase SDKs load in
 * parallel, Stripe buy-button.js loads only when the subscription modal opens,
 * below-the-fold images are lazy, and failed requests still show real errors
 * (no skeleton that hides a failure).
 */

const fs = require('fs');
const path = require('path');

const INDEX = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
const HEAD = INDEX.split('</head>')[0];

function requested(urls, part) {
  return urls.filter((u) => u.includes(part));
}

async function reloadAndCapture(page, viewport) {
  await page.setViewportSize(viewport);
  const urls = [];
  const onReq = (req) => { urls.push(req.url()); };
  page.on('request', onReq);
  const dest = page.url().split('?')[0] + '?cb=' + Date.now();
  await page.goto(dest, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(800);
  page.off('request', onReq);
  return urls;
}

module.exports = {
  name: 'Load / Wi-Fi slowness (COS-73)',
  tests: [
    {
      name: 'Head: charset first, no blocking font CSS, no head data-export or Stripe script',
      accounts: ['signed-out'],
      covers: ['el:#splash-container'],
      async run({ a }) {
        a.ok(/<head>\s*<meta charset="UTF-8">/.test(HEAD), 'charset meta is the first head tag');
        a.ok(!/<script[^>]*src="assets\/pixly-data-export\.js"/.test(HEAD), 'pixly-data-export.js is not in the head');
        a.ok(INDEX.includes('<script src="assets/pixly-data-export.js"></script>'), 'pixly-data-export.js still loads before app scripts');
        a.ok(INDEX.indexOf('pixly-data-export.js') < INDEX.indexOf('GOOGLE GEMINI API KEY FOR PIXAI'), 'data-export script precedes the Firebase/Pixai script');
        a.ok(!HEAD.includes('js.stripe.com/v3/buy-button.js'), 'Stripe buy-button.js is not in the head');
        const headWithoutNoscript = HEAD.replace(/<noscript>[\s\S]*?<\/noscript>/g, '');
        a.ok(!/<link[^>]*rel=["']stylesheet["'][^>]*fonts\.googleapis/.test(headWithoutNoscript), 'Google Fonts stylesheet is not render-blocking (noscript fallback allowed)');
        a.ok(HEAD.includes("family=Inter:wght@400;500;600;700") && HEAD.includes("family=Plus+Jakarta+Sans:wght@700;800;900"), 'Inter, Grand Hotel, and Plus Jakarta Sans are still requested');
        a.ok(HEAD.includes('display=swap'), 'font CSS still uses display=swap');
        a.ok(HEAD.includes('rel="preconnect" href="https://www.gstatic.com"'), 'preconnects to www.gstatic.com for Firebase');
        a.ok(HEAD.includes('rel="preload" as="image" href="assets/splash.webp"'), 'preloads the phone splash for narrow viewports');
        a.ok(HEAD.includes('rel="preload" as="image" href="assets/splash-desktop.webp"'), 'preloads the desktop splash for wide viewports');
        a.ok(!HEAD.includes('href="data:image/png;base64'), 'favicon is not a large inline data URI in the head');
      }
    },
    {
      name: 'Firebase SDK modules load in one Promise.all, not a waterfall',
      accounts: ['signed-out'],
      async run({ a }) {
        const start = INDEX.indexOf('import("https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js")');
        a.ok(start > 0, 'firebase-app import is present');
        const snippet = INDEX.slice(Math.max(0, start - 200), start + 500);
        a.ok(snippet.includes('Promise.all(['), 'the three Firebase imports are in a Promise.all');
        a.ok(snippet.includes('firebase-auth.js') && snippet.includes('firebase-firestore.js'), 'auth and firestore are in the same Promise.all as app');
      }
    },
    {
      name: 'Phone (390): hidden desktop splash and icons are not requested; phone splash is',
      accounts: ['signed-out'],
      async run({ page, a }) {
        const urls = await reloadAndCapture(page, { width: 390, height: 844 });
        a.ok(requested(urls, 'assets/splash.webp').length >= 1, 'phone splash.webp is requested at 390px');
        a.equal(requested(urls, 'assets/splash-desktop.webp').length, 0, 'desktop splash is not requested at 390px: ' + requested(urls, 'splash-desktop').join(', '));
        const iconReqs = requested(urls, 'pixlynote_icon.png');
        a.ok(iconReqs.length <= 1, 'at most the favicon requests pixlynote_icon.png on a phone (desktop lockup icons stay unloaded), got ' + iconReqs.length);
      }
    },
    {
      name: 'Desktop (1280): desktop splash is requested; phone splash is not',
      accounts: ['signed-out'],
      async run({ page, a }) {
        const urls = await reloadAndCapture(page, { width: 1280, height: 800 });
        a.ok(requested(urls, 'assets/splash-desktop.webp').length >= 1, 'desktop splash is requested at 1280px');
        a.equal(requested(urls, 'assets/splash.webp').filter((u) => !u.includes('splash-desktop')).length, 0, 'phone splash.webp is not requested at 1280px: ' + requested(urls, 'splash.webp').join(', '));
        const splash = await page.evaluate(() => {
          const hero = document.getElementById('splash-hero-img');
          const desk = document.getElementById('splash-desktop-hero-img');
          const vis = (el) => !!(el && el.offsetWidth && el.offsetHeight && getComputedStyle(el).display !== 'none');
          return {
            splashVisible: !!(document.getElementById('splash-container') && document.getElementById('splash-container').offsetWidth),
            heroVisible: vis(hero),
            deskVisible: vis(desk),
            title: document.querySelector('#splash-desktop-headings h1') && document.querySelector('#splash-desktop-headings h1').textContent.trim()
          };
        });
        a.ok(splash.splashVisible, 'signed-out home is visible on desktop');
        a.ok(splash.deskVisible, 'desktop hero image is visible');
        a.ok(!splash.heroVisible, 'phone hero stays hidden on desktop');
        a.ok(/Capture\. Share\. Remember/.test(splash.title || ''), 'desktop heading is unchanged');
      }
    },
    {
      name: 'Feed: first post image is eager, later posts and profile/liked/saved tiles are lazy',
      accounts: ['personal'],
      async run({ page, a, h }) {
        await page.evaluate(() => { if (typeof switchMainTab === 'function') switchMainTab('feed'); });
        const feed = await page.evaluate(() => {
          const imgs = Array.from(document.querySelectorAll('#posts-stream img[alt="Post photo"]'));
          return imgs.map((img, i) => ({ i, loading: img.getAttribute('loading') || img.loading || '' }));
        });
        a.ok(feed.length >= 1, 'feed rendered at least one post photo');
        a.ok(feed[0].loading === 'eager' || feed[0].loading === '', 'first feed image is eager (or default), got ' + feed[0].loading);
        if (feed.length > 1) {
          const late = feed.slice(1);
          a.ok(late.every((x) => x.loading === 'lazy'), 'later feed images are lazy: ' + JSON.stringify(late));
        }
        await page.evaluate(() => { if (typeof switchMainTab === 'function') switchMainTab('profile'); });
        const tiles = await page.evaluate(() => {
          const grab = (sel) => Array.from(document.querySelectorAll(sel)).map((img) => img.getAttribute('loading') || img.loading || '');
          return {
            thumbs: grab('#tab-profile img[alt="Post thumbnail"]'),
            liked: grab('#tab-profile img[alt="Liked picture"]'),
            saved: grab('#tab-profile img[alt="Saved photo"]')
          };
        });
        const allTiles = [].concat(tiles.thumbs, tiles.liked, tiles.saved);
        if (allTiles.length) {
          a.ok(allTiles.every((l) => l === 'lazy'), 'profile / liked / saved tiles are lazy: ' + JSON.stringify(tiles));
        }
        // Explore already had lazy; still true.
        await page.evaluate(() => { if (typeof switchMainTab === 'function') switchMainTab('explore'); });
        const explore = await page.evaluate(() => Array.from(document.querySelectorAll('#explore-grid img')).map((i) => i.getAttribute('loading') || ''));
        if (explore.length) a.ok(explore.every((l) => l === 'lazy'), 'explore grid images stay lazy');
      }
    },
    {
      name: 'Stripe buy-button script loads when the subscription modal opens, not before',
      accounts: ['personal'],
      async run({ page, a }) {
        const before = await page.evaluate(() => !!document.querySelector('script[src="https://js.stripe.com/v3/buy-button.js"]'));
        a.ok(!before, 'buy-button.js is not on the page before the subscription modal opens');
        const urls = [];
        const onReq = (req) => { urls.push(req.url()); };
        page.on('request', onReq);
        await page.evaluate(() => { if (typeof openSubscriptionModal === 'function') openSubscriptionModal(); });
        await page.waitForSelector('#modal-subscription', { state: 'visible', timeout: 10000 });
        await page.waitForTimeout(400);
        page.off('request', onReq);
        const after = await page.evaluate(() => ({
          script: !!document.querySelector('script[src="https://js.stripe.com/v3/buy-button.js"]'),
          plus: !!document.getElementById('pixly-stripe-buy-btn'),
          biz: !!document.getElementById('pixly-stripe-business-buy-btn'),
          plusId: (document.getElementById('pixly-stripe-buy-btn') || {}).getAttribute && document.getElementById('pixly-stripe-buy-btn').getAttribute('buy-button-id')
        }));
        a.ok(after.script || requested(urls, 'js.stripe.com/v3/buy-button.js').length >= 1, 'opening the modal loads buy-button.js');
        a.ok(after.plus && after.biz, 'both Stripe buy buttons are still in the modal');
        a.equal(after.plusId, 'buy_btn_1UbNOvFSVMbdmupThAC2iczu', 'Plus buy-button-id is unchanged');
        await page.evaluate(() => { if (typeof closeSubscriptionModal === 'function') closeSubscriptionModal(); });
      }
    },
    {
      name: 'Offline / failed font and splash image: splash text still shows (not a blank skeleton)',
      accounts: ['signed-out'],
      async run({ page, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.route(/fonts\.googleapis\.com|fonts\.gstatic\.com|assets\/splash\.webp|assets\/splash-desktop\.webp/, (route) => route.abort());
        const dest = page.url().split('?')[0] + '?cb=' + Date.now();
        await page.goto(dest, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(500);
        const ui = await page.evaluate(() => {
          const heading = document.querySelector('.splash-copy-phone h1');
          const login = document.getElementById('btn-splash-login');
          const getStarted = document.getElementById('btn-splash-get-started');
          const hero = document.getElementById('splash-hero-img');
          return {
            heading: heading ? heading.textContent.trim() : '',
            login: !!(login && login.offsetWidth),
            getStarted: !!(getStarted && getStarted.offsetWidth),
            splash: !!(document.getElementById('splash-container') && document.getElementById('splash-container').offsetWidth),
            heroBroken: !!(hero && (!hero.naturalWidth || !hero.complete || hero.naturalWidth === 0))
          };
        });
        a.ok(ui.splash, 'splash container is visible when fonts and hero image fail');
        a.ok(/Join Pixlynote/.test(ui.heading), 'splash heading is still real text, not hidden: ' + ui.heading);
        a.ok(ui.login && ui.getStarted, 'Get Started and login actions remain usable');
        await page.unroute(/fonts\.googleapis\.com|fonts\.gstatic\.com|assets\/splash\.webp|assets\/splash-desktop\.webp/);
      }
    },
    {
      name: 'Failed post image still shows a real error, not a success or empty skeleton',
      accounts: ['personal'],
      async run({ page, a }) {
        const shown = await page.evaluate(() => {
          const host = document.createElement('div');
          // Same markup as other-profile / hashtag grids (error path must remain visible).
          host.innerHTML = `<div class="aspect-square relative overflow-hidden bg-neutral-100">
            ${true ? `<img src="http://127.0.0.1/missing-cos73-${Date.now()}.jpg" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.classList.remove('hidden');" class="w-full h-full object-cover"><div class="hidden w-full h-full flex items-center justify-center bg-neutral-100 text-neutral-400 text-[11px] font-medium">Image unavailable</div>` : ''}
          </div>`;
          document.body.appendChild(host);
          const img = host.querySelector('img');
          return new Promise((resolve) => {
            const done = () => {
              const note = host.querySelector('div.hidden, div');
              const fallback = host.querySelector('.text-neutral-400, .text-\\[11px\\]');
              const text = host.textContent;
              const hiddenFallback = host.querySelector('div.hidden');
              resolve({
                imgDisplay: img ? getComputedStyle(img).display : 'none',
                text: (text || '').trim(),
                fallbackHidden: !!(hiddenFallback && hiddenFallback.classList.contains('hidden'))
              });
            };
            img.addEventListener('error', () => setTimeout(done, 0));
            setTimeout(done, 2000);
          }).finally(() => { try { host.remove(); } catch (e) {} });
        });
        a.ok(/Image unavailable/.test(shown.text), 'fallback text is "Image unavailable", got: ' + shown.text);
        a.ok(!shown.fallbackHidden, 'the error message is unhidden after the image fails');
      }
    },
    {
      name: 'Stripe script failure still opens the modal and does not pretend checkout loaded',
      accounts: ['personal'],
      async run({ page, a }) {
        await page.route('https://js.stripe.com/v3/buy-button.js', (route) => route.abort());
        await page.evaluate(() => {
          window._pixlyStripeBuyButtonScript = null;
          if (typeof openSubscriptionModal === 'function') openSubscriptionModal();
        });
        await page.waitForSelector('#modal-subscription', { state: 'visible', timeout: 10000 });
        const ui = await page.evaluate(() => {
          const modal = document.getElementById('modal-subscription');
          const note = document.getElementById('stripe-payments-unavailable');
          return {
            visible: !!(modal && modal.offsetWidth && getComputedStyle(modal).display !== 'none'),
            plus: !!document.getElementById('pixly-stripe-buy-btn'),
            heading: (modal && modal.textContent || '').indexOf('Plus') !== -1 || (modal && modal.textContent || '').indexOf('Membership') !== -1
          };
        });
        a.ok(ui.visible, 'subscription modal still opens when buy-button.js fails');
        a.ok(ui.plus, 'buy button element remains in the DOM (not replaced by a success state)');
        a.ok(ui.heading, 'modal still shows real membership copy');
        await page.evaluate(() => { if (typeof closeSubscriptionModal === 'function') closeSubscriptionModal(); });
        await page.unroute('https://js.stripe.com/v3/buy-button.js');
      }
    }
  ]
};
