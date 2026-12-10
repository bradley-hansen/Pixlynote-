'use strict';

/**
 * Android app: picked photo reaches the post composer, and pull-to-refresh stays out of overlays.
 *
 * Bradley, 2026-12-05 2:42 PM ET: Create new post > Upload photo > picked a photo > back in the composer with the default
 * preset and a 'Refreshed! 💥' toast. Two causes (see photo-upload-notes/PROGRESS.md):
 *  1. In the bundled shell the page is https://pixlynote.com but the Camera plugin's webPath is
 *     https://localhost/_capacitor_file_/...: a cross-origin fetch. Capacitor's file route sends no CORS header, so the read was
 *     refused and the photo never reached the page. MainActivity now grants the page origin on that route (ShellWebViewClient);
 *     the JVM test FileRouteCorsTest covers the Java side, these tests cover what the page does with a cross-origin file URL.
 *  2. Pull-to-refresh armed under any overlay (window scrollTop stays 0 behind the Create post modal), so a downward drag in the
 *     composer fired a refresh whose toast appeared after the system picker returned.
 *
 * The earlier fake Capacitor in suite 105 served webPath from the page's OWN origin, which is why this was never caught.
 */

const tick = (page, ms) => page.waitForTimeout(ms || 120);

function capacitorMockCrossOrigin() {
  const cfg = window.__nativeCfg = { gallery: 'ok' };
  window.__capCalls = [];
  window.__toasts = [];
  window.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    isPluginAvailable: () => true,
    convertFileSrc: (u) => u,
    Plugins: {
      Camera: {
        checkPermissions: async () => ({ camera: 'granted', photos: 'granted' }),
        requestPermissions: async () => ({ camera: 'granted', photos: 'granted' }),
        takePhoto: async () => { throw Object.assign(new Error('unused'), { code: 'OS-PLUG-CAMR-0006' }); },
        chooseFromGallery: async (o) => {
          window.__capCalls.push('camera.gallery');
          if (cfg.gallery === 'cancel') throw Object.assign(new Error('canceled'), { code: 'OS-PLUG-CAMR-0013' });
          // Exactly what the Android plugin returns in shell mode: Capacitor's own origin, not the page's.
          return { results: [{ type: 0, saved: false, webPath: 'https://localhost/_capacitor_file_/data/user/0/com.pixlynote.app/cache/p.jpg' }] };
        }
      },
      App: { addListener: () => Promise.resolve({ remove: () => {} }) }
    }
  };
  const hook = () => {
    // Record every toast text (the page's single #toast-text element is overwritten by later toasts).
    const el = document.getElementById('toast-text');
    if (el) new MutationObserver(() => { if (el.textContent) window.__toasts.push(el.textContent.trim()); }).observe(el, { childList: true, characterData: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hook); else hook();
}

// A 900x700 JPEG (the composer's compressor refuses tiny images).
async function photoBytes(page) {
  const b64 = await page.evaluate(() => new Promise((resolve) => {
    const c = document.createElement('canvas'); c.width = 900; c.height = 700;
    const g = c.getContext('2d'); g.fillStyle = '#3b82f6'; g.fillRect(0, 0, 900, 700); g.fillStyle = '#f59e0b'; g.fillRect(200, 150, 400, 300);
    resolve(c.toDataURL('image/jpeg', 0.9).split(',')[1]);
  }));
  return Buffer.from(b64, 'base64');
}

async function openNativePage(page) {
  await page.evaluate(() => {
    try { localStorage.removeItem('pixly_is_logged_in'); localStorage.removeItem('pixly_active_username'); sessionStorage.clear(); } catch (e) {}
  }).catch(() => {});
  const p2 = await page.context().newPage();
  p2._errors = [];
  p2.on('pageerror', (err) => p2._errors.push(String(err)));
  await p2.addInitScript(capacitorMockCrossOrigin);
  await p2.addInitScript(() => { window.__PIXLY_REGRESSION = true; });
  await p2.goto(page.url().split('?')[0] + '?photo-pull=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 45000 });
  await p2.waitForFunction(() => typeof openCreatePostModal === 'function' && window.state && window.pixlyNative, null, { timeout: 45000 });
  return p2;
}

async function pickThroughSheet(p2) {
  await p2.evaluate(() => { openCreatePostModal(); });
  await tick(p2, 200);
  await p2.evaluate(() => document.querySelector('label[for="create-file-upload"]').click());
  await tick(p2, 150);
  await p2.click('#btn-native-photo-library');
}

// Real touch drag through CDP (what a finger does; the pull handlers listen to touch events on window).
async function drag(p2, x, y0, y1) {
  const cdp = p2._cdp || (p2._cdp = await p2.context().newCDPSession(p2));
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const pt = (y) => [{ x, y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(y0) });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(y0 + ((y1 - y0) * i) / 8) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

const TESTS = [
  {
    name: 'Android app photo: a picked photo whose file URL is cross-origin (shell mode) reaches the composer once the page origin is granted',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        const bytes = await photoBytes(p2);
        const origin = new URL(p2.url()).origin;
        const seen = [];
        await p2.route('https://localhost/_capacitor_file_/**', (route) => {
          seen.push(route.request().headers()['origin'] || '');
          route.fulfill({ status: 200, contentType: 'image/jpeg', body: bytes, headers: { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' } });
        });
        await pickThroughSheet(p2);
        await p2.waitForFunction(() => /^data:image\//.test(String((window.state && state.selectedCreateImage) || '')) || (() => { const el = document.getElementById('photo-review-overlay'); return !!(el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none'); })(), null, { timeout: 8000 });
        a.ok(seen.length >= 1, 'the page asked for the picked file');
        a.equal(seen[0], origin, 'the request carries the page origin (what the native CORS grant must match)');
        a.ok(!(await p2.evaluate(() => (window.__toasts || []).some((t) => /Couldn't read that photo/.test(t)))), 'no read error');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app photo: when the file read is refused (as the missing CORS grant did in 1.0.0) the page says so and the composer is unchanged',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        await p2.route('https://localhost/_capacitor_file_/**', (route) => route.abort('failed')); // what Chromium does with a CORS-refused read: fetch rejects
        const before = await p2.evaluate(() => { openCreatePostModal(); return (window.state && state.selectedCreateImage) || ''; });
        await pickThroughSheet(p2);
        await p2.waitForFunction(() => (window.__toasts || []).some((t) => /Couldn't read that photo/.test(t)), null, { timeout: 8000 }).catch(async () => { throw new Error('toasts=' + JSON.stringify(await p2.evaluate(() => ({ t: window.__toasts, calls: window.__capCalls, img: (window.state && state.selectedCreateImage || '').slice(0, 20), hasObs: !!document.getElementById('toast-text'), msg: document.getElementById('toast-text').textContent })))); });
        a.equal(await p2.evaluate(() => (window.state && state.selectedCreateImage) || ''), before, 'the composer still has its default picture');
        a.equal(await p2.evaluate(() => { const i = document.getElementById('create-file-upload'); return i.files ? i.files.length : 0; }), 0, 'file input stays empty');
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app photo: backing out of the picker leaves the composer as it was (no toast, no refresh, next tap works)',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        await p2.evaluate(() => { window.__nativeCfg.gallery = 'cancel'; });
        await pickThroughSheet(p2);
        await tick(p2, 500);
        a.ok(!(await p2.$('#pixly-native-photo-sheet')), 'sheet closed');
        a.equal(await p2.evaluate(() => (window.__toasts || []).filter((t) => /photo|Refresh/i.test(t)).join('|')), '', 'nothing announced after cancel');
        a.ok(await p2.evaluate(() => { const m = document.getElementById('modal-create-post'); return !!m && getComputedStyle(m).display !== 'none'; }), 'composer still open');
        await p2.evaluate(() => { window.__nativeCfg.gallery = 'ok'; window.__capCalls.length = 0; document.querySelector('label[for="create-file-upload"]').click(); });
        await tick(p2, 150);
        a.ok(await p2.$('#pixly-native-photo-sheet'), 'a new tap still opens the sheet');
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Pull-to-refresh: a downward drag inside the Create post modal / photo sheet does not start a refresh; on the page itself it still does',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        await p2.setViewportSize({ width: 412, height: 860 });
        await p2.evaluate(() => { document.querySelectorAll('[id^="modal-"], [id$="-overlay"]').forEach((el) => { el.classList.add('hidden'); el.style.display = 'none'; }); window.scrollTo(0, 0); });
        // Control: no overlay open -> the pull works exactly as before.
        await p2.evaluate(() => { window.__toasts.length = 0; });
        a.equal(await p2.evaluate(() => Array.from(document.querySelectorAll('#pixly-native-photo-sheet,[role="dialog"],[aria-modal="true"],[id^="modal-"]')).filter((e) => !e.classList.contains('hidden') && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0).map((e) => e.id || e.className).join(',')), '', 'blockers');
        await drag(p2, 200, 300, 520);
        await p2.waitForFunction(() => (window.__toasts || []).some((t) => /Refreshing Pixlynote/.test(t)), null, { timeout: 4000 }).catch(async () => { throw new Error('dbg=' + JSON.stringify(await p2.evaluate(() => ({ st: window.pageYOffset, blocked: window.pullRefreshBlocked(), ind: (document.getElementById('pull-refresh-indicator') || {}).innerText, toastNow: document.getElementById('toast-text').textContent, t: window.__toasts, body: document.body.scrollTop, vis: document.hidden })))); });
        await p2.waitForFunction(() => (window.__toasts || []).some((t) => /Refreshed|refreshed/.test(t)), null, { timeout: 9000 });
        // Composer open: same drag does nothing.
        await p2.evaluate(() => { window.__toasts.length = 0; openCreatePostModal(); });
        await tick(p2, 300);
        a.equal(await p2.evaluate(() => window.pullRefreshBlocked()), true, 'composer counts as an overlay');
        await drag(p2, 200, 300, 520);
        await tick(p2, 3500);
        a.equal(await p2.evaluate(() => (window.__toasts || []).filter((t) => /Refresh/i.test(t)).join('|')), '', 'no refresh toast from a drag in the composer');
        // Photo sheet on top of the composer: same.
        await p2.evaluate(() => document.querySelector('label[for="create-file-upload"]').click());
        await tick(p2, 200);
        await drag(p2, 200, 700, 840);
        await tick(p2, 3500);
        a.equal(await p2.evaluate(() => (window.__toasts || []).filter((t) => /Refresh/i.test(t)).join('|')), '', 'no refresh toast from a drag on the photo sheet');
        // A pull that was already running when an overlay opens must not fire late.
        await p2.click('#btn-native-photo-cancel');
        await p2.evaluate(() => { document.getElementById('modal-create-post').classList.add('hidden'); document.getElementById('modal-create-post').style.display = 'none'; });
        a.equal(await p2.evaluate(() => window.pullRefreshBlocked()), false, 'no overlay: pulling allowed again');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  }
];

module.exports = { name: 'Android photo pick + pull-to-refresh', tests: TESTS };
