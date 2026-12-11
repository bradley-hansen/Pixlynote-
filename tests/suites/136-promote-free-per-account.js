'use strict';

/**
 * Promote free-list status belongs to the signed-in username (bug: it was cached for 60 s and reused after an account
 * switch), plus the Billing History wording (Google Play in the Android app, Stripe on the website).
 * Real path on purpose: window.__pixlyPromoteFree is NOT set, so loadPromoteFreeStatus() really POSTs
 * /promote/eligibility (mocked per username with page.route) and really caches.
 */
const fx = require('../helpers/showcase-promote-fixtures');
const UID = 'uid-promote-switch-suite';

function billingMock() {
  const cfg = window.__pbCfg = { promote: 'purchased', missing: [], seq: 0, owned: [], subsOwned: [] };
  const calls = window.__pbCalls = [];
  const listeners = window.__pbListeners = {};
  const purchaseOf = (productId, st, tok) => ({ productId, products: [productId], purchaseToken: tok || ('tok-promote-' + productId + '-' + (++cfg.seq) + '-' + 'x'.repeat(24)), orderId: 'GPA.9', purchaseState: st || 'purchased', acknowledged: false, autoRenewing: false, purchaseTime: 1, accountId: null, profileId: null, quantity: 1 });
  const prices = { promote_5: '$5.00', promote_25: '$25.00', promote_100: '$100.00', promote_500: '$500.00' };
  window.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    isPluginAvailable: () => true,
    convertFileSrc: (u) => u,
    Plugins: {
      PixlyBilling: {
        isAvailable: async () => ({ available: true }),
        getProducts: async () => ({ status: 'ok', products: [{ productId: 'pixlynote_plus', price: '$9.99', available: true }, { productId: 'pixlynote_business_plus', price: '$29.99', available: true }], notFound: [] }),
        purchase: async (o) => { calls.push('purchase:' + o.productId); return { status: 'canceled' }; },
        queryPurchases: async () => ({ status: 'ok', purchases: [] }),
        acknowledge: async () => ({ status: 'ok', acknowledged: true }),
        getPromoteProducts: async () => {
          calls.push('getPromoteProducts');
          const ids = ['promote_5', 'promote_25', 'promote_100', 'promote_500'];
          return { status: 'ok', products: ids.filter((i) => cfg.missing.indexOf(i) === -1).map((i) => ({ productId: i, price: prices[i], priceMicros: 1, currency: 'USD', available: true })), notFound: ids.filter((i) => cfg.missing.indexOf(i) !== -1) };
        },
        purchasePromote: async (o) => {
          calls.push('purchasePromote:' + JSON.stringify(o));
          if (cfg.promote === 'purchased') return { status: 'purchased', purchases: [purchaseOf(o.productId)] };
          if (cfg.promote === 'pending') return { status: 'pending', purchases: [purchaseOf(o.productId, 'pending')] };
          if (cfg.promote === 'already_owned') return { status: 'already_owned', purchases: [purchaseOf(o.productId, 'purchased', 'tok-earlier-' + 'y'.repeat(30))] };
          return { status: cfg.promote };
        },
        queryPromotePurchases: async () => { calls.push('queryPromotePurchases'); return { status: 'ok', purchases: cfg.owned.map((p) => purchaseOf(p.productId, 'purchased', p.token)) }; },
        consume: async (o) => { calls.push('consume:' + o.purchaseToken); return { status: 'ok', consumed: true }; },
        addListener: (ev, fn) => { listeners[ev] = fn; return Promise.resolve({ remove: () => {} }); }
      }
    }
  };
}


async function openPage(ctx, opts) {
  const { page, h, account } = ctx;
  const port = Number(new URL(page.url()).port);
  const p2 = await page.context().newPage();
  p2._errors = [];
  p2._elig = [];
  p2._rules = { acct_free: { free: true, delay: 0 }, acct_paid: { free: false, delay: 0 } };
  p2.on('pageerror', (err) => p2._errors.push(String(err)));
  if (!(opts && opts.web)) await p2.addInitScript(billingMock);
  await p2.addInitScript(() => { window.__PIXLY_REGRESSION = true; try { localStorage.removeItem('pixly_play_promote_pending'); } catch (e) {} });
  await p2.route('**/promote/eligibility', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    const rule = p2._rules[body.username] || { free: false, delay: 0 };
    p2._elig.push(body.username);
    if (rule.delay) await new Promise((r) => setTimeout(r, rule.delay));
    if (rule.fail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"ok":false}', headers: { 'Access-Control-Allow-Origin': '*' } });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, free: !!rule.free }), headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await h.loadApp(p2, { port });
  await h.loginAs(p2, account);
  await fx.seedShowcaseAndPromos(p2, { promoteOwn: false });
  await p2.evaluate(({ uid }) => {
    if (window.pixlyNative && window.pixlyNative.billing && window.pixlyNative.billing._poll) clearInterval(window.pixlyNative.billing._poll);
    const auth = { currentUser: { uid, isAnonymous: false, providerData: [], getIdToken: async () => 'firebase-id-token-' + uid } };
    window.firebase = Object.assign({}, window.firebase || {}, { auth });
    window.__pixlyNav = [];
    window.__pixlyPromoteNavigate = (u) => window.__pixlyNav.push(u);
    if (window.pixlyNative && window.pixlyNative.billing) window.pixlyNative.billing._reset();
    const mk = (id, author) => ({ id, author, authorName: author, caption: 'post ' + id, image: '', location: '', tags: [], likes: 0, isLiked: false, timestamp: '1 HOUR AGO', comments: [], audience: 'public', createdAtMs: Date.now() - 120000 });
    [mk(3101, 'acct_free'), mk(3102, 'acct_paid')].forEach((p) => { if (!state.posts.some((x) => String(x.id) === String(p.id))) state.posts.push(p); });
  }, { uid: UID });
  await h.hideToasts(p2).catch(() => {});
  return p2;
}
const tick = (p, ms) => p.waitForTimeout(ms || 200);
// Account switch as the app sees it: the signed-in username changes (and the old Promote screen is gone).
async function switchTo(p2, username) {
  await p2.evaluate((u) => { if (typeof closePromoteModal === 'function') closePromoteModal(); state.currentUser.username = u; state.isLoggedIn = true; }, username);
}
async function openFor(p2, id) { await p2.evaluate((i) => openPromoteModal('post', i), id); }
async function modalState(p2) {
  return p2.evaluate(() => {
    const vis = (el) => !!el && el.offsetParent !== null && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
    const t = (id) => ((document.getElementById(id) || {}).textContent || '').trim();
    const m = document.getElementById('modal-promote');
    const co = document.getElementById('btn-promote-checkout');
    return { open: !!m && !m.classList.contains('hidden'), slider: vis(document.getElementById('promote-amount-slider')),
      note: t('promote-pay-note'), btn: t('btn-promote-checkout'), btnDisabled: !!(co && co.disabled), free: window.isPromoteFreeListed() };
  });
}
const noErrors = (a, p2) => a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
const waitSettled = (p2) => p2.waitForFunction(() => { const b = document.getElementById('btn-promote-checkout'); return !!b && !/Checking/.test(b.textContent) && !b.disabled; }, null, { timeout: 5000 });

async function runSwitch(ctx, web) {
  const { a } = ctx;
  const p2 = await openPage(ctx, { web });
  try {
    a.equal(await p2.evaluate(() => promotePlayBilling()), !web, web ? 'website: no Google Play mode' : 'app: Google Play mode');
    const FREE_NOTE = 'Free \u2014 you won\'t be charged.';
    const paidNote = web ? 'Payment is handled by Stripe.' : 'Payment is handled by Google Play.';
    const paidBtn = web ? 'Continue to secure checkout \u00b7 $25' : 'Buy with Google Play \u00b7 $25.00';
    // 1) free-list account
    await switchTo(p2, 'acct_free');
    await openFor(p2, 3101);
    await waitSettled(p2);
    let s = await modalState(p2);
    a.ok(s.open && s.free && s.slider && s.btn === 'Promote for free' && s.note === FREE_NOTE, 'free-list account: slider + Promote for free: ' + JSON.stringify(s));
    // 2) switch to a paying account right away (well inside the old 60 s cache): the free answer must not carry over
    p2._rules.acct_paid.delay = 500;
    await switchTo(p2, 'acct_paid');
    a.equal(await p2.evaluate(() => isPromoteFreeListed()), false, 'after the switch the previous account\'s free status is gone');
    await openFor(p2, 3102);
    s = await modalState(p2);   // immediately after opening, before the Worker has answered
    a.ok(s.open && !s.free, 'paying account is not treated as free the moment Promote opens');
    a.ok(s.btn !== 'Promote for free' && s.note !== FREE_NOTE, 'paying account never shows "Promote for free" on open: ' + JSON.stringify(s));
    a.ok(s.btn === 'Checking\u2026' && !s.btnDisabled, 'until its own answer arrives the button says Checking\u2026 and is never left disabled: ' + JSON.stringify(s));
    if (!web) a.ok(!s.slider, 'app: no slider on a paying account at open');
    await waitSettled(p2);
    s = await modalState(p2);
    a.ok(!s.free && s.btn === paidBtn && s.note === paidNote && !s.btnDisabled, 'paying account: paid layout once its answer arrives: ' + JSON.stringify(s));
    a.equal(!!s.slider, web, web ? 'website keeps the slider' : 'app: no slider for a paying account');
    a.deepEqual ? a.deepEqual(p2._elig, ['acct_free', 'acct_paid'], 'one lookup per account') : a.equal(JSON.stringify(p2._elig), JSON.stringify(['acct_free', 'acct_paid']), 'one lookup per account');
    // 3) back to the free-list account
    p2._rules.acct_free.delay = 500;
    await switchTo(p2, 'acct_free');
    await openFor(p2, 3101);
    s = await modalState(p2);
    a.ok(!s.free && s.btn === 'Checking\u2026' && !s.btnDisabled, 'back on the free account: nothing carried over from the paying account, button says Checking\u2026: ' + JSON.stringify(s));
    if (!web) a.ok(!s.slider, 'app: no stale slider before the free answer');
    await waitSettled(p2);
    s = await modalState(p2);
    a.ok(s.free && s.slider && s.btn === 'Promote for free' && s.note === FREE_NOTE, 'free-list account again: slider + Promote for free: ' + JSON.stringify(s));
    // 4) same account reopened: cached for that username (no extra lookup)
    await p2.evaluate(() => closePromoteModal());
    const n = p2._elig.length;
    await openFor(p2, 3101);
    s = await modalState(p2);
    a.ok(s.free && s.slider && s.btn === 'Promote for free' && !s.btnDisabled, 'same account reopened: correct layout immediately');
    a.equal(p2._elig.length, n, 'same account reopened within a minute: answer reused, no extra lookup');
    await p2.evaluate(() => closePromoteModal());
    // 5) an answer that arrives after the switch belongs to the old account and is dropped
    p2._rules.acct_free.delay = 600;
    await p2.evaluate(() => window.loadPromoteFreeStatus(true));
    // (the call above waited for the answer); now start a slow lookup for the free account and switch away mid-flight
    p2._rules.acct_free.delay = 700;
    const slow = p2.evaluate(() => window.loadPromoteFreeStatus(true));
    await tick(p2, 150);
    await switchTo(p2, 'acct_paid');
    await slow;
    a.equal(await p2.evaluate(() => isPromoteFreeListed()), false, 'a slow free answer that lands after switching to the paying account is not applied to it');
    // 6) a failed lookup is not remembered: the next open asks again
    p2._rules.acct_paid.delay = 0; p2._rules.acct_paid.fail = true;
    const before = p2._elig.length;
    await openFor(p2, 3102); await tick(p2, 400); await p2.evaluate(() => closePromoteModal());
    p2._rules.acct_paid.fail = false;
    await openFor(p2, 3102); await tick(p2, 400);
    a.ok(p2._elig.length - before >= 2, 'a failed lookup is not cached (asked again on the next open)');
    s = await modalState(p2);
    a.ok(!s.free && s.btn === paidBtn, 'after a failed lookup the paying account still gets the paid layout');
    noErrors(a, p2);
  } finally { await p2.close(); }
}

// Tapping the buy button before this account's free-list answer arrives must not be blocked, and must not buy
// the wrong thing: the tap waits for that one answer and then follows the right path.
async function tapEarly(ctx, web, hang) {
  const { a } = ctx;
  const p2 = await openPage(ctx, { web });
  try {
    p2._checkout = [];
    await p2.route('**/promote/checkout', async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      p2._checkout.push(body.username);
      const free = body.username === 'acct_free';
      await route.fulfill({ status: free ? 200 : 500, contentType: 'application/json', body: JSON.stringify(free ? { ok: true, free: true, plan: { durationHours: 24, targetImpressions: 250 } } : { ok: false, error: 'stripe_not_configured' }), headers: { 'Access-Control-Allow-Origin': '*' } });
    });
    const who = hang ? 'acct_paid' : 'acct_free';
    if (hang) p2._rules.acct_paid = { free: false, delay: 30000 };
    else p2._rules.acct_free = { free: true, delay: 700 };
    await switchTo(p2, who);
    await openFor(p2, hang ? 3102 : 3101);
    const t0 = Date.now();
    let s = await modalState(p2);
    a.ok(s.btn === 'Checking\u2026' && !s.btnDisabled, 'before the answer: button says Checking\u2026 and is tappable: ' + JSON.stringify(s));
    await p2.evaluate(() => { window.__tapDone = null; window.startPromoteCheckout().then((r) => { window.__tapDone = { r }; }); });
    await tick(p2, 300);
    a.equal(p2._checkout.length, 0, 'the early tap waits for the answer first (no checkout request yet)');
    await p2.waitForFunction(() => window.__tapDone !== null, null, { timeout: 15000 });
    const took = Date.now() - t0;
    if (hang) {
      a.ok(took < 12000, 'a hung eligibility call is cut off (took ' + took + ' ms), the tap carries on');
      a.equal(p2._checkout.length, web ? 1 : 0, web ? 'website: carried on to checkout once' : 'app: carried on to Google Play, never a Stripe checkout');
    } else {
      a.equal(p2._checkout.length, 1, 'one checkout request once the answer arrived');
      a.equal(await p2.evaluate(() => (window.__pbCalls || []).filter((c) => /^purchasePromote/.test(c)).length), 0, 'a free-list account tapping early is never sent to Google Play');
      a.ok(p2._checkout[0] === 'acct_free', 'checkout was for the right account');
    }
    s = await modalState(p2);
    a.ok(!s.btnDisabled || (!hang && !!(await p2.evaluate(() => _promoteCheckoutBusy)) === false), 'the button is usable again afterwards: ' + JSON.stringify(s));
    noErrors(a, p2);
  } finally { await p2.close(); }
}

async function historyText(ctx, web) {
  const p2 = await openPage(ctx, { web });
  try {
    await fx.openBillingHistory(p2, ctx.h, fx.billingFixture());
    return await p2.evaluate(() => ({
      open: !document.getElementById('ac-view-billing-history').classList.contains('hidden'),
      intro: document.querySelector('#ac-view-billing-history p').textContent.trim(),
      play: typeof promotePlayBilling === 'function' && promotePlayBilling()
    }));
  } finally { await p2.close(); }
}

module.exports = {
  name: 'Promote free status per account + History wording',
  tests: [
    {
      name: 'Promote free status: Android app, free-list <-> paying account switch never reuses the other account\'s status',
      accounts: ['personal'],
      covers: [],
      async run(ctx) { await runSwitch(ctx, false); }
    },
    {
      name: 'Promote free status: website, free-list <-> paying account switch never reuses the other account\'s status',
      accounts: ['personal'],
      covers: [],
      async run(ctx) { await runSwitch(ctx, true); }
    },
    {
      name: 'Promote: tapping the buy button before the free-list answer arrives waits for it, then uses the right path (app, free-list)',
      accounts: ['personal'],
      covers: [],
      async run(ctx) { await tapEarly(ctx, false, false); }
    },
    {
      name: 'Promote: a hung free-list lookup is cut off and never leaves the buy button stuck (website)',
      accounts: ['personal'],
      covers: [],
      async run(ctx) { await tapEarly(ctx, true, true); }
    },
    {
      name: 'History wording: Google Play in the Android app and Stripe on the website, in the app and on the website',
      accounts: ['personal'],
      covers: [],
      async run(ctx) {
        const { a } = ctx;
        const want = 'Purchases made with this account. Payments are processed by Google Play in the Android app and by Stripe on the website.';
        const app = await historyText(ctx, false);
        const web = await historyText(ctx, true);
        a.ok(app.open && app.play, 'History opens in the app (Google Play mode)');
        a.ok(web.open && !web.play, 'History opens on the website (no Google Play mode)');
        a.equal(app.intro, want, 'app wording');
        a.equal(web.intro, want, 'website wording');
        a.ok(!/processed by Stripe\.$/.test(app.intro), 'no longer claims Stripe processes everything');
      }
    }
  ]
};
