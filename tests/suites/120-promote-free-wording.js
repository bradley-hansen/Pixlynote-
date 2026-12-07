'use strict';

/**
 * Promote modal wording for free-list vs paid accounts (t1948u).
 * Free-list accounts already skip Stripe; this only changes the copy they see.
 * Worker checkout is stubbed. Stripe is never contacted and nothing is paid.
 */

const fs = require('fs');
const path = require('path');
const fx = require('../helpers/showcase-promote-fixtures');

const SHOTS = path.join(__dirname, '..', '..', '..', 'promote-free-wording-notes', 'shots');

async function start(ctx) {
  const { page, h, account } = ctx;
  const port = Number(new URL(page.url()).port);
  await h.loadApp(page, { port });
  await h.loginAs(page, account);
  await fx.seedShowcaseAndPromos(page, { promoteOwn: false, promoteOther: false });
  await h.hideToasts(page).catch(() => {});
  return port;
}

async function openModal(page, { free }) {
  await page.evaluate((free) => {
    window.__pixlyPromoteFree = !!free;
    if (typeof closePromoteModal === 'function') closePromoteModal();
    openPromoteModal('post', 3002);
    if (typeof paintPromoteCheckoutCopy === 'function') paintPromoteCheckoutCopy();
  }, free);
  await page.waitForFunction(() => {
    const m = document.getElementById('modal-promote');
    return !!(m && !m.classList.contains('hidden') && m.style.display !== 'none');
  }, { timeout: 5000 });
}

async function modalCopy(page) {
  return page.evaluate(() => {
    const t = (id) => (document.getElementById(id) || {}).textContent || '';
    const legal = ((document.getElementById('promote-pay-note') || {}).parentElement || {}).textContent || '';
    return {
      btn: t('btn-promote-checkout'),
      pay: t('promote-pay-note'),
      legal: legal,
      amount: t('promote-amount-label'),
      views: t('promote-views')
    };
  });
}

async function shot(page, name, width) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.setViewportSize({ width: width, height: width === 390 ? 844 : 800 });
  await page.waitForTimeout(200);
  const dest = path.join(SHOTS, name + '.png');
  const modal = page.locator('#modal-promote');
  try {
    await modal.screenshot({ path: dest });
  } catch (e) {
    await page.screenshot({ path: dest, fullPage: false });
  }
  return dest;
}

async function restoreViewport(page) {
  try { await page.setViewportSize({ width: 390, height: 844 }); } catch (e) {}
}

module.exports = {
  name: 'Promote free-list wording',
  tests: [
    {
      name: 'Free-list accounts see free wording, skip checkout, and the post shows Active',
      accounts: ['personal'],
      covers: ['el:#btn-promote-checkout', 'handler:startPromoteCheckout', 'handler:openPromoteModal', 'handler:paintPromoteCheckoutCopy', 'handler:isPromoteFreeListed', 'handler:loadPromoteFreeStatus'],
      async run(ctx) {
        const { page, h, a } = ctx;
        await start(ctx);
        await openModal(page, { free: true });

        const copy = await modalCopy(page);
        a.ok(copy.btn === 'Promote for free', 'Button says Promote for free: ' + JSON.stringify(copy.btn));
        a.ok(copy.pay === 'Free — you won\'t be charged.', 'Stripe line replaced with free notice: ' + JSON.stringify(copy.pay));
        a.ok(!/Payment is handled by Stripe/.test(copy.legal) && !/Continue to secure checkout/.test(copy.btn) && !/Opening secure checkout/.test(copy.btn), 'Paid checkout wording is hidden');
        a.ok(/no refunds/i.test(copy.legal) && /keeps running at no extra cost/i.test(copy.legal), 'The rest of the legal copy is unchanged');
        a.ok(copy.amount === '$25' && /1,500/.test(copy.views), 'Budget and views are unchanged');

        await page.click('#btn-promote-preset-100');
        const afterPreset = await modalCopy(page);
        a.ok(afterPreset.btn === 'Promote for free', 'Slider/presets keep the free button, with no dollar checkout label');
        a.ok(/7,000/.test(afterPreset.views), 'The $100 preset still updates guaranteed views');
        await page.click('#btn-promote-preset-25');

        await shot(page, 'free-modal-phone-390', 390);
        await shot(page, 'free-modal-desktop-1280', 1280);
        await restoreViewport(page);

        const calls = [];
        let busy = '';
        await page.route(/\/promote\/checkout/, async (route) => {
          calls.push(JSON.parse(route.request().postData() || '{}'));
          busy = await page.evaluate(() => (document.getElementById('btn-promote-checkout') || {}).textContent || '');
          await page.waitForTimeout(80);
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ok: true, free: true, plan: { amount: 25, durationHours: 72, targetImpressions: 1500, tier: 'explore' } }),
            headers: { 'Access-Control-Allow-Origin': '*' }
          });
        });
        await page.evaluate(() => {
          window.__pixlyNav = [];
          window.__pixlyPromoteIdToken = async () => 'test-id-token-not-real-0123456789';
          window.__pixlyPromoteNavigate = (u) => window.__pixlyNav.push(u);
          window.__toasts = [];
          const st = window.showToast;
          window.showToast = (m) => { window.__toasts.push(m); };
          window.__restoreToast = () => { window.showToast = st; };
        });
        await page.click('#btn-promote-checkout');
        await page.waitForFunction(() => document.getElementById('modal-promote').classList.contains('hidden'), { timeout: 5000 });
        const after = await page.evaluate(() => ({
          nav: (window.__pixlyNav || []).slice(),
          hidden: document.getElementById('modal-promote').classList.contains('hidden'),
          toasts: (window.__toasts || []).slice(),
          state: typeof promoteButtonState === 'function' ? promoteButtonState('post', 3002) : '',
          rec: typeof getPromotion === 'function' ? getPromotion('post', 3002) : null
        }));
        a.ok(calls.length === 1 && !calls[0].url, 'One checkout request, no Stripe session URL');
        a.ok(busy === 'Starting promotion…', 'Busy label is Starting promotion…, not Opening secure checkout: ' + JSON.stringify(busy));
        a.ok(after.nav.length === 0 && after.hidden, 'No Stripe redirect; the modal closes');
        a.ok(after.toasts.some((m) => /No charge/.test(m) || /promot/i.test(m)), 'Toast confirms the promotion started with no charge');
        a.ok(after.state === 'insights' && after.rec && after.rec.isPromoted === true, 'The post is now promoted');

        await page.evaluate(() => openPromoteInsights('post', 3002));
        await page.waitForFunction(() => {
          const m = document.getElementById('modal-promote-insights');
          return !!(m && !m.classList.contains('hidden'));
        }, { timeout: 5000 });
        const status = await page.evaluate(() => (document.getElementById('promote-insights-status') || {}).textContent || '');
        a.ok(status === 'Active', 'Insights shows Active: ' + JSON.stringify(status));
        await page.evaluate(() => { window.__restoreToast(); closePromoteInsights(); });
        await page.unroute(/\/promote\/checkout/).catch(() => {});
      }
    },
    {
      name: 'Paid accounts keep checkout wording and still go to stubbed Stripe checkout',
      accounts: ['personal'],
      covers: ['el:#btn-promote-checkout', 'el:#promote-error', 'handler:startPromoteCheckout'],
      async run(ctx) {
        const { page, a } = ctx;
        await start(ctx);
        await openModal(page, { free: false });

        const copy = await modalCopy(page);
        a.ok(copy.btn === 'Continue to secure checkout · $25', 'Paid button is unchanged: ' + JSON.stringify(copy.btn));
        a.ok(copy.pay === 'Payment is handled by Stripe.', 'Stripe line is unchanged');
        a.ok(!/Promote for free/.test(copy.btn) && !/Free —/.test(copy.pay) && !/won't be charged/.test(copy.pay), 'Free wording is not shown');

        await page.click('#btn-promote-preset-100');
        const at100 = await modalCopy(page);
        a.ok(at100.btn === 'Continue to secure checkout · $100', 'Paid button still follows the amount');
        await page.click('#btn-promote-preset-25');

        await shot(page, 'paid-modal-phone-390', 390);
        await shot(page, 'paid-modal-desktop-1280', 1280);
        await restoreViewport(page);

        const calls = [];
        await page.route(/\/promote\/checkout/, async (route) => {
          calls.push(JSON.parse(route.request().postData() || '{}'));
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ok: true, url: 'https://checkout.stripe.com/c/pay/cs_test_promote_free_wording' }),
            headers: { 'Access-Control-Allow-Origin': '*' }
          });
        });
        await page.evaluate(() => {
          window.__pixlyNav = [];
          window.__pixlyPromoteIdToken = async () => 'test-id-token-not-real-0123456789';
          window.__pixlyPromoteNavigate = (u) => window.__pixlyNav.push(u);
        });
        await page.click('#btn-promote-checkout');
        await page.waitForFunction(() => (window.__pixlyNav || []).length > 0, { timeout: 5000 });
        const after = await page.evaluate(() => ({
          nav: (window.__pixlyNav || []).slice(),
          promo: typeof getPromotion === 'function' ? getPromotion('post', 3002) : null,
          open: !document.getElementById('modal-promote').classList.contains('hidden')
        }));
        a.ok(calls.length === 1 && calls[0].amount === 25, 'Paid checkout still posts the amount');
        a.ok(after.nav.length === 1 && /^https:\/\/checkout\.stripe\.com\//.test(after.nav[0]), 'Goes to stubbed Stripe checkout, nothing is paid');
        a.ok(!after.promo || after.promo.isPromoted !== true, 'Starting checkout marks nothing promoted');
        await page.unroute(/\/promote\/checkout/).catch(() => {});
      }
    }
  ]
};
