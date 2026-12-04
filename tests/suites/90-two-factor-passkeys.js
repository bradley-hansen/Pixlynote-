'use strict';

/**
 * Two-factor sign-in and passkeys (to-do #3). Each account can turn 2FA (authenticator app + backup codes) on and off,
 * and passkeys on and off. Everything is checked by the Worker; here the Worker is a fake in this test process that
 * does real RFC 6238 math and real WebAuthn signature checks (independent of the Worker's own code, which
 * tests/worker/worker-twofa.test.js covers against the emulators). Firebase Auth is an in-page stub, Firestore the
 * in-page mock, both installed per test and removed in finally. Passkeys use Chrome's virtual authenticator on
 * http://localhost (WebAuthn does not allow an IP address as the site), served by the same local test server.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const SHOTS = path.join(__dirname, '..', '..', 'shots', 'twofa');
const COVERS = [
  'el:#btn-ac-open-2fa', 'el:#btn-ac-sa-tab-security', 'el:#ac-view-2fa', 'el:#ac-2fa-status-pill', 'el:#ac-2fa-summary-badge', 'el:#btn-ac-2fa-turn-on',
  'el:#ac-2fa-setup', 'el:#ac-2fa-qr', 'el:#ac-2fa-secret', 'el:#btn-ac-2fa-copy-key', 'el:#ac-2fa-otpauth-link',
  'el:#ac-2fa-code-input', 'el:#btn-ac-2fa-cancel-setup', 'el:#btn-ac-2fa-verify-btn', 'el:#ac-2fa-backup',
  'el:#ac-2fa-backup-list', 'el:#btn-ac-2fa-copy-backup', 'el:#btn-ac-2fa-backup-done', 'el:#ac-2fa-on',
  'el:#btn-ac-2fa-turn-off', 'el:#ac-2fa-off-confirm', 'el:#ac-2fa-off-code', 'el:#btn-ac-2fa-off-cancel',
  'el:#btn-ac-2fa-off-confirm', 'el:#ac-2fa-msg', 'el:#ac-2fa-unavailable', 'el:#ac-pk-card', 'el:#ac-pk-status-pill',
  'el:#ac-pk-list', 'el:#btn-ac-pk-add', 'el:#btn-ac-pk-turn-off', 'el:#ac-pk-off-confirm', 'el:#btn-ac-pk-off-cancel',
  'el:#btn-ac-pk-off-confirm', 'el:#ac-pk-msg', 'el:#login-2fa-modal', 'el:#login-2fa-code', 'el:#btn-login-2fa-submit',
  'el:#btn-login-2fa-cancel', 'el:#btn-login-passkey'
];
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
function cbor(b, o) {
  const ib = b[o++], mt = ib >> 5, ai = ib & 31; let n;
  if (ai < 24) n = ai; else if (ai === 24) n = b[o++]; else if (ai === 25) { n = b.readUInt16BE(o); o += 2; } else if (ai === 26) { n = b.readUInt32BE(o); o += 4; } else throw new Error('cbor');
  if (mt === 0) return [n, o]; if (mt === 1) return [-1 - n, o];
  if (mt === 2) return [b.subarray(o, o + n), o + n]; if (mt === 3) return [b.subarray(o, o + n).toString(), o + n];
  if (mt === 4) { const a = []; for (let i = 0; i < n; i++) { const [v, o2] = cbor(b, o); a.push(v); o = o2; } return [a, o]; }
  if (mt === 5) { const m = {}; for (let i = 0; i < n; i++) { const [k, o2] = cbor(b, o); const [v, o3] = cbor(b, o2); m[String(k)] = v; o = o3; } return [m, o]; }
  if (mt === 7) return [ai === 21, o];
  throw new Error('cbor');
}
const sha = (b) => crypto.createHash('sha256').update(b).digest();
const b64u = (b) => Buffer.from(b).toString('base64url');

function makeFakeWorker(cfg) {
  const st = { secret: '', pending: '', lastStep: 0, backups: [], passkeys: [], regCh: '', loginCh: '', fail: {}, calls: [], rpId: cfg.rpId || 'localhost', origin: cfg.origin || '' };
  const reply = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body), headers: { 'Access-Control-Allow-Origin': '*' } });
  const pub = () => st.passkeys.map((k) => ({ id: k.id, name: k.name, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt }));
  async function handler(route) {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } });
    const p = new URL(req.url()).pathname;
    let body = {}; try { body = JSON.parse(req.postData() || '{}'); } catch (e) {}
    st.calls.push({ p, body });
    if (st.fail[p]) { const f = st.fail[p]; delete st.fail[p]; if (f === 'abort') return route.abort(); return reply(route, f.status, f.body); }
    if (cfg.oldWorker) return reply(route, 404, { error: 'not_found' });
    const who = /^idt\.([\w-]+)\.([01])$/.exec(String(body.idToken || ''));
    const needAuth = !/\/passkey\/login\//.test(p);
    if (needAuth && (!who || who[1] !== cfg.uid)) return reply(route, 401, { ok: false, error: 'unauthorized' });
    const mfa = who && who[2] === '1';
    const second = (code) => {
      const c = String(code || '').trim();
      if (/^\d{6}$/.test(c)) { for (const d of [-1, 0, 1]) { const s = stepNow() + d; if (s > st.lastStep && totp(st.secret, s) === c) { st.lastStep = s; return 'code'; } } return ''; }
      const n = c.toLowerCase().replace(/[^a-z0-9]/g, ''); const i = st.backups.indexOf(n);
      if (i >= 0) { st.backups.splice(i, 1); return 'backup'; }
      return '';
    };
    switch (p) {
      case '/2fa/status': return reply(route, 200, { ok: true, totp: !!st.secret, backupCodesLeft: st.backups.length, passkeys: pub(), sessionVerified: mfa });
      case '/2fa/setup':
        if (st.secret) return reply(route, 409, { ok: false, error: 'already_on' });
        st.pending = Array.from(crypto.randomBytes(32), (b) => B32[b & 31]).join('');
        return reply(route, 200, { ok: true, secret: st.pending, otpauth: `otpauth://totp/Pixlynote%3A${cfg.username}?secret=${st.pending}&issuer=Pixlynote&algorithm=SHA1&digits=6&period=30` });
      case '/2fa/enable': {
        if (!st.pending) return reply(route, 410, { ok: false, error: 'setup_expired' });
        const c = String(body.code || ''); let ok = -1;
        for (const d of [-1, 0, 1]) if (totp(st.pending, stepNow() + d) === c) ok = stepNow() + d;
        if (ok < 0) return reply(route, 400, { ok: false, error: 'wrong_code' });
        st.secret = st.pending; st.pending = ''; st.lastStep = ok;
        const codes = Array.from({ length: 10 }, (_, i) => crypto.randomBytes(4).toString('hex').replace(/[01]/g, 'k').slice(0, 4) + '-' + crypto.randomBytes(4).toString('hex').replace(/[01]/g, 'm').slice(0, 4) + (i ? '' : ''));
        st.backups = codes.map((x) => x.replace('-', ''));
        return reply(route, 200, { ok: true, backupCodes: codes, customToken: 'ct.' + cfg.uid });
      }
      case '/2fa/verify': {
        if (!st.secret) return reply(route, 409, { ok: false, error: 'not_on' });
        const used = second(body.code);
        if (!used) return reply(route, 400, { ok: false, error: 'wrong_code' });
        return reply(route, 200, { ok: true, customToken: 'ct.' + cfg.uid, usedBackupCode: used === 'backup', backupCodesLeft: st.backups.length });
      }
      case '/2fa/disable': {
        if (!st.secret) return reply(route, 409, { ok: false, error: 'not_on' });
        if (!second(body.code)) return reply(route, 400, { ok: false, error: 'wrong_code' });
        st.secret = ''; st.backups = []; st.lastStep = 0;
        return reply(route, 200, { ok: true });
      }
      case '/passkey/register/options':
        if (st.secret && !mfa) return reply(route, 403, { ok: false, error: 'verify_first' });
        st.regCh = b64u(crypto.randomBytes(32));
        return reply(route, 200, { ok: true, options: { challenge: st.regCh, rp: { id: st.rpId, name: 'Pixlynote' }, user: { id: b64u(Buffer.from(cfg.uid)), name: cfg.username, displayName: '@' + cfg.username }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }], timeout: 20000, attestation: 'none', authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' }, excludeCredentials: st.passkeys.map((k) => ({ type: 'public-key', id: k.id })) } });
      case '/passkey/register/verify': {
        const c = body.credential || {};
        const cd = JSON.parse(Buffer.from(c.clientDataJSON || '', 'base64url').toString() || '{}');
        if (cd.type !== 'webauthn.create' || cd.challenge !== st.regCh || cd.origin !== st.origin) return reply(route, 400, { ok: false, error: 'bad_client_data' });
        const [att] = cbor(Buffer.from(c.attestationObject, 'base64url'), 0);
        const ad = att.authData;
        if (!ad.subarray(0, 32).equals(sha(st.rpId)) || !(ad[32] & 1) || !(ad[32] & 4) || !(ad[32] & 64)) return reply(route, 400, { ok: false, error: 'bad_attestation' });
        const len = ad.readUInt16BE(53), credId = ad.subarray(55, 55 + len);
        const [cose] = cbor(ad, 55 + len);
        if (b64u(credId) !== c.id || cose['3'] !== -7) return reply(route, 400, { ok: false, error: 'bad_credential_id' });
        const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(cose['-2']), y: b64u(cose['-3']) }, format: 'jwk' });
        st.regCh = '';
        st.passkeys.push({ id: c.id, key, count: ad.readUInt32BE(33), name: String(body.name || 'Passkey'), createdAt: Date.now(), lastUsedAt: 0 });
        return reply(route, 200, { ok: true, passkeys: pub() });
      }
      case '/passkey/remove': {
        if (st.secret && !mfa) return reply(route, 403, { ok: false, error: 'verify_first' });
        const before = st.passkeys.length;
        st.passkeys = body.all === true ? [] : st.passkeys.filter((k) => k.id !== body.id);
        if (before && st.passkeys.length === before) return reply(route, 404, { ok: false, error: 'not_found' });
        return reply(route, 200, { ok: true, passkeys: pub() });
      }
      case '/passkey/login/options':
        if (body.username !== cfg.username || !st.passkeys.length) return reply(route, 404, { ok: false, error: 'no_passkeys' });
        st.loginCh = b64u(crypto.randomBytes(32));
        return reply(route, 200, { ok: true, options: { challenge: st.loginCh, rpId: st.rpId, timeout: 20000, userVerification: 'required', allowCredentials: st.passkeys.map((k) => ({ type: 'public-key', id: k.id, transports: ['internal'] })) } });
      case '/passkey/login/verify': {
        const c = body.credential || {};
        const pk = st.passkeys.find((k) => k.id === c.id);
        const cdj = Buffer.from(c.clientDataJSON || '', 'base64url');
        const cd = JSON.parse(cdj.toString() || '{}');
        const ad = Buffer.from(c.authenticatorData || '', 'base64url');
        const good = !!pk && cd.type === 'webauthn.get' && cd.challenge === st.loginCh && cd.origin === st.origin && ad.subarray(0, 32).equals(sha(st.rpId)) && (ad[32] & 5) === 5
          && crypto.verify('sha256', Buffer.concat([ad, sha(cdj)]), pk.key, Buffer.from(c.signature || '', 'base64url'));
        st.loginCh = '';
        if (!good) return reply(route, 400, { ok: false, error: 'passkey_failed' });
        pk.lastUsedAt = Date.now();
        return reply(route, 200, { ok: true, customToken: 'ct.' + cfg.uid, uid: cfg.uid });
      }
      default: return reply(route, 404, { error: 'not_found' });
    }
  }
  return { st, handler };
}
const ROUTE = /workers\.dev\/(2fa|passkey)\//;
async function withWorker(page, cfg, fn) {
  const w = makeFakeWorker(cfg);
  await page.route(ROUTE, w.handler);
  try { await fn(w); } finally { await page.unroute(ROUTE, w.handler).catch(() => {}); }
}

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
async function shot(page, name) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); }
async function noOverflow(page, a, label) {
  const r = await page.evaluate(() => {
    const v = document.getElementById('ac-view-2fa');
    const bad = Array.from(v.querySelectorAll('*')).filter((el) => el.offsetParent !== null && el.getBoundingClientRect().right > v.getBoundingClientRect().right + 1).map((el) => el.id || el.tagName);
    return { bad, sw: v.scrollWidth, cw: v.clientWidth };
  });
  a.ok(r.sw <= r.cw + 1 && r.bad.length === 0, label + ': nothing sticks out of the view ' + JSON.stringify(r));
}

module.exports = {
  name: 'Two-factor and passkeys',
  tests: [
    {
      name: '2FA view is honest when it cannot work: no Firebase login, a delegate session, an old Worker without the routes, an unexpected reply',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        // openView acts as OWN on this shared account page; keep the page's own user and put it back in finally so later
        // suites on this page still run as their account (setupAuth's snapshot is taken after openView here).
        const pageUser = await page.evaluate(() => ({ cu: Object.assign({}, state.currentUser), loggedIn: state.isLoggedIn, authU: window._pixlyAuthUsername || '' }));
        try {
          // 1) Harness default: no Firebase Auth session for this account.
          await openView(page, h);
          let v = await view(page);
          a.equal(v.pill, 'Unavailable', 'no login: Unavailable'); a.ok(!v.turnOn && !v.addPk, 'no buttons that cannot work');
          a.match(v.unavailable, /log out and log in again/i, 'says what to do');
          await setupAuth(page, SEED, ACCTS, PLAIN); // signed in as another account (delegate-like)
          await openView(page, h);
          v = await view(page);
          a.match(v.unavailable, /Only the account owner/i, 'delegate: only the owner can change this');
          a.ok(!v.turnOn, 'no Turn on for a delegate');
          await page.evaluate((u) => { window._pixlyAuthUsername = u; window.firebase.auth.currentUser = Object.assign({}, window.firebase.auth.currentUser, { uid: 'uid-tfa-owner' }); }, OWN);
          await withWorker(page, { uid: OWN_UID, username: OWN, oldWorker: true }, async () => {
            await openView(page, h);
            v = await view(page);
            a.equal(v.pill, 'Unavailable', 'old live Worker (404): Unavailable');
            a.match(v.unavailable, /aren't available right now/i, 'honest: not available right now');
            a.ok(!v.turnOn, 'no Turn on');
          });
          // The harness Worker answers {ok:true} to unknown routes: not a real status, so still Unavailable.
          await openView(page, h);
          v = await view(page);
          a.equal(v.pill, 'Unavailable', 'unexpected reply shape: Unavailable');
          await shot(page, 'view-unavailable-390');
        } finally {
          await teardownAuth(page);
          await page.evaluate((p) => { state.currentUser = p.cu; state.isLoggedIn = p.loggedIn; window._pixlyAuthUsername = p.authU; }, pageUser).catch(() => {});
        }
      }
    },
    {
      name: '2FA turn on: wrong code keeps it Off; the right code turns it On, shows 10 backup codes once and keeps this session verified',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await setupAuth(page, SEED, ACCTS, OWN);
          await withWorker(page, { uid: OWN_UID, username: OWN }, async (w) => {
            await openView(page, h);
            let v = await view(page);
            a.equal(v.pill, 'Off', 'starts Off'); a.equal(v.summary, 'Off', 'summary Off'); a.ok(v.turnOn, 'Turn on shown');
            await page.click('#btn-ac-2fa-turn-on');
            await page.waitForFunction(() => !document.getElementById('ac-2fa-setup').classList.contains('hidden'));
            v = await view(page);
            a.equal(v.secret, w.st.pending, 'setup key shown (grouped) is the one the Worker made');
            a.ok(v.otpauth.startsWith('otpauth://totp/Pixlynote%3A' + OWN + '?secret=' + w.st.pending), 'app link carries the key');
            const qr = await page.evaluate((txt) => {
              const c = document.getElementById('ac-2fa-qr'); const n = Number(c.dataset.modules);
              const g = c.getContext('2d'), scale = c.width / (n + 8);
              const dark = (x, y) => g.getImageData(Math.floor((x + 4 + 0.5) * scale), Math.floor((y + 4 + 0.5) * scale), 1, 1).data[0] < 128;
              const m = window.pixlyQrMatrix(txt); let diff = 0;
              for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (dark(x, y) !== m[y][x]) diff++;
              const finder = [[0, 0], [n - 7, 0], [0, n - 7]].every(([fx, fy]) => dark(fx, fy) && dark(fx + 6, fy + 6) && !dark(fx + 1, fy + 1) && dark(fx + 3, fy + 3));
              return { n, diff, finder, w: c.width, visible: c.offsetParent !== null };
            }, v.otpauth);
            a.ok(qr.visible && qr.n >= 21 && qr.n % 4 === 1, 'a QR code is drawn ' + JSON.stringify(qr));
            a.equal(qr.diff, 0, 'canvas matches the QR matrix for the otpauth link');
            a.ok(qr.finder, 'three finder patterns in the corners');
            await page.setViewportSize({ width: 375, height: 760 }); await tick(page);
            await noOverflow(page, a, 'setup 375'); await shot(page, 'setup-375');
            await page.setViewportSize({ width: 390, height: 844 }); await tick(page);
            // Too short, then wrong.
            await typeCode(page, '#ac-2fa-code-input', '12');
            await page.click('#btn-ac-2fa-verify-btn'); await tick(page);
            v = await view(page);
            a.match(v.msg, /6-digit code/, 'too short: asks for 6 digits'); a.equal(w.st.calls.filter((c) => c.p === '/2fa/enable').length, 0, 'not sent');
            const right = totp(w.st.pending, stepNow());
            await typeCode(page, '#ac-2fa-code-input', right === '000000' ? '111111' : '000000');
            await page.click('#btn-ac-2fa-verify-btn'); await tick(page, 300);
            v = await view(page);
            a.match(v.msg, /didn't work/, 'wrong code: honest error'); a.equal(v.pill, 'Off', 'still Off'); a.ok(!w.st.secret, 'Worker: still off'); a.ok(v.setup, 'can try again');
            await shot(page, 'setup-wrong-code-390');
            await typeCode(page, '#ac-2fa-code-input', totp(w.st.pending, stepNow()));
            await page.click('#btn-ac-2fa-verify-btn');
            await page.waitForFunction(() => !document.getElementById('ac-2fa-backup').classList.contains('hidden'), null, { timeout: 5000 });
            v = await view(page);
            a.equal(v.pill, 'On', 'On after the Worker confirmed'); a.equal(v.summary, 'On', 'summary On');
            a.equal(v.backupCodes.length, 10, '10 backup codes shown');
            a.equal(await page.evaluate(() => document.getElementById('btn-ac-pk-add').disabled), false, 'Add a passkey usable right after turning 2FA on');
            a.equal(v.customCalls, 1, 'session swapped to the verified token (stays usable after 2FA is on)');
            a.equal(await page.evaluate(() => window.firebase.auth.currentUser.uid), OWN_UID, 'same account');
            a.match(v.msg, /is on/, 'confirmation');
            await noOverflow(page, a, 'backup 390'); await shot(page, 'backup-codes-390');
            await page.click('#btn-ac-2fa-backup-done'); await tick(page);
            v = await view(page);
            a.ok(!v.backup && v.on, 'codes hidden after "I saved them"'); a.equal(v.left, '10 backup codes left');
            await page.setViewportSize({ width: 1280, height: 860 }); await tick(page);
            await noOverflow(page, a, 'on desktop'); await shot(page, 'on-desktop');
            await page.setViewportSize({ width: 390, height: 844 });
          });
        } finally { await teardownAuth(page); await page.setViewportSize({ width: 390, height: 844 }); }
      }
    },
    {
      name: '2FA failed saves: Worker save_failed, network down, expired setup, or a busy setup step never show On; the state stays Off',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await setupAuth(page, SEED, ACCTS, OWN);
          await withWorker(page, { uid: OWN_UID, username: OWN }, async (w) => {
            await openView(page, h);
            w.st.fail['/2fa/setup'] = 'abort';
            await page.click('#btn-ac-2fa-turn-on'); await tick(page, 300);
            let v = await view(page);
            a.match(v.msg, /Couldn't reach Pixlynote/, 'setup offline: honest'); a.ok(!v.setup && v.pill === 'Off', 'no setup shown, Off');
            await page.click('#btn-ac-2fa-turn-on');
            await page.waitForFunction(() => !document.getElementById('ac-2fa-setup').classList.contains('hidden'));
            for (const [fail, re] of [[{ status: 502, body: { ok: false, error: 'save_failed' } }, /nothing was changed/], ['abort', /Couldn't reach Pixlynote/], [{ status: 429, body: { ok: false, error: 'rate_limited' } }, /wait 15 minutes/]]) {
              w.st.fail['/2fa/enable'] = fail;
              await typeCode(page, '#ac-2fa-code-input', totp(w.st.pending, stepNow()));
              await page.click('#btn-ac-2fa-verify-btn'); await tick(page, 300);
              v = await view(page);
              a.match(v.msg, re, 'failed save message ' + re); a.equal(v.pill, 'Off', 'still Off'); a.equal(v.customCalls, 0, 'session untouched');
            }
            await shot(page, 'enable-failed-390');
            w.st.fail['/2fa/enable'] = { status: 410, body: { ok: false, error: 'setup_expired' } };
            await typeCode(page, '#ac-2fa-code-input', totp(w.st.pending, stepNow()));
            await page.click('#btn-ac-2fa-verify-btn'); await tick(page, 300);
            v = await view(page);
            a.match(v.msg, /timed out/, 'expired setup'); a.ok(!v.setup && v.turnOn && v.pill === 'Off', 'back to Turn on');
            a.ok(!w.st.secret, 'Worker never turned it on');
          });
        } finally { await teardownAuth(page); }
      }
    },
    {
      name: '2FA turn off: needs a current code; wrong code or a failed save keeps it On; a backup code works (lost phone)',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await setupAuth(page, SEED, ACCTS, OWN);
          await withWorker(page, { uid: OWN_UID, username: OWN }, async (w) => {
            w.st.secret = Array.from(crypto.randomBytes(32), (b) => B32[b & 31]).join(''); w.st.backups = ['abcd2345', 'efgh6789'];
            await openView(page, h);
            let v = await view(page);
            a.equal(v.pill, 'On', 'starts On'); a.equal(v.left, '2 backup codes left');
            await page.click('#btn-ac-2fa-turn-off'); await tick(page);
            await page.click('#btn-ac-2fa-off-confirm'); await tick(page);
            v = await view(page);
            a.match(v.msg, /6-digit code .* backup codes/, 'empty: asks for a code'); a.equal(w.st.calls.filter((c) => c.p === '/2fa/disable').length, 0, 'nothing sent');
            await typeCode(page, '#ac-2fa-off-code', '000000' === totp(w.st.secret, stepNow()) ? '111111' : '000000');
            await page.click('#btn-ac-2fa-off-confirm'); await tick(page, 300);
            v = await view(page);
            a.match(v.msg, /didn't work/, 'wrong code refused'); a.equal(v.pill, 'On', 'still On'); a.ok(!!w.st.secret, 'Worker: still on');
            await shot(page, 'off-wrong-code-390');
            w.st.fail['/2fa/disable'] = { status: 502, body: { ok: false, error: 'save_failed' } };
            await typeCode(page, '#ac-2fa-off-code', totp(w.st.secret, stepNow()));
            await page.click('#btn-ac-2fa-off-confirm'); await tick(page, 300);
            v = await view(page);
            a.match(v.msg, /nothing was changed/, 'failed save: honest'); a.equal(v.pill, 'On', 'still On after a failed save');
            await typeCode(page, '#ac-2fa-off-code', 'ABCD-2345');
            await page.click('#btn-ac-2fa-off-confirm'); await tick(page, 300);
            v = await view(page);
            a.equal(v.pill, 'Off', 'backup code turned it off'); a.equal(v.summary, 'Off'); a.ok(!w.st.secret, 'Worker: off'); a.ok(v.turnOn, 'Turn on again available');
            await noOverflow(page, a, 'off 390'); await shot(page, 'off-390');
          });
        } finally { await teardownAuth(page); }
      }
    },
    {
      name: 'Log in with 2FA on: password then code; wrong code keeps you out; Cancel signs out; the right code or a backup code (once) logs in; no-2FA accounts log in exactly as before',
      accounts: ['signed-out'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await setupAuth(page, SEED, ACCTS, '');
          await withWorker(page, { uid: OWN_UID, username: OWN }, async (w) => {
            w.st.secret = Array.from(crypto.randomBytes(32), (b) => B32[b & 31]).join(''); w.st.backups = ['wxyz2345'];
            await page.evaluate((uid) => { window.__tfaClaims[uid] = true; }, OWN_UID);
            const loggedIn = () => page.evaluate((u) => !!(state.isLoggedIn && state.currentUser && state.currentUser.username === u), OWN);
            const modalOpen = () => page.evaluate(() => !document.getElementById('login-2fa-modal').classList.contains('hidden'));
            await h.openLoginForm(page);
            await page.fill('#login-username', OWN); await page.fill('#login-password', OWN_PW);
            for (const vp of [{ width: 375, height: 760 }, { width: 390, height: 844 }, { width: 1280, height: 860 }]) { await page.setViewportSize(vp); await tick(page); await shot(page, 'login-form-' + vp.width); }
            a.ok(await page.isVisible('#btn-login-passkey'), 'passkey login button shown');
            await page.click('#btn-auth-submit');
            await page.waitForFunction(() => !document.getElementById('login-2fa-modal').classList.contains('hidden'), null, { timeout: 5000 }).catch(async (e) => {
              const d = await page.evaluate(() => ({ calls: window.__authCalls, li: state.isLoggedIn, u: state.currentUser && state.currentUser.username, toast: (document.getElementById('toast') || {}).textContent, err: Array.from(document.querySelectorAll('[id*=login][id*=error],[id*=auth][id*=error]')).map((x) => x.id + ':' + x.textContent.trim()).filter((x) => x.length > 12) }));
              throw new Error(e.message + ' DIAG ' + JSON.stringify(d) + ' worker ' + JSON.stringify(w.st.calls.map((c) => c.p)));
            });
            a.ok(!(await loggedIn()), 'not logged in after the password alone');
            a.match(await page.textContent('#login-2fa-username'), new RegExp('@' + OWN));
            for (const vp of [{ width: 375, height: 760 }, { width: 390, height: 844 }, { width: 1280, height: 860 }]) { await page.setViewportSize(vp); await tick(page); await shot(page, 'login-prompt-' + vp.width); }
            const box = await page.evaluate(() => { const r = document.querySelector('#login-2fa-modal > div').getBoundingClientRect(); return { l: r.left, r: r.right, vw: innerWidth }; });
            a.ok(box.l >= 0 && box.r <= box.vw, 'prompt fits the screen');
            await page.setViewportSize({ width: 390, height: 844 });
            await typeCode(page, '#login-2fa-code', '000000' === totp(w.st.secret, stepNow()) ? '111111' : '000000');
            await page.click('#btn-login-2fa-submit'); await tick(page, 400);
            a.ok(await modalOpen(), 'wrong code: prompt stays'); a.match(await page.textContent('#login-2fa-msg'), /didn't work/);
            a.ok(!(await loggedIn()), 'wrong code: not logged in');
            await page.click('#btn-login-2fa-cancel'); await tick(page, 600);
            a.ok(!(await modalOpen()), 'Cancel closes the prompt'); a.ok(!(await loggedIn()), 'Cancel: not logged in');
            const out = await page.evaluate(() => ({ cur: window.firebase.auth.currentUser, signOuts: window.__authCalls.filter((c) => c.fn === 'signOut').length }));
            a.ok(!out.cur && out.signOuts >= 1, 'Cancel signs the password session out ' + JSON.stringify(out));
            // Right code.
            await page.fill('#login-password', OWN_PW);
            await page.click('#btn-auth-submit');
            await page.waitForFunction(() => !document.getElementById('login-2fa-modal').classList.contains('hidden'), null, { timeout: 5000 });
            await typeCode(page, '#login-2fa-code', totp(w.st.secret, stepNow()));
            await page.click('#btn-login-2fa-submit');
            await page.waitForFunction((u) => !!(state.isLoggedIn && state.currentUser && state.currentUser.username === u), OWN, { timeout: 8000 });
            const s1 = await page.evaluate(async () => ({ claims: (await window.firebase.auth.currentUser.getIdTokenResult()).claims, authU: window._pixlyAuthUsername }));
            a.equal(s1.claims.pxmfa, true, 'logged in with a verified session'); a.equal(s1.authU, OWN);
            // Backup code works once.
            await page.evaluate(() => { if (typeof window.performLogout === 'function') window.performLogout(); window.firebase.auth.currentUser = null; });
            await tick(page, 300);
            for (const [i, expectIn] of [[0, true], [1, false]]) {
              await h.openLoginForm(page);
              await page.fill('#login-username', OWN); await page.fill('#login-password', OWN_PW);
              await page.click('#btn-auth-submit');
              await page.waitForFunction(() => !document.getElementById('login-2fa-modal').classList.contains('hidden'), null, { timeout: 5000 });
              await typeCode(page, '#login-2fa-code', 'WXYZ-2345');
              await page.click('#btn-login-2fa-submit'); await tick(page, 700);
              a.equal(await loggedIn(), expectIn, 'backup code attempt ' + (i + 1) + (expectIn ? ' logs in' : ' is refused (used up)'));
              if (expectIn) { await page.evaluate(() => { window.performLogout(); window.firebase.auth.currentUser = null; }); await tick(page, 300); }
              else { a.match(await page.textContent('#login-2fa-msg'), /didn't work/); await page.click('#btn-login-2fa-cancel'); await tick(page, 400); }
            }
            // An account without 2FA: no prompt, logs in as today.
            await h.openLoginForm(page);
            await page.fill('#login-username', PLAIN); await page.fill('#login-password', PLAIN_PW);
            await page.click('#btn-auth-submit');
            await page.waitForFunction((u) => !!(state.isLoggedIn && state.currentUser && state.currentUser.username === u), PLAIN, { timeout: 8000 });
            a.ok(!(await modalOpen()), 'no 2FA prompt for an account without 2FA');
            a.equal(w.st.calls.filter((c) => c.p === '/2fa/verify' && /tfa-plain/.test(c.body.idToken)).length, 0, 'no Worker 2FA call for it');
          });
        } finally { await teardownAuth(page); await reloadSignedOut(page, h); }
      }
    },
    {
      name: 'Cold start: a 2FA account whose saved session is password-only (no verified claim) is logged out and asked to log in again',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await setupAuth(page, SEED, ACCTS, OWN);
          await page.evaluate((uid) => { window.__tfaClaims[uid] = true; }, OWN_UID);
          const r = await page.evaluate(async (u) => {
            state.isLoggedIn = true; state.currentUser = Object.assign({}, state.currentUser, { username: u });
            window.__toasts = []; const o = window.showToast; window.__toastOrig = o;
            window.showToast = (m) => { window.__toasts.push(String(m)); };
            window.__logoutCalls = 0; const lo = window.performLogout; window.__loOrig = lo; window.performLogout = () => { window.__logoutCalls++; };
            const res = await window.pixlyGuard.checkSessionMatchesAccount();
            return { res, toasts: window.__toasts.slice(), logouts: window.__logoutCalls };
          }, OWN);
          a.equal(r.res, 'logged-out'); a.equal(r.logouts, 1); a.ok(r.toasts.some((t) => /two-factor code/.test(t)), JSON.stringify(r.toasts));
          // A verified session for the same account is fine.
          const ok = await page.evaluate(async () => {
            await window.firebase.signInWithCustomToken(window.firebase.auth, 'ct.uid-tfa-owner');
            return window.pixlyGuard.checkSessionMatchesAccount();
          });
          a.equal(ok, 'ok', 'verified session kept');
        } finally {
          await page.evaluate(() => { if (window.__toastOrig) window.showToast = window.__toastOrig; if (window.__loOrig) window.performLogout = window.__loOrig; }).catch(() => {});
          await teardownAuth(page);
        }
      }
    },
    {
      name: 'Passkeys (Chrome virtual authenticator): add one (On), log in with it, failed and canceled saves change nothing, remove one, turn off removes all',
      accounts: ['signed-out'],
      covers: COVERS,
      async run({ page, h, a }) {
        const port = Number(new URL(page.url()).port);
        const origin = 'http://localhost:' + port;
        const ctx = page.context();
        const allowLocalhost = (route) => route.continue();
        const LH = new RegExp('^http://localhost:' + port + '/');
        await ctx.route(LH, allowLocalhost);
        const cdp = await ctx.newCDPSession(page);
        let authId = null;
        try {
          await page.goto(origin + '/index.html?cb=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 45000 });
          await page.waitForFunction(() => !!(window.state && window.pixlyTwoFactor && typeof performLogin === 'function'), null, { timeout: 30000 });
          await tick(page, 600);
          await cdp.send('WebAuthn.enable');
          authId = (await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })).authenticatorId;
          await setupAuth(page, SEED, ACCTS, OWN);
          await withWorker(page, { uid: OWN_UID, username: OWN, rpId: 'localhost', origin }, async (w) => {
            await openView(page, h);
            let v = await view(page);
            a.equal(v.pkPill, 'Off', 'passkeys start Off'); a.ok(v.addPk && !v.pkOff, 'Add shown, Turn off hidden');
            // Failed save: the Worker refuses the new passkey.
            w.st.fail['/passkey/register/verify'] = { status: 502, body: { ok: false, error: 'try_again' } };
            await page.click('#btn-ac-pk-add'); await tick(page, 1200);
            v = await view(page);
            a.match(v.pkMsg, /nothing was changed/i, 'failed save honest'); a.equal(v.pkPill, 'Off', 'still Off'); a.equal(w.st.passkeys.length, 0);
            // Canceled at the device prompt (user says no).
            await cdp.send('WebAuthn.setUserVerified', { authenticatorId: authId, isUserVerified: false });
            await page.click('#btn-ac-pk-add'); await tick(page, 1500);
            v = await view(page);
            a.ok(/Canceled|couldn't be saved/i.test(v.pkMsg), 'canceled/unverified: honest: ' + v.pkMsg); a.equal(v.pkPill, 'Off', 'still Off');
            await cdp.send('WebAuthn.setUserVerified', { authenticatorId: authId, isUserVerified: true });
            // Real registration.
            await page.click('#btn-ac-pk-add');
            await page.waitForFunction(() => document.getElementById('ac-pk-status-pill').textContent === 'On', null, { timeout: 8000 });
            v = await view(page);
            a.equal(v.pkNames.length, 1, 'one passkey listed'); a.match(v.pkMsg, /Passkey added/); a.ok(v.pkOff, 'Turn off shown');
            const creds = (await cdp.send('WebAuthn.getCredentials', { authenticatorId: authId })).credentials;
            a.equal(creds.length, 1, 'the authenticator holds the new passkey'); a.equal(creds[0].rpId, 'localhost');
            a.equal(Buffer.from(creds[0].credentialId, 'base64').toString('base64url'), w.st.passkeys[0].id, 'same credential id as the Worker stored');
            await noOverflow(page, a, 'passkeys 390'); await shot(page, 'passkeys-on-390');
            await page.setViewportSize({ width: 375, height: 760 }); await tick(page); await shot(page, 'passkeys-on-375');
            await page.setViewportSize({ width: 1280, height: 860 }); await tick(page); await shot(page, 'passkeys-on-desktop');
            await page.setViewportSize({ width: 390, height: 844 });
            // Log in with it from the login page.
            await page.evaluate(() => { if (typeof closeAccountCenterModal === 'function') closeAccountCenterModal(); window.performLogout(); window.firebase.auth.currentUser = null; window._pixlyAuthUsername = ''; });
            await tick(page, 400);
            await h.openLoginForm(page);
            await page.fill('#login-username', '');
            await page.click('#btn-login-passkey'); await tick(page, 400);
            a.ok(!(await page.evaluate(() => state.isLoggedIn)), 'no username: not logged in');
            await page.fill('#login-username', 'nobody_here');
            await page.click('#btn-login-passkey'); await tick(page, 500);
            a.ok(!(await page.evaluate(() => state.isLoggedIn)), 'no passkeys for that name: not logged in');
            // A forged answer (Worker refuses) keeps you out.
            await page.fill('#login-username', '@' + OWN);
            w.st.fail['/passkey/login/verify'] = { status: 400, body: { ok: false, error: 'passkey_failed' } };
            await page.click('#btn-login-passkey'); await tick(page, 1500);
            a.ok(!(await page.evaluate(() => state.isLoggedIn)), 'refused passkey: not logged in');
            await page.click('#btn-login-passkey');
            await page.waitForFunction((u) => !!(state.isLoggedIn && state.currentUser && state.currentUser.username === u), OWN, { timeout: 10000 });
            const s = await page.evaluate(async () => ({ claims: (await window.firebase.auth.currentUser.getIdTokenResult()).claims, authU: window._pixlyAuthUsername, pw: window.__authCalls.filter((c) => c.fn === 'signIn').length }));
            a.equal(s.claims.pxmfa, true, 'passkey login is a verified session'); a.equal(s.authU, OWN); a.equal(s.pw, 0, 'no password was used');
            a.ok(w.st.passkeys[0].lastUsedAt > 0, 'the Worker checked the real signature');
            // Remove (failed, then real), then add another and turn all off.
            await openView(page, h);
            w.st.fail['/passkey/remove'] = { status: 502, body: { ok: false, error: 'try_again' } };
            await page.click('#ac-pk-list [data-pk-remove]'); await tick(page, 400);
            v = await view(page);
            a.equal(v.pkNames.length, 1, 'failed remove keeps it listed'); a.equal(v.pkPill, 'On'); a.match(v.pkMsg, /nothing was changed/i);
            await page.click('#ac-pk-list [data-pk-remove]'); await tick(page, 400);
            v = await view(page);
            a.equal(v.pkPill, 'Off', 'removed: Off'); a.equal(w.st.passkeys.length, 0, 'Worker removed it');
            await page.click('#btn-ac-pk-add');
            await page.waitForFunction(() => document.getElementById('ac-pk-status-pill').textContent === 'On', null, { timeout: 8000 });
            await page.click('#btn-ac-pk-turn-off'); await tick(page);
            await page.click('#btn-ac-pk-off-cancel'); await tick(page);
            a.equal((await view(page)).pkPill, 'On', 'Cancel keeps them');
            await page.click('#btn-ac-pk-turn-off'); await tick(page);
            await shot(page, 'passkeys-off-confirm-390');
            await page.click('#btn-ac-pk-off-confirm'); await tick(page, 400);
            v = await view(page);
            a.equal(v.pkPill, 'Off', 'turned off'); a.equal(w.st.passkeys.length, 0, 'all stored credentials removed'); a.match(v.pkMsg, /still log in with your password/);
            a.ok(w.st.calls.some((c) => c.p === '/passkey/remove' && c.body.all === true), 'remove-all sent');
          });
        } finally {
          if (authId) await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: authId }).catch(() => {});
          await cdp.send('WebAuthn.disable').catch(() => {});
          await cdp.detach().catch(() => {});
          await teardownAuth(page);
          await ctx.unroute(LH, allowLocalhost).catch(() => {});
          await page.setViewportSize({ width: 390, height: 844 }).catch(() => {});
          await reloadSignedOut(page, h);
        }
      }
    }
  ]
};
