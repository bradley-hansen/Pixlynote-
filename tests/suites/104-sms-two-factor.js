'use strict';

/**
 * Two-factor by text message (SMS, Twilio Verify through the Worker). The Worker is a fake in this test process with the
 * same rules as the real one (tests/worker/worker-sms-2fa.test.js tests the real Worker with SMS_MODE=test against the
 * emulators). No real text is ever sent. Firebase Auth is an in-page stub, Firestore the in-page mock.
 * Helpers below are copied from 90-two-factor-passkeys.js (suite files do not share code).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');


const OWN = 'tfa_owner', OWN_UID = 'uid-tfa-owner', OWN_AUTH = 'tfa_owner.0123456789ab@users.pixlynote.app', OWN_PW = 'Owner-pw-1';
const PLAIN = 'tfa_plain', PLAIN_UID = 'uid-tfa-plain', PLAIN_AUTH = 'tfa_plain.0123456789ab@users.pixlynote.app', PLAIN_PW = 'Plain-pw-1';

// ---------- fake Worker (node side) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32dec(s) { let bits = 0, val = 0; const out = []; for (const ch of s) { val = (val << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); }
function totp(secret, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', b32dec(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, '0');
}
const stepNow = () => Math.floor(Date.now() / 30000);

// ---------- in-page Firebase Auth stub (claims included) + mock Firestore ----------
async function setupAuth(page, seed, accounts, signedInAs) {
  await page.evaluate(() => {
    window.__tfaSnap = { cu: Object.assign({}, state.currentUser), loggedIn: state.isLoggedIn, authU: window._pixlyAuthUsername || '' };
  });
  await page.evaluate(installPixlyMockFirestore, seed || {});
  await page.evaluate((names) => {
    names.forEach((n) => {
      localStorage.setItem('pixly_tos_consent_' + n, JSON.stringify({ tosAcceptedAt: 1764000000000, tosVersion: '2026-11-23' }));
      localStorage.setItem('pixly_age_confirm_' + n, JSON.stringify({ confirmedAt: 1764000000000, kind: '13+', version: '13+' }));
    });
  }, [OWN, PLAIN]);
  await page.evaluate(([accts, me]) => {
    const fb = window.firebase;
    delete fb.__pixlyGuarded; delete fb.__raw;
    const calls = []; window.__authCalls = calls;
    window.__tfaClaims = window.__tfaClaims || {};
    const mkUser = (uid, email, mfa) => ({
      uid, email, isAnonymous: false,
      getIdToken: async () => 'idt.' + uid + '.' + (mfa ? 1 : 0),
      getIdTokenResult: async () => ({ claims: Object.assign({}, window.__tfaClaims[uid] ? { pxtfa: true } : {}, mfa ? { pxmfa: true } : {}) })
    });
    fb.auth = { currentUser: null };
    const users = {}; accts.forEach((a) => { users[a.email] = a; });
    fb.signInWithEmailAndPassword = async (auth, email, p) => {
      calls.push({ fn: 'signIn', email });
      const u = users[email];
      if (!u || 'pixlynote_v1:' + u.pw !== p) throw Object.assign(new Error('bad'), { code: 'auth/invalid-credential' });
      auth.currentUser = mkUser(u.uid, email, false);
      return { user: auth.currentUser };
    };
    fb.signInWithCustomToken = async (auth, t) => {
      calls.push({ fn: 'custom', t });
      if (window.__customTokenFails) throw Object.assign(new Error('net'), { code: 'auth/network-request-failed' });
      const uid = String(t).replace(/^ct\./, '');
      const a = accts.find((x) => x.uid === uid);
      auth.currentUser = mkUser(uid, a ? a.email : '', true);
      return { user: auth.currentUser };
    };
    fb.createUserWithEmailAndPassword = async () => { calls.push({ fn: 'create' }); throw Object.assign(new Error('not in this test'), { code: 'auth/operation-not-allowed' }); };
    fb.signOut = async (auth) => { calls.push({ fn: 'signOut' }); auth.currentUser = null; };
    window.installPixlyDataGuard(fb);
    if (me) { const a = accts.find((x) => x.username === me); fb.auth.currentUser = mkUser(a.uid, a.email, false); window._pixlyAuthUsername = me; }
  }, [accounts, signedInAs || '']);
}
async function teardownAuth(page) {
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
  await page.evaluate(() => {
    const s = window.__tfaSnap; if (!s) return;
    state.currentUser = s.cu; state.isLoggedIn = s.loggedIn; window._pixlyAuthUsername = s.authU;
    window.__tfaSnap = null; window.__tfaClaims = {}; window.__customTokenFails = false;
    const m = document.getElementById('login-2fa-modal'); if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
    if (window.pixlyTwoFactor) window.pixlyTwoFactor.reset();
  }).catch(() => {});
}
const ACCTS = [{ username: OWN, uid: OWN_UID, email: OWN_AUTH, pw: OWN_PW }, { username: PLAIN, uid: PLAIN_UID, email: PLAIN_AUTH, pw: PLAIN_PW }];
const SEED = {
  ['users/' + OWN]: { username: OWN, fullName: 'TFA Owner', uid: OWN_UID, authEmail: OWN_AUTH },
  ['users/' + PLAIN]: { username: PLAIN, fullName: 'TFA Plain', uid: PLAIN_UID, authEmail: PLAIN_AUTH }
};
const tick = (page, ms) => page.waitForTimeout(ms || 150);
async function reloadSignedOut(page, h) {
  await h.clearLoginSession(page);
  await h.loadApp(page, { port: Number(new URL(page.url()).port) });
}
// The settings view, as the signed-in account (state.currentUser = OWN).
async function openView(page, h) {
  await h.closeOverlays(page);
  await page.evaluate((u) => {
    state.isLoggedIn = true;
    state.currentUser = Object.assign({}, state.currentUser || {}, { username: u, fullName: 'TFA Owner', accountType: 'personal' });
    openAccountCenterModal();
    setAccountCenterView('securityAccess');
  }, OWN);
  await tick(page, 120);
  // Another suite may have left the Apps and sessions tab open; pick Security the way a person would.
  await page.click('#btn-ac-sa-tab-security');
  await tick(page, 80);
  await page.click('#btn-ac-open-2fa', { timeout: 6000 }).catch(async (e) => {
    const d = await page.evaluate(() => {
      const chain = []; let el = document.getElementById('btn-ac-open-2fa');
      while (el && el !== document.body) { const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || el.classList.contains('hidden')) chain.push((el.id || el.tagName) + ':' + cs.display + '/' + cs.visibility); el = el.parentElement; }
      return { chain, vp: [innerWidth, innerHeight], user: state.currentUser && state.currentUser.username, li: state.isLoggedIn };
    });
    throw new Error(e.message.split('\n')[0] + ' DIAG ' + JSON.stringify(d));
  });
  await page.waitForFunction(() => { const p = document.getElementById('ac-2fa-status-pill'); return p && p.textContent !== '…'; }, null, { timeout: 5000 });
  await tick(page, 80);
}
const view = (page) => page.evaluate(() => {
  const vis = (id) => { const el = document.getElementById(id); return !!(el && !el.classList.contains('hidden') && el.offsetParent !== null); };
  const txt = (id) => { const el = document.getElementById(id); return el ? el.textContent.trim() : ''; };
  return {
    pill: txt('ac-2fa-status-pill'), pkPill: txt('ac-pk-status-pill'), summary: txt('ac-2fa-summary-badge'),
    turnOn: vis('btn-ac-2fa-turn-on'), setup: vis('ac-2fa-setup'), on: vis('ac-2fa-on'), backup: vis('ac-2fa-backup'),
    msg: vis('ac-2fa-msg') ? txt('ac-2fa-msg') : '', pkMsg: vis('ac-pk-msg') ? txt('ac-pk-msg') : '',
    unavailable: vis('ac-2fa-unavailable') ? txt('ac-2fa-unavailable') : '', addPk: vis('btn-ac-pk-add'), pkOff: vis('btn-ac-pk-turn-off'),
    pkNames: Array.from(document.querySelectorAll('#ac-pk-list [data-pk-remove]')).map((b) => b.closest('div.flex').querySelector('.truncate').textContent),
    backupCodes: Array.from(document.querySelectorAll('#ac-2fa-backup-list > div')).map((d) => d.textContent.trim()),
    left: txt('ac-2fa-backup-left'), secret: txt('ac-2fa-secret').replace(/\s+/g, ''), otpauth: (document.getElementById('ac-2fa-otpauth-link') || {}).getAttribute ? document.getElementById('ac-2fa-otpauth-link').getAttribute('href') : '',
    customCalls: (window.__authCalls || []).filter((c) => c.fn === 'custom').length
  };
});
async function typeCode(page, sel, code) { await page.fill(sel, ''); await page.fill(sel, code); }
async function noOverflow(page, a, label) {
  const r = await page.evaluate(() => {
    const v = document.getElementById('ac-view-2fa');
    const bad = Array.from(v.querySelectorAll('*')).filter((el) => el.offsetParent !== null && el.getBoundingClientRect().right > v.getBoundingClientRect().right + 1).map((el) => el.id || el.tagName);
    return { bad, sw: v.scrollWidth, cw: v.clientWidth };
  });
  a.ok(r.sw <= r.cw + 1 && r.bad.length === 0, label + ': nothing sticks out of the view ' + JSON.stringify(r));
}

// ---------- fake Worker for text message (SMS) 2FA ----------
// Mirrors the Worker's rules (tests/worker/worker-sms-2fa.test.js covers the real Worker against the emulators):
// the Worker uses the profile number only, US numbers only, a 30 s resend cooldown, codes expire, and a number that no
// longer matches turns SMS off (2FA fully off when SMS was the only method). No real text is ever sent: SMS_MODE=test.
const mask = (e) => e ? '(•••) •••-' + e.slice(-4) : '';
function makeSmsWorker(cfg) {
  const st = { secret: '', lastStep: 0, backups: [], phone: cfg.phone === undefined ? '+15550100147' : cfg.phone, smsOn: false, smsPhone: '', offReason: '', offAt: 0,
    code: '', codeExp: 0, tries: 0, lastSend: 0, fail: {}, calls: [], sent: [], claim: false };
  const reply = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body), headers: { 'Access-Control-Allow-Origin': '*' } });
  const us = () => /^\+1\d{10}$/.test(st.phone);
  const on = () => !!st.secret || st.smsOn;
  function reconcile() {
    if (st.smsOn && st.smsPhone !== st.phone) {
      st.offReason = us() ? 'phone_changed' : 'phone_removed'; st.offAt = Date.now();
      st.smsOn = false; st.smsPhone = '';
      if (!st.secret) { st.backups = []; st.claim = false; }
      return st.offReason;
    }
    return '';
  }
  const smsPub = () => ({ available: us(), enabled: st.smsOn, phone: us() ? mask(st.phone) : '', usOnly: !!st.phone && !us(), offReason: st.smsOn ? '' : st.offReason, offAt: st.offAt, test: true });
  function checkSms(c) {
    if (!st.code) return 'code_expired';
    if (Date.now() > st.codeExp) { st.code = ''; return 'code_expired'; }
    if (c !== st.code) { st.tries++; if (st.tries >= 5) { st.code = ''; return 'too_many_attempts'; } return 'wrong_code'; }
    st.code = ''; return '';
  }
  const second = (body) => {
    if (body.smsCode) { if (!st.smsOn) return { err: 'wrong_code' }; const e = checkSms(String(body.smsCode)); return e ? { err: e } : { ok: 'sms' }; }
    const c = String(body.code || '').trim();
    if (/^\d{6}$/.test(c)) { if (!st.secret) return { err: 'wrong_code' }; for (const d of [-1, 0, 1]) { const s = stepNow() + d; if (s > st.lastStep && totp(st.secret, s) === c) { st.lastStep = s; return { ok: 'code' }; } } return { err: 'wrong_code' }; }
    const n = c.toLowerCase().replace(/[^a-z0-9]/g, ''); const i = st.backups.indexOf(n);
    if (i >= 0) { st.backups.splice(i, 1); return { ok: 'backup' }; }
    return { err: 'wrong_code' };
  };
  async function handler(route) {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } });
    const p = new URL(req.url()).pathname;
    let body = {}; try { body = JSON.parse(req.postData() || '{}'); } catch (e) {}
    st.calls.push({ p, body });
    if (st.fail[p]) { const f = st.fail[p]; delete st.fail[p]; return reply(route, f.status, f.body); }
    const who = /^idt\.([\w-]+)\.([01])$/.exec(String(body.idToken || ''));
    if (!who || who[1] !== cfg.uid) return reply(route, 401, { ok: false, error: 'unauthorized' });
    const mfa = who[2] === '1';
    switch (p) {
      case '/2fa/status': { const off = reconcile(); return reply(route, 200, { ok: true, totp: !!st.secret, twoFactorOn: on(), backupCodesLeft: on() ? st.backups.length : 0, passkeys: [], sms: smsPub(), smsTurnedOff: off, sessionVerified: mfa }); }
      case '/2fa/sms/send': {
        const off = reconcile(); if (off) return reply(route, 409, { ok: false, error: 'sms_off', reason: off, twoFactorOn: on() });
        if (!us()) return reply(route, 409, { ok: false, error: st.phone ? 'us_only' : 'no_phone' });
        if (!st.smsOn && on() && !mfa) return reply(route, 403, { ok: false, error: 'verify_first' });
        const wait = Math.ceil((st.lastSend + 30000 - Date.now()) / 1000);
        if (wait > 0) return reply(route, 429, { ok: false, error: 'rate_limited', retryAfter: wait });
        st.lastSend = Date.now(); st.code = String(crypto.randomInt(0, 1000000)).padStart(6, '0'); st.codeExp = Date.now() + 600000; st.tries = 0;
        st.sent.push({ to: st.phone, code: st.code });
        return reply(route, 200, { ok: true, sent: true, phone: mask(st.phone), resendAfter: 30, purpose: st.smsOn ? 'sign_in' : 'enroll', test: true, debug_code: st.code });
      }
      case '/2fa/sms/enable': {
        reconcile();
        if (st.smsOn) return reply(route, 409, { ok: false, error: 'already_on' });
        if (on() && !mfa) return reply(route, 403, { ok: false, error: 'verify_first' });
        if (!us()) return reply(route, 409, { ok: false, error: st.phone ? 'us_only' : 'no_phone' });
        const e = checkSms(String(body.code || '')); if (e) return reply(route, 400, { ok: false, error: e });
        let codes = null;
        if (!on()) { codes = Array.from({ length: 10 }, () => crypto.randomBytes(4).toString('hex').replace(/[01]/g, 'k').slice(0, 4) + '-' + crypto.randomBytes(4).toString('hex').replace(/[01]/g, 'm').slice(0, 4)); st.backups = codes.map((x) => x.replace('-', '')); st.claim = true; }
        st.smsOn = true; st.smsPhone = st.phone; st.offReason = '';
        return reply(route, 200, { ok: true, customToken: 'ct.' + cfg.uid, backupCodes: codes, phone: mask(st.phone) });
      }
      case '/2fa/verify': {
        if (body.smsCode) { const off = reconcile(); if (off) return reply(route, 409, { ok: false, error: 'sms_off', reason: off, twoFactorOn: on() }); }
        if (!on()) return reply(route, 409, { ok: false, error: 'not_on' });
        const r = second(body);
        if (r.err) return reply(route, 400, { ok: false, error: r.err });
        return reply(route, 200, { ok: true, customToken: 'ct.' + cfg.uid, usedBackupCode: r.ok === 'backup', backupCodesLeft: st.backups.length, usedSms: r.ok === 'sms' });
      }
      case '/2fa/disable': {
        const method = body.method === 'app' || body.method === 'sms' ? body.method : 'all';
        const off = reconcile(); if (off && method === 'sms') return reply(route, 409, { ok: false, error: 'sms_off', reason: off, twoFactorOn: on() });
        if (!on() || (method === 'app' && !st.secret) || (method === 'sms' && !st.smsOn)) return reply(route, 409, { ok: false, error: 'not_on' });
        const r = second(body); if (r.err) return reply(route, 400, { ok: false, error: r.err });
        if (method !== 'sms') { st.secret = ''; st.lastStep = 0; }
        if (method !== 'app') { st.smsOn = false; st.smsPhone = ''; st.offReason = ''; }
        if (!on()) { st.backups = []; st.claim = false; }
        return reply(route, 200, { ok: true, method, twoFactorOn: on(), totp: !!st.secret, smsOn: st.smsOn, backupCodesLeft: on() ? st.backups.length : 0 });
      }
      default: return reply(route, 404, { error: 'not_found' });
    }
  }
  return { st, handler };
}
const ROUTE = /workers\.dev\/(2fa|passkey)\//;
async function withWorker(page, cfg, fn) {
  const w = makeSmsWorker(cfg);
  await page.route(ROUTE, w.handler);
  try { await fn(w); } finally { await page.unroute(ROUTE, w.handler).catch(() => {}); }
}
const SHOTS = process.env.SMS2FA_SHOTS || path.join(__dirname, '..', '..', 'shots', 'sms2fa');
async function shot(page, name) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); }
async function shots(page, name) {
  for (const vp of [{ width: 390, height: 844 }, { width: 1280, height: 860 }]) { await page.setViewportSize(vp); await tick(page, 120); await shot(page, name + '-' + vp.width); }
  await page.setViewportSize({ width: 390, height: 844 }); await tick(page, 80);
}
const sv = (page) => page.evaluate(() => {
  const vis = (id) => { const el = document.getElementById(id); return !!(el && !el.classList.contains('hidden') && el.offsetParent !== null); };
  const txt = (id) => { const el = document.getElementById(id); return el ? el.textContent.trim() : ''; };
  const b = (id) => document.getElementById(id) || {};
  return {
    pill: txt('ac-2fa-status-pill'), summary: txt('ac-2fa-summary-badge'), method: vis('ac-2fa-method'), smsTabDisabled: !!b('btn-ac-2fa-method-sms').disabled,
    smsSelected: b('btn-ac-2fa-method-sms').getAttribute && b('btn-ac-2fa-method-sms').getAttribute('aria-selected') === 'true',
    nophone: vis('ac-2fa-sms-nophone') ? txt('ac-2fa-sms-nophone') : '', appPanel: vis('ac-2fa-app-panel'), smsPanel: vis('ac-2fa-sms-panel'),
    smsSetup: vis('ac-2fa-sms-setup'), smsSendBtn: vis('btn-ac-2fa-sms-send'), smsVerify: vis('ac-2fa-sms-verify'), resend: txt('btn-ac-2fa-sms-resend'), resendDisabled: !!b('btn-ac-2fa-sms-resend').disabled,
    smsOn: vis('ac-2fa-sms-on'), smsOnText: txt('ac-2fa-sms-on-text'), notice: vis('ac-2fa-sms-notice') ? txt('ac-2fa-sms-notice') : '', phone: txt('ac-2fa-sms-phone'),
    on: vis('ac-2fa-on'), turnOn: vis('btn-ac-2fa-turn-on'), backup: vis('ac-2fa-backup'), backupCodes: Array.from(document.querySelectorAll('#ac-2fa-backup-list > div')).map((d) => d.textContent.trim()),
    msg: vis('ac-2fa-msg') ? txt('ac-2fa-msg') : '', smsLeft: txt('ac-2fa-sms-backup-left'), appOffLabel: txt('btn-ac-2fa-turn-off'),
    customCalls: (window.__authCalls || []).filter((c) => c.fn === 'custom').length
  };
});
async function openSmsTab(page) { await page.click('#btn-ac-2fa-method-sms'); await tick(page, 100); }
const loggedIn = (page, u) => page.evaluate((x) => !!(state.isLoggedIn && state.currentUser && state.currentUser.username === x), u || OWN);
const modalOpen = (page) => page.evaluate(() => !document.getElementById('login-2fa-modal').classList.contains('hidden'));
async function passwordStep(page, h) {
  await h.openLoginForm(page);
  await page.fill('#login-username', OWN); await page.fill('#login-password', OWN_PW);
  await page.click('#btn-auth-submit');
  await page.waitForFunction(() => !document.getElementById('login-2fa-modal').classList.contains('hidden'), null, { timeout: 5000 });
  await tick(page, 250);
}
async function logout(page) { await page.evaluate(() => { if (typeof window.performLogout === 'function') window.performLogout(); window.firebase.auth.currentUser = null; }); await tick(page, 300); }
const lastBody = (w, p) => { const c = w.st.calls.filter((x) => x.p === p); return c.length ? c[c.length - 1].body : null; };
const COVERS = ['el:#ac-2fa-method', 'el:#btn-ac-2fa-method-app', 'el:#btn-ac-2fa-method-sms', 'el:#ac-2fa-sms-nophone', 'el:#ac-2fa-app-panel', 'el:#ac-2fa-sms-panel',
  'el:#ac-2fa-sms-notice', 'el:#ac-2fa-sms-setup', 'el:#ac-2fa-sms-phone', 'el:#btn-ac-2fa-sms-send', 'el:#ac-2fa-sms-verify', 'el:#ac-2fa-sms-code', 'el:#btn-ac-2fa-sms-cancel',
  'el:#btn-ac-2fa-sms-verify-btn', 'el:#btn-ac-2fa-sms-resend', 'el:#ac-2fa-sms-on', 'el:#ac-2fa-sms-on-text', 'el:#ac-2fa-sms-backup-left', 'el:#btn-ac-2fa-sms-turn-off',
  'el:#ac-2fa-sms-off-confirm', 'el:#ac-2fa-sms-off-code', 'el:#btn-ac-2fa-sms-off-send', 'el:#btn-ac-2fa-sms-off-cancel', 'el:#btn-ac-2fa-sms-off-confirm',
  'el:#login-2fa-sms-row', 'el:#btn-login-2fa-sms', 'el:#btn-login-2fa-use-app', 'el:#login-2fa-hint'];
const SEC = () => Array.from(crypto.randomBytes(32), (b) => B32[b & 31]).join('');

module.exports = {
  name: 'Two-factor by text message (SMS)',
  tests: [
    {
      name: 'SMS option needs a phone number: no phone shows the Edit Info note and a disabled Text message tab; a non-US number says US only; the app option is unchanged',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await setupAuth(page, SEED, ACCTS, OWN);
          await withWorker(page, { uid: OWN_UID, username: OWN, phone: '' }, async (w) => {
            await openView(page, h);
            let v = await sv(page);
            a.equal(v.pill, 'Off'); a.ok(v.method, 'method tabs shown'); a.ok(v.smsTabDisabled, 'Text message tab disabled without a phone');
            a.equal(v.nophone, 'Text message (SMS) is only available if a phone number is added in Edit Info.', 'exact no-phone note');
            a.ok(v.appPanel && v.turnOn, 'authenticator app option still there');
            await page.click('#btn-ac-2fa-method-sms', { force: true }).catch(() => {}); await tick(page);
            v = await sv(page); a.ok(!v.smsPanel && !v.smsSelected, 'clicking the disabled tab does nothing');
            a.equal(w.st.calls.filter((c) => c.p === '/2fa/sms/send').length, 0, 'no text attempted');
            await shots(page, 'sms-no-phone');
            await noOverflow(page, a, 'no phone 390');
            w.st.phone = '+447700900123';
            await openView(page, h);
            v = await sv(page); a.ok(v.smsTabDisabled); a.match(v.nophone, /only with a US phone number/);
            await shots(page, 'sms-us-only');
          });
        } finally { await teardownAuth(page); await page.setViewportSize({ width: 390, height: 844 }).catch(() => {}); await reloadSignedOut(page, h); }
      }
    },
    {
      name: 'Turn on SMS: Text me a code, resend cooldown, wrong and expired codes keep it Off, the right code turns it On with 10 backup codes and a verified session',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await setupAuth(page, SEED, ACCTS, OWN);
          await withWorker(page, { uid: OWN_UID, username: OWN }, async (w) => {
            await openView(page, h);
            await openSmsTab(page);
            let v = await sv(page);
            a.ok(v.smsSelected && v.smsPanel && v.smsSetup && v.smsSendBtn, 'SMS setup shown'); a.equal(v.phone, '(•••) •••-0147', 'masked profile number');
            a.ok(!v.appPanel, 'app panel hidden on the SMS tab');
            await shots(page, 'sms-setup');
            await page.click('#btn-ac-2fa-sms-send'); await tick(page, 300);
            v = await sv(page);
            a.equal(w.st.sent.length, 1, 'one (fake) text'); a.equal(w.st.sent[0].to, '+15550100147', 'to the profile number');
            a.ok(!Object.keys(lastBody(w, '/2fa/sms/send')).some((k) => /phone/i.test(k)), 'the page never sends a phone number');
            a.ok(v.smsVerify && v.resendDisabled && /Resend code in \d+s/.test(v.resend), 'resend cooldown ' + v.resend);
            a.match(v.msg, /Code sent to \(•••\) •••-0147/);
            await shots(page, 'sms-code-sent');
            // wrong code
            await typeCode(page, '#ac-2fa-sms-code', w.st.code === '000000' ? '111111' : '000000');
            await page.click('#btn-ac-2fa-sms-verify-btn'); await tick(page, 300);
            v = await sv(page); a.equal(v.pill, 'Off', 'wrong code: still Off'); a.match(v.msg, /didn't work/);
            // expired code
            w.st.codeExp = Date.now() - 1;
            await typeCode(page, '#ac-2fa-sms-code', w.st.code);
            await page.click('#btn-ac-2fa-sms-verify-btn'); await tick(page, 300);
            v = await sv(page); a.equal(v.pill, 'Off', 'expired: still Off'); a.match(v.msg, /expired/i);
            // resend after the cooldown, then the right code
            w.st.lastSend = 0;
            await page.evaluate(() => { const b = document.getElementById('btn-ac-2fa-sms-resend'); b.disabled = false; });
            await page.click('#btn-ac-2fa-sms-resend'); await tick(page, 300);
            a.equal(w.st.sent.length, 2, 'resend sent a new code');
            await typeCode(page, '#ac-2fa-sms-code', w.st.code);
            await page.click('#btn-ac-2fa-sms-verify-btn'); await tick(page, 500);
            v = await sv(page);
            a.equal(v.pill, 'On', 'On after the right code'); a.ok(v.backup && v.backupCodes.length === 10, 'backup codes shown once');
            a.ok(v.customCalls >= 1, 'session swapped to a verified one'); a.ok(w.st.smsOn && w.st.claim);
            await shots(page, 'sms-on-backup-codes');
            await page.click('#btn-ac-2fa-backup-done'); await tick(page);
            await openSmsTab(page);
            v = await sv(page); a.ok(v.smsOn, 'SMS on state'); a.match(v.smsOnText, /Text message codes are on/); a.equal(v.smsLeft, '10 backup codes left');
            a.equal(v.summary, 'On', 'summary counts SMS');
            await shots(page, 'sms-on');
          });
        } finally { await teardownAuth(page); await page.setViewportSize({ width: 390, height: 844 }).catch(() => {}); await reloadSignedOut(page, h); }
      }
    },
    {
      name: 'Log in with SMS only: Text me a code (cooldown), wrong / expired / too many codes keep you out, the texted code logs in, a backup code still works, sending too often says when to retry',
      accounts: ['signed-out'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await setupAuth(page, SEED, ACCTS, '');
          await withWorker(page, { uid: OWN_UID, username: OWN }, async (w) => {
            Object.assign(w.st, { smsOn: true, smsPhone: '+15550100147', backups: ['wxyz2345'], claim: true });
            await page.evaluate((uid) => { window.__tfaClaims[uid] = true; }, OWN_UID);
            await passwordStep(page, h);
            a.ok(await page.isVisible('#btn-login-2fa-sms'), 'Text me a code shown');
            a.match(await page.textContent('#login-2fa-hint'), /Tap Text me a code/);
            a.ok(!(await page.isVisible('#btn-login-2fa-use-app')), 'no app link for an SMS-only account');
            a.equal(w.st.sent.length, 0, 'no automatic text');
            await shots(page, 'login-sms-prompt');
            await page.click('#btn-login-2fa-sms'); await tick(page, 300);
            a.equal(w.st.sent.length, 1);
            const btn = await page.evaluate(() => { const b = document.getElementById('btn-login-2fa-sms'); return { d: b.disabled, t: b.textContent }; });
            a.ok(btn.d && /Resend code in \d+s/.test(btn.t), 'login resend cooldown ' + btn.t);
            a.match(await page.textContent('#login-2fa-hint'), /we texted to/);
            await shots(page, 'login-sms-code-sent');
            await typeCode(page, '#login-2fa-code', w.st.code === '000000' ? '111111' : '000000');
            await page.click('#btn-login-2fa-submit'); await tick(page, 400);
            a.ok(await modalOpen(page) && !(await loggedIn(page)), 'wrong code: out'); a.match(await page.textContent('#login-2fa-msg'), /didn't work/);
            a.ok(/^\d{6}$/.test(lastBody(w, '/2fa/verify').smsCode) && !lastBody(w, '/2fa/verify').code, 'sent as smsCode');
            w.st.codeExp = Date.now() - 1;
            await typeCode(page, '#login-2fa-code', w.st.code);
            await page.click('#btn-login-2fa-submit'); await tick(page, 400);
            a.ok(!(await loggedIn(page))); a.match(await page.textContent('#login-2fa-msg'), /expired/i);
            // too many sends (Worker limit)
            w.st.fail['/2fa/sms/send'] = { status: 429, body: { ok: false, error: 'rate_limited', retryAfter: 1800 } };
            await page.evaluate(() => { document.getElementById('btn-login-2fa-sms').disabled = false; });
            await page.click('#btn-login-2fa-sms'); await tick(page, 300);
            a.match(await page.textContent('#login-2fa-msg'), /try again in 30 minutes/, 'rate limit message');
            await shots(page, 'login-sms-rate-limited');
            // too many wrong tries
            w.st.lastSend = 0;
            await page.evaluate(() => { document.getElementById('btn-login-2fa-sms').disabled = false; });
            await page.click('#btn-login-2fa-sms'); await tick(page, 300);
            w.st.tries = 4;
            await typeCode(page, '#login-2fa-code', w.st.code === '000000' ? '111111' : '000000');
            await page.click('#btn-login-2fa-submit'); await tick(page, 400);
            a.match(await page.textContent('#login-2fa-msg'), /Too many wrong codes/);
            // right code
            w.st.lastSend = 0;
            await page.evaluate(() => { document.getElementById('btn-login-2fa-sms').disabled = false; });
            await page.click('#btn-login-2fa-sms'); await tick(page, 300);
            await typeCode(page, '#login-2fa-code', w.st.code);
            await page.click('#btn-login-2fa-submit');
            await page.waitForFunction((u) => !!(state.isLoggedIn && state.currentUser && state.currentUser.username === u), OWN, { timeout: 8000 });
            const s1 = await page.evaluate(async () => (await window.firebase.auth.currentUser.getIdTokenResult()).claims);
            a.equal(s1.pxmfa, true, 'SMS login is a verified session');
            await logout(page);
            // backup code still works
            await passwordStep(page, h);
            await typeCode(page, '#login-2fa-code', 'WXYZ-2345');
            await page.click('#btn-login-2fa-submit');
            await page.waitForFunction((u) => !!(state.isLoggedIn && state.currentUser && state.currentUser.username === u), OWN, { timeout: 8000 });
            a.equal(lastBody(w, '/2fa/verify').code, 'WXYZ-2345', 'backup code sent as code'); a.equal(w.st.backups.length, 0);
          });
        } finally { await teardownAuth(page); await page.setViewportSize({ width: 390, height: 844 }).catch(() => {}); await reloadSignedOut(page, h); }
      }
    },
    {
      name: 'SMS plus authenticator app: the app code still logs in; after Text me a code the texted code works and "Use my authenticator app" switches back; turning off SMS with a texted code keeps the app on',
      accounts: ['signed-out'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await setupAuth(page, SEED, ACCTS, '');
          await withWorker(page, { uid: OWN_UID, username: OWN }, async (w) => {
            Object.assign(w.st, { secret: SEC(), smsOn: true, smsPhone: '+15550100147', backups: ['wxyz2345', 'abcd2345'], claim: true });
            await page.evaluate((uid) => { window.__tfaClaims[uid] = true; }, OWN_UID);
            await passwordStep(page, h);
            a.match(await page.textContent('#login-2fa-hint'), /authenticator app .*or tap Text me a code/);
            await shots(page, 'login-app-or-sms');
            await typeCode(page, '#login-2fa-code', totp(w.st.secret, stepNow()));
            await page.click('#btn-login-2fa-submit');
            await page.waitForFunction((u) => !!(state.isLoggedIn && state.currentUser && state.currentUser.username === u), OWN, { timeout: 8000 });
            a.ok(/^\d{6}$/.test(lastBody(w, '/2fa/verify').code) && !lastBody(w, '/2fa/verify').smsCode, 'TOTP still works (sent as code)');
            await logout(page);
            await passwordStep(page, h);
            await page.click('#btn-login-2fa-sms'); await tick(page, 300);
            a.ok(await page.isVisible('#btn-login-2fa-use-app'), 'switch-back link shown');
            await page.click('#btn-login-2fa-use-app'); await tick(page);
            a.ok(!(await page.isVisible('#btn-login-2fa-use-app')));
            await page.evaluate(() => { document.getElementById('btn-login-2fa-sms').disabled = false; }); w.st.lastSend = 0;
            await page.click('#btn-login-2fa-sms'); await tick(page, 300);
            await typeCode(page, '#login-2fa-code', w.st.code);
            await page.click('#btn-login-2fa-submit');
            await page.waitForFunction((u) => !!(state.isLoggedIn && state.currentUser && state.currentUser.username === u), OWN, { timeout: 8000 });
            a.ok(lastBody(w, '/2fa/verify').smsCode, 'texted code logged in');
            // Account Center: turn off SMS with a texted code
            await page.evaluate((u) => { window._pixlyAuthUsername = u; }, OWN);
            await openView(page, h);
            let v = await sv(page);
            a.equal(v.pill, 'On'); a.equal(v.appOffLabel, 'Turn off authenticator app', 'app turn-off names the app when SMS is on');
            await openSmsTab(page);
            await page.click('#btn-ac-2fa-sms-turn-off'); await tick(page);
            await page.click('#btn-ac-2fa-sms-off-cancel'); await tick(page);
            a.ok(w.st.smsOn, 'Cancel keeps it');
            await page.click('#btn-ac-2fa-sms-turn-off'); await tick(page);
            w.st.lastSend = 0;
            await page.click('#btn-ac-2fa-sms-off-send'); await tick(page, 300);
            await shots(page, 'sms-turn-off-confirm');
            await typeCode(page, '#ac-2fa-sms-off-code', w.st.code === '000000' ? '111111' : '000000');
            await page.click('#btn-ac-2fa-sms-off-confirm'); await tick(page, 300);
            a.ok(w.st.smsOn, 'wrong code: SMS stays on'); a.match((await sv(page)).msg, /didn't work/);
            await typeCode(page, '#ac-2fa-sms-off-code', w.st.code);
            await page.click('#btn-ac-2fa-sms-off-confirm'); await tick(page, 400);
            const b = lastBody(w, '/2fa/disable');
            a.equal(b.method, 'sms'); a.ok(b.smsCode && !b.code, 'texted code sent as smsCode');
            v = await sv(page);
            a.ok(!w.st.smsOn && !!w.st.secret, 'SMS off, app still on'); a.equal(v.pill, 'On', 'still On (app)'); a.match(v.msg, /authenticator app still works/);
            // Turn off the app with a backup code -> 2FA fully off (method all, since SMS is off now)
            await page.click('#btn-ac-2fa-method-app'); await tick(page);
            await page.click('#btn-ac-2fa-turn-off'); await tick(page);
            await typeCode(page, '#ac-2fa-off-code', 'ABCD-2345');
            await page.click('#btn-ac-2fa-off-confirm'); await tick(page, 400);
            a.equal(lastBody(w, '/2fa/disable').method, 'all'); a.equal((await sv(page)).pill, 'Off', 'backup code turned it off');
          });
        } finally { await teardownAuth(page); await page.setViewportSize({ width: 390, height: 844 }).catch(() => {}); await reloadSignedOut(page, h); }
      }
    },
    {
      name: 'Phone removed or changed while SMS is on: SMS turns off and the user is told; SMS-only accounts are not locked out (login goes through, 2FA off); with the app on, app and backup codes keep working',
      accounts: ['signed-out'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await setupAuth(page, SEED, ACCTS, '');
          await withWorker(page, { uid: OWN_UID, username: OWN }, async (w) => {
            // SMS only, phone removed in Edit Info -> next login is not blocked.
            Object.assign(w.st, { smsOn: true, smsPhone: '+15550100147', backups: ['wxyz2345'], claim: true, phone: '' });
            await page.evaluate((uid) => { window.__tfaClaims[uid] = true; }, OWN_UID);
            await h.openLoginForm(page);
            await page.fill('#login-username', OWN); await page.fill('#login-password', OWN_PW);
            await page.click('#btn-auth-submit');
            await page.evaluate((uid) => { setTimeout(() => { window.__tfaClaims[uid] = false; }, 50); }, OWN_UID); // the Worker cleared pxtfa
            await page.waitForFunction((u) => !!(state.isLoggedIn && state.currentUser && state.currentUser.username === u), OWN, { timeout: 8000 });
            a.ok(!w.st.smsOn && !w.st.claim && w.st.offReason === 'phone_removed', 'Worker turned SMS (and 2FA) off');
            await tick(page, 800);
            a.match(await page.evaluate(() => (document.getElementById('toast') || {}).textContent || ''), /phone number was removed/i, 'user is told');
            // Account Center shows the notice.
            await page.evaluate((u) => { window._pixlyAuthUsername = u; }, OWN);
            w.st.offAt = Date.now();
            await openView(page, h);
            let v = await sv(page);
            a.equal(v.pill, 'Off'); a.match(v.notice, /phone number was removed/); a.equal(v.nophone, 'Text message (SMS) is only available if a phone number is added in Edit Info.');
            await shots(page, 'sms-turned-off-notice');
            await h.closeOverlays(page);
            await logout(page);
            // SMS + app, phone changed: the prompt explains, the app code still logs in.
            Object.assign(w.st, { secret: SEC(), smsOn: true, smsPhone: '+15550100147', backups: ['wxyz2345'], claim: true, phone: '+15550100999', offReason: '' });
            await page.evaluate((uid) => { window.__tfaClaims[uid] = true; }, OWN_UID);
            await passwordStep(page, h);
            a.ok(!(await page.isVisible('#btn-login-2fa-sms')), 'no Text me a code after the number changed');
            a.match(await page.textContent('#login-2fa-msg'), /phone number on your account changed.*authenticator app and backup codes still work/);
            await shots(page, 'login-sms-turned-off');
            await typeCode(page, '#login-2fa-code', 'WXYZ-2345');
            await page.click('#btn-login-2fa-submit');
            await page.waitForFunction((u) => !!(state.isLoggedIn && state.currentUser && state.currentUser.username === u), OWN, { timeout: 8000 });
            a.ok(true, 'backup code still logs in');
            // Edit Info changed the number while signed in: afterPhoneChange refreshes and tells the user.
            await page.evaluate((u) => { window._pixlyAuthUsername = u; }, OWN);
            Object.assign(w.st, { smsOn: true, smsPhone: '+15550100147', phone: '' }); // Edit Info removed the number
            await page.evaluate(() => window.pixlyTwoFactor.afterPhoneChange()); await tick(page, 400);
            a.match(await page.evaluate(() => (document.getElementById('toast') || {}).textContent || ''), /Text message codes turned off/, 'toast after Edit Info change');
            a.ok(!w.st.smsOn && !!w.st.secret, 'app stays on');
          });
        } finally { await teardownAuth(page); await page.setViewportSize({ width: 390, height: 844 }).catch(() => {}); await reloadSignedOut(page, h); }
      }
    }
  ]
};
