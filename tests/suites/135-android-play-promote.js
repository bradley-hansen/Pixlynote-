'use strict';

/**
 * Promote with Google Play in the Android app (1.0.10). The Promote button stays; inside the app, paid Promote is a
 * Google Play one-time purchase of a fixed amount ($5 / $25 / $100 / $500 = promote_5 / promote_25 / promote_100 /
 * promote_500). Free-list accounts keep the slider and promote for free. The website keeps the slider and Stripe.
 *
 * A second page gets a fake window.Capacitor with a PixlyBilling plugin (same method names and result shapes as
 * native-app/.../PixlyBillingPlugin.java) and a fake signed-in Firebase user. The Worker routes
 * (/promote/play/prepare, /promote/play/verify, /promote/checkout) are mocked with page.route.
 * Checks: success (post promoted only from the Worker's verified answer, consumed fallback), every failure path
 * (canceled, not in Play yet, refused by the Worker, pending, verify failure queued and retried, other account,
 * not started, already owned), free list, no Stripe ever inside the app, the website unchanged.
 */

const crypto = require('crypto');
const fx = require('../helpers/showcase-promote-fixtures');
const UID = 'uid-play-promote-suite';
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const ORDER = '0123456789abcdef01234567';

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
  p2._worker = [];
  p2.on('pageerror', (err) => p2._errors.push(String(err)));
  if (!(opts && opts.web)) await p2.addInitScript(billingMock);
  await p2.addInitScript(() => { window.__PIXLY_REGRESSION = true; try { localStorage.removeItem('pixly_play_promote_pending'); } catch (e) {} });
  p2._prepare = (opts && opts.prepare) || (() => ({ status: 200, body: { ok: true, orderId: '0123456789abcdef01234567', productId: 'promote_25', plan: null } }));
  p2._verify = (opts && opts.verify) || ((b) => ({ status: 200, body: { ok: true, promoted: true, extended: false, key: 'post_3002', consumed: true, plan: null } }));
  p2._checkout = (opts && opts.checkout) || (() => ({ status: 200, body: { ok: true, url: 'https://checkout.stripe.com/c/pay/cs_test_should_not_open' } }));
  const hook = (name, fnName) => p2.route('**/promote/' + name, async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    p2._worker.push({ path: name, body });
    const r = p2[fnName](body);
    await route.fulfill({ status: r.status, contentType: 'application/json', body: JSON.stringify(r.body), headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await hook('play/prepare', '_prepare');
  await hook('play/verify', '_verify');
  await hook('checkout', '_checkout');
  await h.loadApp(p2, { port });
  await h.loginAs(p2, account);
  await fx.seedShowcaseAndPromos(p2, { promoteOwn: false });
  await p2.evaluate(({ uid, free }) => {
    if (window.pixlyNative && window.pixlyNative.billing && window.pixlyNative.billing._poll) clearInterval(window.pixlyNative.billing._poll);
    const auth = { currentUser: { uid, isAnonymous: false, providerData: [], getIdToken: async () => 'firebase-id-token-' + uid } };
    window.firebase = Object.assign({}, window.firebase || {}, { auth });
    window._pixlyAuthUsername = state.currentUser.username;
    window.__pixlyPromoteFree = free;
    window.__pixlyNav = [];
    window.__pixlyPromoteNavigate = (u) => window.__pixlyNav.push(u);
    if (window.pixlyNative && window.pixlyNative.billing) window.pixlyNative.billing._reset();
  }, { uid: UID, free: !!(opts && opts.free) });
  await h.hideToasts(p2).catch(() => {});
  return p2;
}
const tick = (p, ms) => p.waitForTimeout(ms || 200);
async function openPromote(p2, amount) {
  await p2.evaluate(() => { if (typeof loadPromoteFreeStatus === 'function') loadPromoteFreeStatus(true); });
  await p2.evaluate(() => openPromoteModal('post', 3002));
  await tick(p2, 300);
  if (amount) { await p2.click('#btn-promote-preset-' + amount); await tick(p2, 100); }
}
async function modalState(p2) {
  return p2.evaluate(() => {
    const vis = (el) => !!el && el.offsetParent !== null && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
    const t = (id) => ((document.getElementById(id) || {}).textContent || '').trim();
    const m = document.getElementById('modal-promote');
    return {
      open: !!m && !m.classList.contains('hidden'),
      slider: vis(document.getElementById('promote-amount-slider')),
      range: vis((document.getElementById('promote-amount-min') || {}).parentElement),
      presets: [5, 25, 100, 500].map((a) => { const b = document.getElementById('btn-promote-preset-' + a); return { amt: b && b.getAttribute('data-amount'), txt: b && b.textContent.trim(), dis: !!(b && b.disabled), vis: vis(b) }; }),
      note: t('promote-pay-note'), btn: t('btn-promote-checkout'), err: t('promote-error'), amount: m && m.getAttribute('data-amount'),
      promoted: !!(window._pixlyPromos.get('post_3002') || {}).isPromoted,
      calls: (window.__pbCalls || []).slice(), nav: (window.__pixlyNav || []).slice(),
      pending: localStorage.getItem('pixly_play_promote_pending')
    };
  });
}
async function toastText(p2) { return p2.evaluate(() => ((document.getElementById('toast-text') || {}).textContent || '').trim()); }
const deq = (a, x, y, msg) => a.equal(JSON.stringify(x), JSON.stringify(y), msg);
const noErrors = (a, p2) => a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
async function resetAttempt(p2) {
  await p2.evaluate(() => {
    window._pixlyPromos.delete('post_3002');
    const p = getPostById(3002); if (p) { delete p.isPromoted; }
    window.__pbCalls.length = 0;
    const e = document.getElementById('promote-error'); if (e) { e.textContent = ''; e.classList.add('hidden'); }
    try { localStorage.removeItem('pixly_play_promote_pending'); } catch (e2) {}
  });
  p2._worker.length = 0;
}

module.exports = {
  name: 'Android app Promote with Google Play',
  tests: [
    {
      name: 'Play Promote: on the website the Promote button, slider and Stripe checkout are unchanged (no channel, no Google Play)',
      accounts: ['personal'],
      covers: [],
      async run(ctx) {
        const { a } = ctx;
        const p2 = await openPage(ctx, { web: true });
        try {
          await p2.evaluate(() => openPostDetailModal(3002));
          await tick(p2);
          const btn = await p2.evaluate(() => { const b = document.getElementById('btn-modal-promote-post'); return { vis: !!b && b.offsetParent !== null, txt: b && b.textContent.trim() }; });
          a.ok(btn.vis && /Promote/.test(btn.txt), 'Promote button shows on my own post');
          await p2.evaluate(() => { if (typeof closePostDetailModal === 'function') closePostDetailModal(); });
          await openPromote(p2);
          const s = await modalState(p2);
          a.ok(s.open && s.slider && s.range, 'slider shown on the website');
          a.equal(s.note, 'Payment is handled by Stripe.', 'Stripe wording on the website');
          a.ok(/^Continue to secure checkout · \$25$/.test(s.btn), 'Stripe checkout button: ' + s.btn);
          a.equal(await p2.evaluate(() => promotePlayBilling()), false, 'no Google Play mode on the website');
          await p2.click('#btn-promote-checkout');
          await tick(p2, 400);
          const c = p2._worker.filter((x) => x.path === 'checkout');
          a.equal(c.length, 1, 'website calls /promote/checkout');
          a.ok(!('channel' in c[0].body), 'no channel field on the website');
          a.equal(p2._worker.filter((x) => x.path.startsWith('play/')).length, 0, 'no Play routes on the website');
          const nav = await p2.evaluate(() => window.__pixlyNav.slice());
          a.ok(nav.length === 1 && /^https:\/\/checkout\.stripe\.com\//.test(nav[0]), 'website still goes to Stripe Checkout');
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play Promote: in the app the Promote button stays; the modal shows fixed Google Play amounts and Google Play wording',
      accounts: ['personal'],
      covers: [],
      async run(ctx) {
        const { a } = ctx;
        const p2 = await openPage(ctx);
        try {
          a.equal(await p2.evaluate(() => promotePlayBilling()), true, 'Google Play mode in the app');
          await p2.evaluate(() => openPostDetailModal(3002));
          await tick(p2);
          const btn = await p2.evaluate(() => { const b = document.getElementById('btn-modal-promote-post'); return { vis: !!b && b.offsetParent !== null && getComputedStyle(b).display !== 'none', txt: b && b.textContent.trim() }; });
          a.ok(btn.vis && /Promote/.test(btn.txt), 'Promote button still shows on my own post in the app');
          await p2.click('#btn-modal-promote-post');
          await tick(p2, 400);
          let s = await modalState(p2);
          a.ok(s.open, 'tapping Promote opens the Promote screen');
          a.ok(!s.slider && !s.range, 'slider hidden in the app (fixed Google Play amounts only)');
          deq(a, s.presets.map((x) => x.amt), ['5', '25', '100', '500'], 'presets are the Google Play amounts');
          a.ok(s.presets.every((x) => x.vis && !x.dis), 'all four amounts usable');
          a.equal(s.note, 'Payment is handled by Google Play.', 'Google Play wording');
          a.equal(s.btn, 'Buy with Google Play · $25.00', 'button shows the Google Play price');
          a.ok(s.calls.includes('getPromoteProducts'), 'prices asked from Google Play');
          for (const amt of [5, 100, 500]) {
            await p2.click('#btn-promote-preset-' + amt);
            s = await modalState(p2);
            a.ok(s.amount === String(amt) && s.btn === 'Buy with Google Play · $' + amt + '.00', '$' + amt + ' selected: ' + s.btn);
          }
          // Anything in between snaps to the closest Google Play amount.
          await p2.evaluate(() => setPromoteAmount(70));
          s = await modalState(p2);
          a.equal(s.amount, '100', 'an in-between amount snaps to a Google Play amount');
          await p2.evaluate(() => closePromoteModal());
          // Note cards keep their Promote button too.
          const note = await p2.evaluate(() => promoteNoteCardButtonHtml('n1'));
          a.ok(/>Promote</.test(note) && !/hidden/.test(note.split('>')[0]), 'note card Promote button is unchanged');
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play Promote success: Worker order, Google Play purchase for that order, Worker verify, then the post shows as promoted',
      accounts: ['personal'],
      covers: [],
      async run(ctx) {
        const { a } = ctx;
        const p2 = await openPage(ctx, {
          prepare: (b) => ({ status: 200, body: { ok: true, orderId: '0123456789abcdef01234567', productId: b.productId, plan: { amount: 100, durationHours: 168, targetImpressions: 7000, tier: 'cta' } } }),
          verify: () => ({ status: 200, body: { ok: true, promoted: true, extended: false, key: 'post_3002', consumed: false, plan: { amount: 100, durationHours: 168, targetImpressions: 7000, tier: 'cta' } } })
        });
        try {
          await openPromote(p2, 100);
          await p2.selectOption('#promote-cta-label', 'Shop now');
          await p2.fill('#promote-cta-url', 'https://example.com/shop');
          const before = await modalState(p2);
          a.ok(!before.promoted, 'not promoted before buying');
          await p2.click('#btn-promote-checkout');
          await p2.waitForFunction(() => document.getElementById('modal-promote').classList.contains('hidden'), null, { timeout: 8000 });
          const s = await modalState(p2);
          const prep = p2._worker.filter((x) => x.path === 'play/prepare');
          const ver = p2._worker.filter((x) => x.path === 'play/verify');
          a.equal(prep.length, 1, 'one order request');
          const b = prep[0].body;
          a.ok(b.username === 'reg_personal' && b.kind === 'post' && String(b.id) === '3002' && b.productId === 'promote_100' && b.ctaLabel === 'Shop now' && b.ctaUrl === 'https://example.com/shop' && /^firebase-id-token-/.test(b.idToken), 'order carries the item, Google Play product, link button and ID token');
          deq(a, b.expect, { durationHours: 168, targetImpressions: 7000 }, 'order carries the plan shown');
          const pc = s.calls.find((c) => c.startsWith('purchasePromote:'));
          const po = JSON.parse(pc.slice('purchasePromote:'.length));
          deq(a, po, { productId: 'promote_100', accountId: sha(UID), orderId: '0123456789abcdef01234567' }, 'Google Play purchase is for the Worker order and this account');
          a.equal(ver.length, 1, 'one verify request');
          a.ok(ver[0].body.productId === 'promote_100' && /^tok-promote-promote_100-/.test(ver[0].body.purchaseToken) && /^firebase-id-token-/.test(ver[0].body.idToken), 'verify sends the purchase token and ID token');
          a.ok(s.calls.some((c) => c.startsWith('consume:')), 'fallback consume after the Worker said consumed:false');
          a.ok(s.promoted, 'post shows as promoted after the Worker verified it');
          a.ok(/Promotion started\. Paid with Google Play\./.test(await toastText(p2)), 'toast says it was paid with Google Play');
          a.equal(p2._worker.filter((x) => x.path === 'checkout').length, 0, 'no Stripe checkout call');
          a.equal(s.nav.length, 0, 'never navigates to Stripe');
          const ins = await p2.evaluate(() => promoteButtonState('post', 3002));
          a.equal(ins, 'insights', 'the button turns into Insights for the promoted post');
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play Promote failures: canceled, not in Google Play yet, Worker refusals, pending, verify failure (queued), other account, not started, already owned',
      accounts: ['personal'],
      covers: [],
      async run(ctx) {
        const { a } = ctx;
        let prepReply = null, verReply = null;
        const p2 = await openPage(ctx, {
          prepare: (b) => prepReply || ({ status: 200, body: { ok: true, orderId: ORDER, productId: b.productId } }),
          verify: () => verReply || ({ status: 200, body: { ok: true, promoted: true, key: 'post_3002', consumed: true } })
        });
        const attempt = async (cfg, check) => {
          await resetAttempt(p2);
          prepReply = cfg.prep || null; verReply = cfg.ver || null;
          await p2.evaluate((c) => { window.__pbCfg.promote = c; }, cfg.promote || 'purchased');
          await openPromote(p2, 25);
          await p2.click('#btn-promote-checkout');
          await p2.waitForFunction(() => !document.getElementById('btn-promote-checkout').disabled && (!!document.getElementById('promote-error').textContent || document.getElementById('modal-promote').classList.contains('hidden')), null, { timeout: 8000 });
          const s = await modalState(p2);
          await check(s);
          a.equal(p2._worker.filter((x) => x.path === 'checkout').length, 0, 'never Stripe');
          a.equal(s.nav.length, 0, 'never navigates');
          await p2.evaluate(() => closePromoteModal());
        };
        try {
          await attempt({ promote: 'canceled' }, async (s) => {
            a.ok(/canceled/i.test(s.err) && /weren't charged/.test(s.err), 'canceled: ' + s.err);
            a.ok(!s.promoted && p2._worker.filter((x) => x.path === 'play/verify').length === 0, 'canceled: nothing promoted, no verify');
          });
          await attempt({ promote: 'not_found' }, async (s) => {
            a.ok(/isn't available in Google Play yet/.test(s.err), 'not in Play yet: ' + s.err);
            a.ok(!s.promoted, 'not found: nothing promoted');
          });
          for (const [err, re] of [['not_owner', /own posts/], ['play_unavailable', /aren't available right now/], ['product_unavailable', /Pick another amount/], ['already_promoted', /already being promoted/], ['rate_limited', /Too many tries/]]) {
            await attempt({ prep: { status: err === 'rate_limited' ? 429 : 409, body: { ok: false, error: err } } }, async (s) => {
              a.ok(re.test(s.err), 'Worker refused ' + err + ': ' + s.err);
              a.ok(!s.calls.some((c) => c.startsWith('purchasePromote:')), err + ': Google Play purchase never opened');
              a.ok(!s.promoted, err + ': nothing promoted');
            });
          }
          await attempt({ prep: { status: 409, body: { ok: false, error: 'plan_changed', plan: { amount: 25, durationHours: 96, targetImpressions: 2000, tier: 'explore' } } } }, async (s) => {
            a.ok(/Prices were just updated/.test(s.err) && !s.calls.some((c) => c.startsWith('purchasePromote:')), 'plan changed: no purchase, clear message');
          });
          await attempt({ prep: { status: 200, body: { ok: true, orderId: 'not-an-order' } } }, async (s) => {
            a.ok(!s.calls.some((c) => c.startsWith('purchasePromote:')) && /weren't charged/.test(s.err), 'bad order id from the Worker: no purchase');
          });
          await attempt({ promote: 'pending' }, async (s) => {
            a.ok(/pending/i.test(s.err) && !s.promoted, 'pending payment: told it starts when Google Play confirms; nothing promoted');
            a.equal(p2._worker.filter((x) => x.path === 'play/verify').length, 0, 'pending: not verified yet');
          });
          await attempt({ ver: { status: 502, body: { ok: false, error: 'play_error' } } }, async (s) => {
            a.ok(/couldn't confirm your Google Play purchase yet/.test(s.err) && /refunds it automatically/.test(s.err), 'verify failed: ' + s.err);
            a.ok(!s.promoted, 'verify failed: nothing promoted');
            const q = JSON.parse(s.pending || '[]');
            a.ok(q.length === 1 && q[0].productId === 'promote_25' && q[0].uid === UID, 'verify failed: purchase queued to retry');
            a.ok(!s.calls.some((c) => c.startsWith('consume:')), 'verify failed: never consumed by the app');
          });
          await attempt({ ver: { status: 403, body: { ok: false, error: 'account_mismatch' } } }, async (s) => {
            a.ok(/different Pixlynote account/.test(s.err) && !s.promoted && !s.pending, 'other account: clear message, not queued');
          });
          await attempt({ ver: { status: 422, body: { ok: false, error: 'order_missing' } } }, async (s) => {
            a.ok(!s.promoted && !s.pending && /weren't charged|try again/i.test(s.err), 'permanent refusal: not queued: ' + s.err);
          });
          await attempt({ ver: { status: 200, body: { ok: true, promoted: false, reason: 'not_started', consumed: true } } }, async (s) => {
            a.ok(/couldn't start/.test(s.err) && /Billing History/.test(s.err) && !s.promoted, 'not started: explained, nothing promoted');
          });
          await attempt({ promote: 'already_owned' }, async (s) => {
            a.ok(/earlier Google Play Promote purchase was just finished/.test(s.err), 'already owned: earlier purchase finished: ' + s.err);
            const v = p2._worker.filter((x) => x.path === 'play/verify');
            a.ok(v.length === 1 && /^tok-earlier-/.test(v[0].body.purchaseToken), 'already owned: the earlier purchase is verified');
          });
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play Promote restore: an unfinished purchase (queued or still unconsumed in Google Play) is verified on the next start',
      accounts: ['personal'],
      covers: [],
      async run(ctx) {
        const { a } = ctx;
        const p2 = await openPage(ctx);
        try {
          await p2.evaluate((uid) => {
            window.__pbCfg.owned = [{ productId: 'promote_5', token: 'tok-unconsumed-' + 'z'.repeat(30) }];
            localStorage.setItem('pixly_play_promote_pending', JSON.stringify([{ token: 'tok-queued-' + 'q'.repeat(30), productId: 'promote_25', uid, at: Date.now() }, { token: 'tok-other-user-' + 'o'.repeat(30), productId: 'promote_25', uid: 'someone-else', at: Date.now() }]));
          }, UID);
          const r = await p2.evaluate(() => window.pixlyNative.billing.restorePromote(true));
          a.equal(r, 'promoted', 'restore result');
          const toks = p2._worker.filter((x) => x.path === 'play/verify').map((x) => x.body.purchaseToken.split('-').slice(0, 2).join('-'));
          deq(a, toks.sort(), ['tok-queued', 'tok-unconsumed'], 'verifies the unconsumed purchase and this account\'s queued one only');
          const left = await p2.evaluate(() => JSON.parse(localStorage.getItem('pixly_play_promote_pending') || '[]'));
          a.ok(left.length === 1 && left[0].uid === 'someone-else', 'verified purchases leave the retry list');
          a.ok(/Promotion started/.test(await toastText(p2)), 'tells the person the promotion started');
          // A Google Play update for a purchase that finished later (pending -> paid) is verified too.
          p2._worker.length = 0;
          await p2.evaluate(() => window.__pbListeners.purchasesUpdated && window.__pbListeners.purchasesUpdated({ status: 'purchased', purchases: [{ productId: 'promote_100', purchaseToken: 'tok-late-' + 'l'.repeat(30), purchaseState: 'purchased' }] }));
          await tick(p2, 400);
          const late = p2._worker.filter((x) => x.path === 'play/verify');
          a.ok(late.length <= 1, 'late purchase handled at most once');
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play Promote free list: in the app free accounts keep the slider and promote for free; the app never opens Stripe',
      accounts: ['personal'],
      covers: [],
      async run(ctx) {
        const { a } = ctx;
        let reply = { status: 200, body: { ok: true, free: true, plan: { amount: 60, durationHours: 120, targetImpressions: 4000, tier: 'explore' } } };
        const p2 = await openPage(ctx, { free: true, checkout: () => reply });
        try {
          await openPromote(p2);
          let s = await modalState(p2);
          a.ok(s.slider && s.range, 'free account keeps the slider in the app');
          a.equal(s.note, 'Free — you won\'t be charged.', 'free wording');
          a.equal(s.btn, 'Promote for free', 'free button');
          await p2.evaluate(() => setPromoteAmount(60));
          await p2.click('#btn-promote-checkout');
          await p2.waitForFunction(() => document.getElementById('modal-promote').classList.contains('hidden'), null, { timeout: 8000 });
          s = await modalState(p2);
          const c = p2._worker.filter((x) => x.path === 'checkout');
          a.ok(c.length === 1 && c[0].body.channel === 'play' && c[0].body.amount === 60, 'free path uses /promote/checkout with channel play (no Stripe session possible)');
          a.ok(s.promoted, 'promotion started for free');
          a.ok(!s.calls.some((x) => x.startsWith('purchasePromote:')), 'no Google Play purchase for a free account');
          a.equal(p2._worker.filter((x) => x.path.startsWith('play/')).length, 0, 'no Play routes');
          // If the account was taken off the free list meanwhile, the Worker answers use_play (or even a Stripe URL): the app never navigates.
          for (const r of [{ status: 409, body: { ok: false, error: 'use_play' } }, { status: 200, body: { ok: true, url: 'https://checkout.stripe.com/c/pay/cs_live_x' } }]) {
            await resetAttempt(p2);
            reply = r;
            await p2.evaluate(() => { window.__pixlyPromoteFree = true; });
            await openPromote(p2);
            await p2.click('#btn-promote-checkout');
            await p2.waitForFunction(() => !!document.getElementById('promote-error').textContent, null, { timeout: 8000 });
            s = await modalState(p2);
            a.ok(s.nav.length === 0 && !s.promoted && /paid with Google Play/.test(s.err), 'reply ' + JSON.stringify(r.body) + ': no Stripe, clear message: ' + s.err);
            await p2.evaluate(() => closePromoteModal());
          }
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play Promote: amounts Google Play does not have yet, or outside the admin tiers, can\'t be picked',
      accounts: ['personal'],
      covers: [],
      async run(ctx) {
        const { a } = ctx;
        const p2 = await openPage(ctx);
        try {
          await p2.evaluate(() => { window.__pbCfg.missing = ['promote_500']; });
          await p2.evaluate(() => window.pixlyNative.billing.loadPromoteProducts(true));
          await openPromote(p2);
          let s = await modalState(p2);
          a.ok(s.presets[3].dis && !s.presets[0].dis && !s.presets[1].dis && !s.presets[2].dis, '$500 disabled when Google Play has no promote_500');
          await p2.evaluate(() => setPromoteAmount(500));
          s = await modalState(p2);
          a.equal(s.amount, '100', 'asking for $500 lands on the closest available amount');
          await p2.evaluate(() => closePromoteModal());
          // Admin tiers starting at $10: $5 can't be sold (the Worker refuses it too).
          await p2.evaluate(() => { window.__pbCfg.missing = []; applyPromoteTiers([{ price: 10, hours: 24, views: 300 }, { price: 25, hours: 72, views: 1500 }, { price: 100, hours: 168, views: 7000 }, { price: 500, hours: 720, views: 50000 }]); });
          await p2.evaluate(() => window.pixlyNative.billing.loadPromoteProducts(true));
          await p2.evaluate(() => { window.loadPromoteTiers = async () => promoteAnchors(); });
          await p2.evaluate(() => openPromoteModal('post', 3002));
          await tick(p2, 300);
          s = await modalState(p2);
          a.ok(s.presets[0].dis && !s.presets[1].dis, '$5 disabled when the tiers start at $10');
          await p2.evaluate(() => { applyPromoteTiers(null); closePromoteModal(); });
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    }
  ]
};
