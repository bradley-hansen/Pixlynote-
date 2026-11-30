'use strict';

/**
 * Stripe live prep (to-do #2): the app reads its public Stripe values from the Worker's GET /stripe/config.
 *  - Test mode (today): the Worker answers with the same values index.html ships, so nothing in the DOM changes.
 *  - Live mode: a complete, self-consistent live answer swaps both buy buttons and the portal link.
 *  - Misconfigured: the buy buttons are hidden and an honest "Nothing was charged" note shows; never success.
 *  - No answer / bad shape / mixed modes: the last good config (cache) or the built-in test values stay.
 * Network is an in-page fetch stub for /stripe/config only, installed per test and removed in finally.
 * All ids below are fake placeholders, not real Stripe objects.
 */

const COVERS = ['el:#stripe-payments-unavailable', 'el:#pixly-stripe-buy-btn', 'el:#pixly-stripe-business-buy-btn', 'el:#btn-stripe-billing-portal'];
const LIVE = { ok: true, mode: 'live', publishableKey: 'pk_live_FAKEfake000test', plusBuyButtonId: 'buy_btn_FAKELIVEPLUS01', businessBuyButtonId: 'buy_btn_FAKELIVEBIZ001', portalUrl: 'https://billing.stripe.com/p/login/FAKELIVE0001' };
const CACHE_KEY = 'pixly_stripe_public_config';

function snapshot(page) {
  return page.evaluate(() => {
    const b = (id) => { const el = document.getElementById(id); return el ? { pk: el.getAttribute('publishable-key'), btn: el.getAttribute('buy-button-id'), unavailable: el.hasAttribute('data-stripe-unavailable'), display: getComputedStyle(el).display, cls: el.className, ref: el.getAttribute('client-reference-id'), wired: el.dataset.checkoutWired || '', tag: el.tagName.toLowerCase(), mark: el.__t88mark || '' } : null; };
    const note = document.getElementById('stripe-payments-unavailable');
    return {
      plus: b('pixly-stripe-buy-btn'), biz: b('pixly-stripe-business-buy-btn'),
      portal: document.getElementById('btn-stripe-billing-portal').getAttribute('href'),
      portalVar: window.STRIPE_BILLING_PORTAL_URL,
      noteHidden: !note || note.classList.contains('hidden'), noteText: note ? note.textContent.trim() : '',
      cache: localStorage.getItem('pixly_stripe_public_config'),
      state: window._stripePublicConfigState || ''
    };
  });
}

// Installs a fetch stub for /stripe/config only. mode: {json} | 'reject' | 'notjson'.
async function stubConfig(page, answer) {
  await page.evaluate((ans) => {
    if (!window.__t88origFetch) window.__t88origFetch = window.fetch;
    const orig = window.__t88origFetch;
    window.__t88calls = 0;
    window.fetch = function (url, opts) {
      if (String(url).endsWith('/stripe/config')) {
        window.__t88calls++;
        if (ans === 'reject') return Promise.reject(new TypeError('Failed to fetch'));
        if (ans === 'notjson') return Promise.resolve(new Response('<html>bad gateway</html>', { status: 502 }));
        return Promise.resolve(new Response(JSON.stringify(ans), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      return orig.apply(this, arguments);
    };
  }, answer);
}

async function load(page) { return page.evaluate(() => window.loadStripePublicConfig(true)); }

// Puts the built-in test values back (through the same public path) and restores fetch + cache.
async function restore(page, builtin, cacheBefore) {
  await page.evaluate(async ({ cfg, cache }) => {
    const orig = window.__t88origFetch;
    if (orig) {
      window.fetch = function (url) {
        if (String(url).endsWith('/stripe/config')) return Promise.resolve(new Response(JSON.stringify(cfg), { status: 200 }));
        return orig.apply(this, arguments);
      };
      try { await window.loadStripePublicConfig(true); } catch (e) {}
      window.fetch = orig; window.__t88origFetch = null;
    }
    if (cache == null) localStorage.removeItem('pixly_stripe_public_config'); else localStorage.setItem('pixly_stripe_public_config', cache);
    try { closeSubscriptionModal(); } catch (e) {}
  }, { cfg: builtin, cache: cacheBefore }).catch(() => {});
}

async function builtinConfig(page) {
  return page.evaluate(() => ({
    ok: true, mode: 'test',
    publishableKey: document.getElementById('pixly-stripe-buy-btn').getAttribute('publishable-key'),
    plusBuyButtonId: document.getElementById('pixly-stripe-buy-btn').getAttribute('buy-button-id'),
    businessBuyButtonId: document.getElementById('pixly-stripe-business-buy-btn').getAttribute('buy-button-id'),
    portalUrl: document.getElementById('btn-stripe-billing-portal').getAttribute('href')
  }));
}

function withSuite(fn) {
  return async (ctx) => {
    const { page } = ctx;
    await ctx.h.closeOverlays(page);
    const cacheBefore = await page.evaluate((k) => localStorage.getItem(k), CACHE_KEY);
    const builtin = await builtinConfig(page);
    try { await fn(ctx, builtin); } finally { await restore(page, builtin, cacheBefore); }
  };
}

module.exports = {
  name: 'Stripe public config (live prep)',
  tests: [
    {
      name: 'Shipped values are test mode; the harness Worker (no /stripe/config) leaves them untouched and shows no payments note',
      accounts: ['personal', 'business', 'pixlynote'],
      covers: COVERS,
      run: withSuite(async ({ page, a }, builtin) => {
        a.match(builtin.publishableKey, /^pk_test_/, 'built-in publishable key is test');
        a.match(builtin.plusBuyButtonId, /^buy_btn_/, 'built-in Plus buy button id');
        a.match(builtin.businessBuyButtonId, /^buy_btn_/, 'built-in Business buy button id');
        a.match(builtin.portalUrl, /^https:\/\/billing\.stripe\.com\/p\/login\/test_/, 'built-in portal is the test portal');
        await page.evaluate((k) => localStorage.removeItem(k), CACHE_KEY);
        const st = await load(page); // real harness mock Worker: {ok:true, debug_code} for unknown routes
        a.equal(st, 'builtin', 'an answer without mode/ids is ignored');
        const s = await snapshot(page);
        a.equal(s.plus.pk, builtin.publishableKey, 'Plus key unchanged');
        a.equal(s.biz.btn, builtin.businessBuyButtonId, 'Business id unchanged');
        a.equal(s.portal, builtin.portalUrl, 'portal unchanged');
        a.ok(s.noteHidden, 'no "payments unavailable" note');
        a.ok(!s.plus.unavailable && !s.biz.unavailable, 'buy buttons not marked unavailable');
      })
    },
    {
      name: 'Test-mode answer equal to the shipped values: applied and cached, but the very same buy button elements stay (no visible change)',
      accounts: ['personal'],
      covers: COVERS,
      run: withSuite(async ({ page, a }, builtin) => {
        await page.evaluate(() => { document.getElementById('pixly-stripe-buy-btn').__t88mark = 'p'; document.getElementById('pixly-stripe-business-buy-btn').__t88mark = 'b'; });
        await stubConfig(page, builtin);
        a.equal(await load(page), 'applied', 'test config applied');
        const s = await snapshot(page);
        a.equal(s.plus.mark, 'p', 'Plus element not replaced');
        a.equal(s.biz.mark, 'b', 'Business element not replaced');
        a.equal(s.portal, builtin.portalUrl, 'portal unchanged');
        a.ok(s.noteHidden, 'no note');
        a.equal(JSON.parse(s.cache).publishableKey, builtin.publishableKey, 'good config cached');
      })
    },
    {
      name: 'Complete live answer: both buy buttons carry the live key and ids (same id, classes and stamps), portal link and fallback URL are live',
      accounts: ['personal', 'business'],
      covers: COVERS,
      run: withSuite(async ({ page, a }) => {
        await page.evaluate(() => { try { openSubscriptionModal(); } catch (e) {} });
        await page.waitForTimeout(150);
        const before = await snapshot(page);
        await stubConfig(page, LIVE);
        a.equal(await load(page), 'applied', 'live config applied');
        const s = await snapshot(page);
        for (const [k, id] of [['plus', LIVE.plusBuyButtonId], ['biz', LIVE.businessBuyButtonId]]) {
          a.equal(s[k].tag, 'stripe-buy-button', k + ' is still a Stripe buy button');
          a.equal(s[k].pk, LIVE.publishableKey, k + ' live publishable key');
          a.equal(s[k].btn, id, k + ' live buy button id');
          a.equal(s[k].cls, before[k].cls, k + ' classes kept');
          a.equal(s[k].ref, before[k].ref, k + ' client-reference-id stamp kept');
          a.equal(s[k].wired, before[k].wired, k + ' checkout wiring re-applied as before');
        }
        a.equal(s.portal, LIVE.portalUrl, 'portal link is live');
        a.equal(s.portalVar, LIVE.portalUrl, 'portal fallback URL is live');
        a.ok(s.noteHidden, 'no note');
        a.equal(JSON.parse(s.cache).mode, 'live', 'live config cached');
      })
    },
    {
      name: 'FAIL SAFE: Worker says misconfigured -> buy buttons hidden, honest "Nothing was charged" note, cache dropped, no success toast or Plus',
      accounts: ['personal'],
      covers: COVERS,
      run: withSuite(async ({ page, a }, builtin) => {
        await page.evaluate((c) => localStorage.setItem('pixly_stripe_public_config', JSON.stringify(c)), LIVE);
        const plusBefore = await page.evaluate(() => !!(state.currentUser && state.currentUser.isPlus));
        await page.evaluate(() => {
          window.__t88toasts = []; window.__t88toastOrig = window.showToast;
          const o = window.__t88toastOrig;
          window.showToast = function (m) { window.__t88toasts.push(String(m || '')); try { return o && o.apply(this, arguments); } catch (e) {} };
          try { openSubscriptionModal(); } catch (e) {}
        });
        try {
          await page.waitForTimeout(150);
          for (const err of ['stripe_misconfigured', 'stripe_not_configured']) {
            await stubConfig(page, { ok: false, mode: 'live', error: err });
            a.equal(await load(page), 'unavailable', err + ' -> unavailable');
            const s = await snapshot(page);
            a.ok(s.plus.unavailable && s.biz.unavailable, err + ': both buy buttons marked unavailable');
            a.equal(s.plus.display, 'none', err + ': Plus buy button hidden');
            a.equal(s.biz.display, 'none', err + ': Business buy button hidden');
            a.ok(!s.noteHidden, err + ': note shown');
            a.match(s.noteText, /Nothing was charged/, err + ': note says nothing was charged');
            a.equal(s.cache, null, err + ': last good config dropped (no stale live/test values)');
            a.equal(s.portal, builtin.portalUrl, err + ': portal left as it was');
          }
          const toasts = await page.evaluate(() => window.__t88toasts.slice());
          a.ok(!toasts.some((t) => /success|welcome|you're now|upgraded|thank/i.test(t)), 'no success toast: ' + JSON.stringify(toasts));
          a.equal(await page.evaluate(() => !!(state.currentUser && state.currentUser.isPlus)), plusBefore, 'Plus state untouched');
          // Once the Worker is fixed, the buttons come back.
          await stubConfig(page, builtin);
          a.equal(await load(page), 'applied', 'fixed config applied');
          const s2 = await snapshot(page);
          a.ok(s2.noteHidden && !s2.plus.unavailable && !s2.biz.unavailable, 'buttons back, note gone');
        } finally {
          await page.evaluate(() => { if (window.__t88toastOrig) { window.showToast = window.__t88toastOrig; window.__t88toastOrig = null; } });
        }
      })
    },
    {
      name: 'FAIL SAFE: mixed-mode or incomplete answers, network errors and non-JSON never change payments; last good config or built-ins stay',
      accounts: ['personal'],
      covers: COVERS,
      run: withSuite(async ({ page, a }, builtin) => {
        const bad = [
          ['live mode with test publishable key', { ...LIVE, publishableKey: builtin.publishableKey }],
          ['test mode with live publishable key', { ...builtin, publishableKey: LIVE.publishableKey }],
          ['live mode with test portal', { ...LIVE, portalUrl: builtin.portalUrl }],
          ['portal not on billing.stripe.com', { ...LIVE, portalUrl: 'https://evil.example/p/login/x' }],
          ['missing Plus buy button', { ...LIVE, plusBuyButtonId: '' }],
          ['Business id not a buy button', { ...LIVE, businessBuyButtonId: 'price_123' }],
          ['unknown mode', { ...LIVE, mode: 'prod' }],
          ['ok:false without a mode', { ok: false, error: 'stripe_misconfigured' }],
          ['harness-style ok:true without fields', { ok: true, debug_code: 'x' }],
          ['network error', 'reject'],
          ['non-JSON 502', 'notjson']
        ];
        for (const withCache of [false, true]) {
          for (const [label, ans] of bad) {
            if (withCache) await page.evaluate((c) => localStorage.setItem('pixly_stripe_public_config', JSON.stringify(c)), builtin);
            else await page.evaluate(() => localStorage.removeItem('pixly_stripe_public_config'));
            await stubConfig(page, ans);
            const st = await load(page);
            a.equal(st, withCache ? 'cached' : 'builtin', label + (withCache ? ' (cache)' : ' (no cache)'));
            const s = await snapshot(page);
            a.equal(s.plus.pk, builtin.publishableKey, label + ': Plus key stays test');
            a.equal(s.plus.btn, builtin.plusBuyButtonId, label + ': Plus id stays');
            a.equal(s.biz.btn, builtin.businessBuyButtonId, label + ': Business id stays');
            a.equal(s.portal, builtin.portalUrl, label + ': portal stays');
            a.ok(s.noteHidden && !s.plus.unavailable, label + ': payments not hidden');
          }
        }
        // A tampered cache that mixes modes is never applied either.
        await page.evaluate((c) => localStorage.setItem('pixly_stripe_public_config', JSON.stringify(c)), { ...LIVE, portalUrl: builtin.portalUrl });
        await stubConfig(page, 'reject');
        a.equal(await load(page), 'builtin', 'mixed-mode cache ignored');
        a.equal((await snapshot(page)).plus.pk, builtin.publishableKey, 'still test key');
      })
    }
  ]
};
