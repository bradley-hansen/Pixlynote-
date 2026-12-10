'use strict';

/**
 * Google Play Billing in the Android app (1.0.8): Plus (pixlynote_plus / plus-monthly) and Business Plus
 * (pixlynote_business_plus / business-plus-monthly).
 *
 * A second page gets a fake window.Capacitor with a PixlyBilling plugin (same method names and result shapes as
 * native-app/.../PixlyBillingPlugin.java) and a fake signed-in Firebase user. The Worker routes are mocked with
 * page.route. Checks: the website keeps the Stripe buy buttons and runs nothing native; in the app the Google Play
 * buttons replace them; Plus only turns on from the Worker's verified answer; cancel / not found / already owned /
 * restore / Worker failure / other account / privileged read-only / business gate; and no URL parameter grants Plus.
 */

const crypto = require('crypto');
const tick = (page, ms) => page.waitForTimeout(ms || 150);
const UID = 'uid-play-suite';
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function billingMock() {
  const cfg = window.__billCfg = { purchase: 'purchased', acknowledged: true, owned: [], products: 'ok', token: 'tok-play-' + 'x'.repeat(30) };
  const calls = window.__billCalls = [];
  const listeners = window.__billListeners = {};
  const purchaseOf = (productId, st) => ({ productId, products: [productId], purchaseToken: cfg.token, orderId: 'GPA.1', purchaseState: st || 'purchased', acknowledged: cfg.acknowledged, autoRenewing: true, purchaseTime: 1, accountId: null });
  window.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    isPluginAvailable: () => true,
    convertFileSrc: (u) => u,
    Plugins: {
      PixlyBilling: {
        isAvailable: async () => ({ available: true }),
        getProducts: async () => {
          calls.push('getProducts');
          if (cfg.products !== 'ok') return { status: 'ok', products: [], notFound: ['pixlynote_plus', 'pixlynote_business_plus'] };
          return { status: 'ok', products: [{ productId: 'pixlynote_plus', price: '$9.99', available: true }, { productId: 'pixlynote_business_plus', price: '$29.99', available: true }], notFound: [] };
        },
        purchase: async (o) => {
          calls.push('purchase:' + JSON.stringify(o));
          if (cfg.purchase === 'purchased') return { status: 'purchased', purchases: [purchaseOf(o.productId)] };
          if (cfg.purchase === 'pending') return { status: 'pending', purchases: [purchaseOf(o.productId, 'pending')] };
          if (cfg.purchase === 'already_owned') return { status: 'already_owned', purchases: [purchaseOf(o.productId)] };
          return { status: cfg.purchase };
        },
        queryPurchases: async () => { calls.push('queryPurchases'); return { status: 'ok', purchases: cfg.owned.map((p) => purchaseOf(p)) }; },
        acknowledge: async (o) => { calls.push('acknowledge:' + o.purchaseToken); return { status: 'ok', acknowledged: true }; },
        addListener: (ev, fn) => { listeners[ev] = fn; return Promise.resolve({ remove: () => {} }); }
      }
    }
  };
}

async function openPage(page, opts) {
  await page.evaluate(() => {
    try { localStorage.removeItem('pixly_is_logged_in'); localStorage.removeItem('pixly_active_username'); localStorage.removeItem('pixly_play_pending'); sessionStorage.clear(); } catch (e) {}
  }).catch(() => {});
  const p2 = await page.context().newPage();
  p2._errors = [];
  p2._worker = [];
  p2.on('pageerror', (err) => p2._errors.push(String(err)));
  if (!(opts && opts.web)) await p2.addInitScript(billingMock);
  await p2.addInitScript(() => { window.__PIXLY_REGRESSION = true; });
  p2._verify = (opts && opts.verify) || (() => ({ status: 200, body: { ok: true, applied: true, active: true, plan: 'plus', acknowledged: true, fields: { isPlus: true, isVerified: true, subscriptionStatus: 'active' } } }));
  await p2.route('**/play/verify-subscription', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    p2._worker.push({ path: 'verify', body });
    const r = p2._verify(body);
    await route.fulfill({ status: r.status, contentType: 'application/json', body: JSON.stringify(r.body) });
  });
  await p2.route('**/play/recheck', async (route) => {
    p2._worker.push({ path: 'recheck', body: JSON.parse(route.request().postData() || '{}') });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, checked: 0, results: [] }) });
  });
  const qs = (opts && opts.qs) ? opts.qs + '&' : '';
  await p2.goto(page.url().split('?')[0] + '?' + qs + 'billing=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 45000 });
  await p2.waitForFunction(() => window.state && window.pixlyNative && window.pixlyNative.billing && typeof openSubscriptionModal === 'function', null, { timeout: 45000 });
  await p2.evaluate(() => { clearInterval(window.pixlyNative.billing._poll); });
  return p2;
}

async function signIn(p2, username, extra) {
  await p2.evaluate(({ username, uid, extra }) => {
    const auth = { currentUser: { uid, isAnonymous: false, providerData: [], getIdToken: async () => 'firebase-id-token-' + uid } };
    window.firebase = Object.assign({}, window.firebase || {}, { auth });
    window._pixlyAuthUsername = username;
    state.isLoggedIn = true;
    state.privilegedReadOnly = false;
    state.currentUser = Object.assign(state.currentUser || {}, { username, isPlus: false, isVerified: false, isBusinessPlus: false, subscriptionStatus: 'inactive', accountType: 'personal' }, extra || {});
    delete state.currentUser.stripeSessionId;
    delete state.currentUser.stripeBusinessSessionId;
  }, { username, uid: UID, extra: extra || null });
}
async function openModal(p2) {
  await p2.evaluate(() => { document.querySelectorAll('[id^="modal-"]').forEach((m) => { if (m.id !== 'modal-subscription') { m.classList.add('hidden'); m.style.display = 'none'; } }); openSubscriptionModal(); });
  await tick(p2);
}
async function shown(p2, sel) {
  return p2.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none' && !el.closest('.hidden');
  }, sel);
}
async function toast(p2) { return p2.evaluate(() => ((document.getElementById('toast-text') || {}).textContent || '').trim()); }
async function st(p2) {
  return p2.evaluate(() => ({ isPlus: !!(state.currentUser && state.currentUser.isPlus), isVerified: !!(state.currentUser && state.currentUser.isVerified), isBiz: !!(state.currentUser && state.currentUser.isBusinessPlus), plusUser: isPlusUser(), calls: window.__billCalls ? window.__billCalls.slice() : [], pending: localStorage.getItem('pixly_play_pending') }));
}
const MSG = (p2, k) => p2.evaluate((k) => window.pixlyNative.billing._msg[k], k);
const noErrors = (a, p2) => a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));

module.exports = {
  name: 'Android app Google Play Billing',
  tests: [
    {
      name: 'Play billing: on the website nothing changes (Stripe buy buttons stay, no Google Play box, no native calls)',
      accounts: ['signed-out'],
      covers: [],
      async run({ page, a }) {
        const p2 = await openPage(page, { web: true });
        try {
          await signIn(p2, 'play_web');
          await openModal(p2);
          const r = await p2.evaluate(() => ({
            active: window.pixlyNative.billing.active(),
            box: !!document.getElementById('pixly-play-billing'),
            cls: document.documentElement.classList.contains('pixly-play-billing'),
            stripe: (() => { const b = document.getElementById('pixly-stripe-buy-btn'); return !!b && !b.classList.contains('hidden') && getComputedStyle(b).display !== 'none'; })(),
            sub: document.querySelector('#modal-subscription h3 + p').textContent
          }));
          a.equal(r.active, false, 'no billing plugin on the website');
          a.equal(r.box, false, 'no Google Play box on the website');
          a.equal(r.cls, false, 'no app class');
          a.equal(r.stripe, true, 'Stripe Plus buy button still shown');
          a.ok(/via Stripe/.test(r.sub), 'Stripe wording unchanged');
          a.equal(await p2.evaluate(() => window.pixlyNative.billing.buy('plus')), 'unavailable', 'buy() is a no-op on the web');
          a.equal(p2._worker.filter((x) => x.path === 'verify').length, 0, 'no Play verify call on the web');
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play billing: in the app Google Play buttons replace the Stripe buttons; a purchase turns Plus on only from the Worker answer',
      accounts: ['signed-out'],
      covers: [],
      async run({ page, a }) {
        const p2 = await openPage(page);
        try {
          a.ok(await p2.evaluate(() => document.documentElement.classList.contains('pixly-play-billing')), 'app class set');
          await signIn(p2, 'play_buyer');
          await openModal(p2);
          a.ok(await shown(p2, '#btn-play-buy-plus'), 'Google Play Plus button shown');
          a.ok(!(await shown(p2, '#btn-play-buy-business')), 'Business Plus button hidden for a personal account');
          a.ok(!(await shown(p2, '#pixly-stripe-buy-btn')), 'Stripe buy button hidden in the app');
          a.ok(await shown(p2, '#btn-play-restore') && await shown(p2, '#btn-play-manage'), 'Restore + Manage in Google Play');
          a.equal(await p2.evaluate(() => document.getElementById('play-price-plus').textContent), '$9.99/month', 'Play price');
          a.ok(/Google Play/.test(await p2.evaluate(() => document.querySelector('#modal-subscription h3 + p').textContent)), 'app wording');
          // Before the Worker answers nothing is granted: make the Worker slow and look in between.
          let release;
          const gate = new Promise((r) => { release = r; });
          p2._verify = (body) => ({ status: 200, body: { ok: true, applied: true, active: true, plan: 'plus', acknowledged: true, fields: { isPlus: true, isVerified: true, subscriptionStatus: 'active' } } });
          await p2.unroute('**/play/verify-subscription');
          await p2.route('**/play/verify-subscription', async (route) => {
            p2._worker.push({ path: 'verify', body: JSON.parse(route.request().postData() || '{}') });
            await gate;
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(p2._verify().body) });
          });
          await p2.click('#btn-play-buy-plus');
          await tick(p2, 300);
          a.equal((await st(p2)).isPlus, false, 'not Plus while the Worker is checking');
          release();
          await p2.waitForFunction(() => state.currentUser.isPlus === true, null, { timeout: 5000 });
          const s = await st(p2);
          a.ok(s.plusUser, 'Plus on after the Worker verified');
          const pc = s.calls.find((c) => c.startsWith('purchase:'));
          const arg = JSON.parse(pc.slice(9));
          a.equal(JSON.stringify([arg.productId, arg.basePlanId]), JSON.stringify(['pixlynote_plus', 'plus-monthly']), 'right product and base plan');
          a.equal(arg.accountId, require('crypto').createHash('sha256').update(UID).digest('hex'), 'obfuscated account id = sha256(uid)');
          const v = p2._worker.find((x) => x.path === 'verify').body;
          a.equal(JSON.stringify(Object.keys(v).sort()), JSON.stringify(['idToken', 'productId', 'purchaseToken', 'username']), 'only the token + identity go to the Worker');
          a.equal(v.username, 'play_buyer');
          a.equal(v.idToken, 'firebase-id-token-' + UID);
          a.ok(/Plus activated/.test(await toast(p2)), 'success toast');
          a.ok(!s.calls.some((c) => c.startsWith('acknowledge')), 'no app acknowledge when the Worker acknowledged');
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play billing: canceled, not found (products not in Play yet), unavailable and pending grant nothing and never call the Worker',
      accounts: ['signed-out'],
      covers: [],
      async run({ page, a }) {
        const p2 = await openPage(page);
        try {
          await signIn(p2, 'play_cancel');
          for (const [mode, key] of [['canceled', 'canceled'], ['not_found', 'not_found'], ['unavailable', 'unavailable'], ['network', 'network'], ['error', 'error']]) {
            await p2.evaluate((m) => { window.__billCfg.purchase = m; }, mode);
            const out = await p2.evaluate(() => window.pixlyNative.billing.buy('plus'));
            a.equal(out, mode, mode + ' result');
            a.equal(await toast(p2), await MSG(p2, key), mode + ' message');
          }
          a.ok(/Nothing was charged/.test(await MSG(p2, 'not_found')), 'not found says nothing was charged');
          await p2.evaluate(() => { window.__billCfg.purchase = 'pending'; });
          a.equal(await p2.evaluate(() => window.pixlyNative.billing.buy('plus')), 'pending', 'pending');
          a.equal(await toast(p2), await MSG(p2, 'pending'));
          a.equal(p2._worker.filter((x) => x.path === 'verify').length, 0, 'Worker never asked');
          a.equal((await st(p2)).isPlus, false, 'no Plus');
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play billing: already owned is verified like a restore; Worker failure or another account grants nothing and does not acknowledge',
      accounts: ['signed-out'],
      covers: [],
      async run({ page, a }) {
        const p2 = await openPage(page);
        try {
          await signIn(p2, 'play_owned');
          // Worker down / not deployed yet -> nothing on, purchase kept to retry, no acknowledge.
          p2._verify = () => ({ status: 404, body: { error: 'not_found' } });
          await p2.evaluate(() => { window.__billCfg.purchase = 'purchased'; window.__billCfg.acknowledged = false; });
          a.equal(await p2.evaluate(() => window.pixlyNative.billing.buy('plus')), 'failed');
          let s = await st(p2);
          a.equal(s.isPlus, false, 'no Plus without the Worker');
          a.ok(!s.calls.some((c) => c.startsWith('acknowledge')), 'not acknowledged');
          a.equal(await toast(p2), await MSG(p2, 'verify_failed'));
          a.equal(JSON.parse(s.pending).length, 1, 'kept to retry');
          p2._verify = () => ({ status: 503, body: { ok: false, error: 'play_unavailable' } });
          a.equal(await p2.evaluate(() => window.pixlyNative.billing.buy('plus')), 'failed', '503 play_unavailable');
          p2._verify = () => ({ status: 200, body: { ok: false, error: 'whatever', active: true, fields: { isPlus: true, isVerified: true } } });
          a.equal(await p2.evaluate(() => window.pixlyNative.billing.buy('plus')), 'failed', 'ok:false is a failure even with fields');
          a.equal((await st(p2)).isPlus, false);
          p2._verify = () => ({ status: 403, body: { ok: false, error: 'account_mismatch' } });
          a.equal(await p2.evaluate(() => window.pixlyNative.billing.buy('plus')), 'other_account');
          a.equal(await toast(p2), await MSG(p2, 'other_account'));
          a.equal((await st(p2)).isPlus, false);
          // Already owned: verified; the Worker saved it but could not acknowledge -> the app acknowledges as fallback.
          p2._verify = () => ({ status: 200, body: { ok: true, applied: true, active: true, plan: 'plus', acknowledged: false, fields: { isPlus: true, isVerified: true, subscriptionStatus: 'active' } } });
          await p2.evaluate(() => { window.__billCfg.purchase = 'already_owned'; });
          a.equal(await p2.evaluate(() => window.pixlyNative.billing.buy('plus')), 'active');
          s = await st(p2);
          a.ok(s.plusUser, 'Plus on');
          a.equal(s.calls.filter((c) => c.startsWith('acknowledge:')).length, 1, 'fallback acknowledge after verification');
          a.equal(s.pending, null, 'retry list cleared');
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play billing: Restore purchases verifies owned subscriptions; none found says so; Business Plus restores Business Plus',
      accounts: ['signed-out'],
      covers: [],
      async run({ page, a }) {
        const p2 = await openPage(page);
        try {
          await signIn(p2, 'play_restore');
          await openModal(p2);
          await p2.click('#btn-play-restore');
          await tick(p2, 300);
          a.equal(await toast(p2), await MSG(p2, 'restored_none'), 'nothing to restore');
          a.equal(p2._worker.filter((x) => x.path === 'verify').length, 0);
          await p2.evaluate(() => { window.__billCfg.owned = ['pixlynote_business_plus']; state.currentUser.accountType = 'business'; });
          p2._verify = (b) => ({ status: 200, body: { ok: true, applied: true, active: true, plan: 'business', acknowledged: true, fields: { isBusinessPlus: true } } });
          await p2.click('#btn-play-restore');
          await p2.waitForFunction(() => state.currentUser.isBusinessPlus === true, null, { timeout: 5000 });
          a.ok(/restored/.test(await toast(p2)), 'restored toast');
          const v = p2._worker.filter((x) => x.path === 'verify');
          a.equal(v[v.length - 1].body.productId, 'pixlynote_business_plus');
          a.equal((await st(p2)).isPlus, false, 'Business Plus restore does not turn on Plus');
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play billing: Business Plus needs a business verification application first; Privileged Access (read-only) cannot buy',
      accounts: ['signed-out'],
      covers: [],
      async run({ page, a }) {
        const p2 = await openPage(page);
        try {
          await signIn(p2, 'play_biz', { accountType: 'business', businessVerificationStatus: '' });
          await openModal(p2);
          a.ok(await shown(p2, '#btn-play-buy-business'), 'Business Plus button shown for a business account');
          a.ok(!(await shown(p2, '#btn-play-buy-plus')), 'Plus button hidden for a business account (same as Stripe)');
          a.equal(await p2.evaluate(() => window.pixlyNative.billing.buy('business')), 'biz_gate');
          a.equal(await toast(p2), await MSG(p2, 'biz_gate'));
          a.ok(!(await st(p2)).calls.some((c) => c.startsWith('purchase:')), 'no purchase sheet before the application');
          await p2.evaluate(() => { state.currentUser.businessVerificationStatus = 'pending'; });
          a.equal(await p2.evaluate(() => window.pixlyNative.billing.buy('business')), 'active', 'pending application may buy');
          const pc = (await st(p2)).calls.find((c) => c.startsWith('purchase:'));
          a.equal(JSON.stringify([JSON.parse(pc.slice(9)).productId, JSON.parse(pc.slice(9)).basePlanId]), JSON.stringify(['pixlynote_business_plus', 'business-plus-monthly']), 'business product + base plan');
          await p2.evaluate(() => { state.privilegedReadOnly = true; });
          const n = (await st(p2)).calls.length;
          const out = await p2.evaluate(() => window.pixlyNative.billing.buy('plus'));
          a.ok(out === 'blocked' || out === 'signin', 'read-only Privileged Access cannot buy (' + out + ')');
          a.equal((await st(p2)).calls.length, n, 'no Play call');
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play billing: no URL parameter grants Plus (subscribed, success, plus, play, purchaseToken, fake session_id) on the app or the website',
      accounts: ['signed-out'],
      covers: [],
      async run({ page, a }) {
        for (const web of [false, true]) {
          for (const qs of ['subscribed=true', 'success=1', 'subscribed=business', 'plus=1&verified=true', 'play=active&purchaseToken=tok-' + 'y'.repeat(30), 'session_id=cs_test_FAKEFAKEFAKE&subscribed=true', 'isPlus=true&subscriptionStatus=active']) {
            const p2 = await openPage(page, { web, qs });
            try {
              await tick(p2, 400);
              const r = await p2.evaluate(() => ({ plus: isPlusUser(), biz: !!(state.currentUser && state.currentUser.isBusinessPlus), verify: 0 }));
              a.equal(r.plus, false, (web ? 'web ' : 'app ') + qs + ': no Plus');
              a.equal(r.biz, false, (web ? 'web ' : 'app ') + qs + ': no Business Plus');
              a.equal(p2._worker.filter((x) => x.path === 'verify').length, 0, qs + ': no Play verify from a URL');
            } finally { await p2.close(); }
          }
        }
      }
    },
    {
      name: 'Play billing: expiry re-check asks the Worker (no token sent) only for a Play-looking membership, at most every 6 hours',
      accounts: ['signed-out'],
      covers: [],
      async run({ page, a }) {
        const p2 = await openPage(page, { web: true });
        try {
          await signIn(p2, 'play_recheck', { isPlus: true, isVerified: true, subscriptionStatus: 'active', stripeSessionId: 'cs_test_STRIPEONE0001' });
          await p2.evaluate(() => { state.currentUser.stripeSessionId = 'cs_test_STRIPEONE0001'; localStorage.removeItem('pixly_play_recheck_play_recheck'); });
          a.equal(await p2.evaluate(() => window.pixlyNative.billing.recheck()), 'skip', 'Stripe membership: no Play re-check');
          await p2.evaluate(() => { delete state.currentUser.stripeSessionId; });
          a.equal(await p2.evaluate(() => window.pixlyNative.billing.recheck()), 'checked');
          const rc = p2._worker.filter((x) => x.path === 'recheck');
          a.equal(rc.length, 1);
          a.equal(JSON.stringify(Object.keys(rc[0].body).sort()), JSON.stringify(['idToken', 'username']), 'no purchase token from the page');
          a.equal(await p2.evaluate(() => window.pixlyNative.billing.recheck()), 'throttled', 'not again within 6 hours');
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play billing: Manage Membership: a Google Play member sees Google Play management (no Stripe section) in the app, for Plus and Business Plus, also after a reload',
      accounts: ['signed-out'],
      covers: ['el:#btn-play-manage-membership', 'href:https://play.google.com/store/account/subscriptions?package=com.pixlynote.app', 'handler:isPlayManagedMembership', 'handler:updateSubscriptionModalUI'],
      async run({ page, a }) {
        const p2 = await openPage(page);
        try {
          await signIn(p2, 'play_manage');
          await openModal(p2);
          a.ok(!(await shown(p2, '#sub-play-manage-section')) && !(await shown(p2, '#sub-cancel-section')), 'a free account sees neither management section');
          // 1) bought in the app: the answer from the Worker turns Plus on, then the screen switches to Google Play management
          a.equal(await p2.evaluate(() => window.pixlyNative.billing.buy('plus')), 'active');
          await openModal(p2);
          a.ok(await shown(p2, '#sub-play-manage-section'), 'Google Play Manage Membership section shown');
          a.ok(await shown(p2, '#btn-play-manage-membership'), 'Manage in Google Play button shown');
          a.ok(!(await shown(p2, '#sub-cancel-section')), 'Stripe Manage Membership section hidden');
          a.ok(!(await shown(p2, '#btn-stripe-billing-portal')), 'Manage billing in Stripe hidden');
          a.ok(!(await shown(p2, '#btn-stripe-cancel-membership')), 'Stripe Cancel Membership hidden');
          a.ok(await shown(p2, '#btn-play-restore'), 'Restore purchases still shown');
          a.ok(!(await shown(p2, '#btn-play-manage')), 'the small duplicate Manage in Google Play link is hidden while the section shows it');
          const t = await p2.evaluate(() => ({
            text: document.getElementById('sub-play-manage-section').textContent,
            href: document.getElementById('btn-play-manage-membership').getAttribute('href'),
            target: document.getElementById('btn-play-manage-membership').getAttribute('target'),
            rel: document.getElementById('btn-play-manage-membership').getAttribute('rel')
          }));
          a.ok(/Google Play/.test(t.text) && !/Stripe/i.test(t.text), 'section talks about Google Play only: ' + t.text.replace(/\s+/g, ' ').trim());
          a.equal(t.href, 'https://play.google.com/store/account/subscriptions?package=com.pixlynote.app', 'opens Play subscriptions for the app');
          a.equal(t.target, '_blank');
          a.ok(/noopener/.test(t.rel), 'noopener');
          // 2) a reload / second phone: the server document arrives with the Play expiry and no Stripe fields
          await p2.evaluate(() => {
            delete state.currentUser.playBilling;
            state.currentUser.isPlus = false; state.currentUser.isVerified = false; state.currentUser.subscriptionStatus = 'inactive';
            delete state.currentUser.plusExpiresAt;
            applyRemoteSubscriptionFields({ isPlus: true, isVerified: true, subscriptionStatus: 'active', plusExpiresAt: Date.now() + 600000 });
          });
          await openModal(p2);
          a.ok(await shown(p2, '#sub-play-manage-section') && !(await shown(p2, '#sub-cancel-section')), 'server document with a Play expiry: Google Play management only');
          // 3) Business Plus bought through Google Play
          await p2.evaluate(() => {
            state.currentUser.isPlus = false; state.currentUser.isVerified = false; delete state.currentUser.plusExpiresAt;
            state.currentUser.accountType = 'business';
            applyRemoteSubscriptionFields({ isBusinessPlus: true, subscriptionStatus: 'active', businessPlusExpiresAt: Date.now() + 600000 });
          });
          await openModal(p2);
          a.ok(await shown(p2, '#sub-play-manage-section') && !(await shown(p2, '#sub-cancel-section')) && !(await shown(p2, '#btn-stripe-billing-portal')), 'Business Plus from Google Play: Google Play management only');
          a.ok(/Business Plus/.test(await p2.evaluate(() => document.getElementById('sub-play-manage-copy').textContent)), 'copy names Business Plus');
          noErrors(a, p2);
        } finally { await p2.close(); }
      }
    },
    {
      name: 'Play billing: Manage Membership: Stripe members keep the Stripe section exactly as before (app and website), even with a leftover Play expiry; nothing else grants the Play section',
      accounts: ['signed-out'],
      covers: [],
      async run({ page, a }) {
        for (const web of [false, true]) {
          const p2 = await openPage(page, { web });
          try {
            await signIn(p2, 'stripe_member');
            const ends = Math.floor(Date.now() / 1000) + 86400 * 20;
            await p2.evaluate((ends) => {
              applyRemoteSubscriptionFields({ isPlus: true, isVerified: true, subscriptionStatus: 'active', stripeSessionId: 'cs_test_1', stripeSubscriptionId: 'sub_1', stripeCustomerId: 'cus_1', stripeCurrentPeriodEnd: ends });
            }, ends);
            await openModal(p2);
            const tag = web ? 'website' : 'app';
            a.ok(await shown(p2, '#sub-cancel-section') && await shown(p2, '#btn-stripe-cancel-membership') && await shown(p2, '#btn-stripe-billing-portal'), tag + ': Stripe Cancel + Manage billing in Stripe shown');
            a.ok(!(await shown(p2, '#sub-play-manage-section')), tag + ': no Google Play section for a Stripe member');
            a.ok(/Renews on/.test(await p2.evaluate(() => document.getElementById('sub-renews-on').textContent)), tag + ': renewal date still shown');
            a.ok(/Cancel anytime/.test(await p2.evaluate(() => document.getElementById('sub-cancel-copy').textContent)), tag + ': Stripe copy unchanged');
            // a Stripe member who once had a Play membership: the Stripe reference wins
            await p2.evaluate(() => { applyRemoteSubscriptionFields({ isPlus: true, isVerified: true, subscriptionStatus: 'active', stripeSessionId: 'cs_test_1', stripeSubscriptionId: 'sub_1', plusExpiresAt: Date.now() - 1000 }); });
            await openModal(p2);
            a.ok(await shown(p2, '#sub-cancel-section') && !(await shown(p2, '#sub-play-manage-section')), tag + ': leftover Play expiry does not hide the Stripe section');
            // Plus granted by an admin (no Stripe reference, no Play expiry): the old Stripe fallback wording stays as it was
            await p2.evaluate(() => {
              ['stripeSessionId', 'stripeSubscriptionId', 'stripeCustomerId', 'stripeCurrentPeriodEnd', 'plusExpiresAt'].forEach((k) => delete state.currentUser[k]);
              applyRemoteSubscriptionFields({ isPlus: true, isVerified: true, subscriptionStatus: 'active', plusExpiresAt: 0 });
            });
            await openModal(p2);
            a.ok(await shown(p2, '#sub-cancel-section') && !(await shown(p2, '#sub-play-manage-section')), tag + ': no reference and no Play expiry: unchanged (Stripe fallback section)');
            a.ok(/billing reference/.test(await p2.evaluate(() => document.getElementById('sub-cancel-copy').textContent)), tag + ': fallback copy unchanged');
            noErrors(a, p2);
          } finally { await p2.close(); }
        }
      }
    },
    {
      name: 'Play billing: Manage Membership: the website shows Google Play management for a Play member (no Stripe), and failures grant or show nothing',
      accounts: ['signed-out'],
      covers: [],
      async run({ page, a }) {
        const web = await openPage(page, { web: true });
        try {
          await signIn(web, 'play_on_web');
          await web.evaluate(() => { applyRemoteSubscriptionFields({ isPlus: true, isVerified: true, subscriptionStatus: 'active', plusExpiresAt: Date.now() + 600000 }); });
          await openModal(web);
          a.ok(await shown(web, '#sub-play-manage-section') && await shown(web, '#btn-play-manage-membership'), 'website: Play member sees Google Play management');
          a.ok(!(await shown(web, '#sub-cancel-section')) && !(await shown(web, '#btn-stripe-billing-portal')), 'website: no Stripe management for a Play member');
          a.ok(!(await shown(web, '#pixly-play-billing')) && !(await web.evaluate(() => document.getElementById('pixly-play-billing'))), 'website: still no Google Play buy box');
          // Play membership ended: not a member, so neither management section
          await web.evaluate(() => { applyRemoteSubscriptionFields({ isPlus: false, isVerified: false, subscriptionStatus: 'inactive', plusExpiresAt: Date.now() - 1000 }); });
          await openModal(web);
          a.ok(!(await shown(web, '#sub-play-manage-section')) && !(await shown(web, '#sub-cancel-section')), 'expired Play membership: no management section at all');
          noErrors(a, web);
        } finally { await web.close(); }
        // Failure cases in the app: a purchase the Worker could not confirm or says is inactive shows no membership and no management box
        const app = await openPage(page);
        try {
          await signIn(app, 'play_fail');
          app._verify = () => ({ status: 500, body: { ok: false, error: 'lookup_failed' } });
          a.equal(await app.evaluate(() => window.pixlyNative.billing.buy('plus')), 'failed');
          await openModal(app);
          a.ok(!(await shown(app, '#sub-play-manage-section')) && !(await shown(app, '#sub-cancel-section')), 'Worker failure: neither management section');
          a.equal((await st(app)).isPlus, false, 'Worker failure grants nothing');
          app._verify = () => ({ status: 200, body: { ok: true, applied: true, active: false, plan: 'plus', acknowledged: true, fields: { isPlus: false, isVerified: false, subscriptionStatus: 'inactive' } } });
          a.equal(await app.evaluate(() => window.pixlyNative.billing.buy('plus')), 'inactive');
          await openModal(app);
          a.ok(!(await shown(app, '#sub-play-manage-section')) && !(await shown(app, '#sub-cancel-section')), 'inactive answer: neither management section');
          a.ok(await shown(app, '#btn-play-buy-plus'), 'buy button still there');
          // another account's purchase: nothing changes
          app._verify = () => ({ status: 403, body: { ok: false, error: 'account_mismatch' } });
          a.equal(await app.evaluate(() => window.pixlyNative.billing.buy('plus')), 'other_account');
          a.equal((await st(app)).isPlus, false);
          noErrors(a, app);
        } finally { await app.close(); }
      }
    },
    {
      name: 'Play billing: native wiring (plugin registered, BILLING permission, billing library, version 1.0.10 / 11, no secrets)',
      accounts: ['signed-out'],
      covers: [],
      async run({ a }) {
        const fs = require('fs'), path = require('path');
        const root = path.join(__dirname, '..', '..', 'native-app', 'android', 'app');
        const java = fs.readFileSync(path.join(root, 'src/main/java/com/pixlynote/app/PixlyBillingPlugin.java'), 'utf8');
        const logic = fs.readFileSync(path.join(root, 'src/main/java/com/pixlynote/app/PixlyBillingLogic.java'), 'utf8');
        const main = fs.readFileSync(path.join(root, 'src/main/java/com/pixlynote/app/MainActivity.java'), 'utf8');
        const man = fs.readFileSync(path.join(root, 'src/main/AndroidManifest.xml'), 'utf8');
        const gradle = fs.readFileSync(path.join(root, 'build.gradle'), 'utf8');
        a.ok(/@CapacitorPlugin\(name = "PixlyBilling"\)/.test(java), 'plugin name');
        a.ok(/registerPlugin\(PixlyBillingPlugin\.class\);[\s\S]{0,300}super\.onCreate/.test(main), 'registered before super.onCreate');
        a.ok(/<uses-permission android:name="com\.android\.vending\.BILLING" \/>/.test(man), 'BILLING permission');
        a.ok(/implementation 'com\.android\.billingclient:billing:9\.1\.0'/.test(gradle), 'Play Billing Library 9.1.0');
        a.ok(/versionCode 11\b/.test(gradle) && /versionName "1\.0\.10"/.test(gradle), 'versionCode 11 / 1.0.10');
        a.ok(/"pixlynote_plus"/.test(logic) && /"plus-monthly"/.test(logic) && /"pixlynote_business_plus"/.test(logic) && /"business-plus-monthly"/.test(logic), 'product + base plan ids');
        a.ok(/setObfuscatedAccountId\(accountId\)/.test(java), 'purchase tied to the account');
        a.ok((java.match(/acknowledgePurchase\(/g) || []).length === 1 && /public void acknowledge\(/.test(java), 'acknowledge only from the explicit fallback method');
        a.ok(!/([0-9A-F]{2}:){19}[0-9A-F]{2}/i.test(java + logic) && !/private_key|BEGIN PRIVATE/.test(java + logic), 'no fingerprints or keys');
      }
    }
  ]
};
