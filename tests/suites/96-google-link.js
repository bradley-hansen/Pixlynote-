'use strict';

/**
 * COS-68: a Google account linked to a Pixlynote account signs in like a passkey, plus 2FA on a new
 * device when 2FA is on. After this browser has passed Pixlynote 2FA once for that uid, later Google
 * sign-ins skip the prompt (trusted device; the flag survives logout). A new or cleared device is asked
 * once, then trusted. Another uid on the same device is not trusted. The first link still uses the
 * password (and a 2FA code if 2FA is on). Account Info shows the linked Google address only when linked.
 * Every failure stays honest: no success toast, no link to the wrong account. Also checks the signed-out
 * home Google button lines up with Sign up (phone and laptop).
 */

const COVERS = [
  'el:#btn-splash-google',
  'el:#btn-login-google',
  'listener:#btn-splash-google:click',
  'listener:#btn-login-google:click',
  'handler:handleGoogleSignIn',
  'handler:handleLoginAction'
];

const tick = (page, ms) => page.waitForTimeout(ms || 120);

async function loginState(page) {
  return page.evaluate(() => {
    const main = document.getElementById('main-view');
    const mainShown = !!(main && !main.classList.contains('hidden') && getComputedStyle(main).display !== 'none');
    return {
      loggedIn: !!(window.state && state.isLoggedIn),
      username: (window.state && state.currentUser && state.currentUser.username) || '',
      mainShown,
      toast: ((document.getElementById('toast-text') || {}).textContent || '').trim()
    };
  });
}

async function clearToast(page) {
  await page.evaluate(() => { const t = document.getElementById('toast-text'); if (t) t.textContent = ''; });
}

async function vis(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (el.classList.contains('hidden') || cs.display === 'none' || cs.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }, sel);
}

// Firebase Auth model in the page: one Google identity (googleSub) that is either unlinked (a temporary
// Google-only user is made on sign-in) or linked to an account uid. linkWithCredential moves it onto the account.
async function installAuthModel(page, opts) {
  await page.evaluate((opts) => {
    const realLink = window.pixlyGuard && window.pixlyGuard.linkPendingGoogleAfterPassword;
    if (!realLink || String(realLink).indexOf('GOOGLE_LINK_TTL_MS') === -1) throw new Error('pixlyGuard.linkPendingGoogleAfterPassword is not the app function');
    const M = window.__gm = {
      googleEmail: opts.googleEmail,
      linkedTo: opts.linkedTo || null, // account uid the Google identity belongs to
      accounts: opts.accounts || {}, // uid -> { username, tfa }
      tempSeq: 0,
      deleted: [],
      links: [],
      prompts: 0,
      popupError: opts.popupError || ''
    };
    function GoogleAuthProvider() { this.addScope = function () {}; this.setCustomParameters = function () {}; }
    GoogleAuthProvider.credentialFromResult = function () { return { providerId: 'google.com', idToken: 'tok-' + M.googleEmail }; };
    function accountUser(uid) {
      const pd = [{ providerId: 'password', email: M.accounts[uid].username + '@users.pixlynote.test' }];
      if (M.linkedTo === uid) pd.push({ providerId: 'google.com', email: M.googleEmail });
      return { uid, isAnonymous: false, email: M.accounts[uid].username + '@users.pixlynote.test', providerData: pd,
        getIdTokenResult: async () => ({ claims: M.accounts[uid].tfa ? { pxtfa: true } : {} }),
        getIdToken: async () => 'idt.' + uid + '.0' };
    }
    M.accountUser = accountUser;
    window.__prevFirebase = window.firebase || {};
    window.__prevFirebaseReady = window.firebaseReady;
    window.__prevTwoFactor = window.pixlyTwoFactor;
    window.__realLinkPending = realLink;
    window.firebase = Object.assign({}, window.__prevFirebase, {
      auth: { currentUser: null },
      db: {},
      GoogleAuthProvider,
      signInWithPopup: async () => {
        if (M.popupError) throw Object.assign(new Error(M.popupError), { code: M.popupError });
        let user;
        if (M.linkedTo) user = accountUser(M.linkedTo);
        else {
          M.tempSeq += 1;
          user = { uid: 'google-temp-' + M.tempSeq, isAnonymous: false, email: M.googleEmail, displayName: 'G User', photoURL: '',
            providerData: [{ providerId: 'google.com', email: M.googleEmail }], getIdTokenResult: async () => ({ claims: {} }) };
        }
        window.firebase.auth.currentUser = user;
        return { user };
      },
      signOut: async () => { window.firebase.auth.currentUser = null; },
      signInWithCustomToken: async (auth, token) => {
        const uid = String(token).replace(/^ct\./, '');
        const u = accountUser(uid);
        u.getIdTokenResult = async () => ({ claims: { pxtfa: true, pxmfa: true } });
        window.firebase.auth.currentUser = u;
        return { user: u };
      },
      deleteUser: async (user) => { M.deleted.push(user.uid); if (window.firebase.auth.currentUser === user) window.firebase.auth.currentUser = null; },
      linkWithCredential: async (user, cred) => {
        if (M.linkedTo && M.linkedTo !== user.uid) throw Object.assign(new Error('in use'), { code: 'auth/credential-already-in-use' });
        M.links.push(user.uid);
        M.linkedTo = user.uid;
        return { user };
      },
      setDoc: async () => {},
      updateDoc: async () => {},
      doc: (db, ...p) => ({ path: p.join('/') }),
      getDoc: async (ref) => {
        const p = (ref && ref.path) || '';
        if (p.indexOf('uidIndex/') === 0) {
          const acc = M.accounts[p.slice(9)];
          return acc ? { exists: () => true, data: () => ({ username: acc.username }) } : { exists: () => false, data: () => ({}) };
        }
        // Migrated Auth login: handleLoginAction only calls afterPassword when users/{username} has uid + authEmail.
        if (p.indexOf('users/') === 0) {
          const uname = p.slice(6);
          const uid = Object.keys(M.accounts).find((k) => M.accounts[k].username === uname);
          if (uid) {
            return { exists: () => true, data: () => ({ username: uname, uid, authEmail: uname + '@users.pixlynote.test' }) };
          }
        }
        return { exists: () => false, data: () => ({}) };
      },
      signInWithEmailAndPassword: async (auth, email, secret) => {
        const uname = String(email || '').split('@')[0];
        const uid = Object.keys(M.accounts).find((k) => M.accounts[k].username === uname);
        if (!uid || secret !== 'pixlynote_v1:TestPass123!') throw Object.assign(new Error('bad'), { code: 'auth/invalid-credential' });
        const user = accountUser(uid);
        window.firebase.auth.currentUser = user;
        if (auth) auth.currentUser = user;
        return { user };
      },
      createUserWithEmailAndPassword: async () => { throw Object.assign(new Error('not in this test'), { code: 'auth/operation-not-allowed' }); }
    });
    window.firebaseReady = true;
    if (window.pixlyGuard._contactOwners && opts.emailOwners) {
      window.__gmOwnerKeys = Object.keys(opts.emailOwners).map((em) => 'email:' + em);
      Object.keys(opts.emailOwners).forEach((em) => { window.pixlyGuard._contactOwners['email:' + em] = opts.emailOwners[em].slice(); });
    }
    window.pixlyGuard.lookupContactOwners = async (kind, value) => {
      const v = String(value || '').toLowerCase();
      return (kind === 'email' && opts.emailOwners && opts.emailOwners[v]) ? opts.emailOwners[v].slice() : [];
    };
    // The password login of a regression fixture has no Firebase session; the account's own Auth user is what a
    // real password (+2FA) login leaves signed in, so put it there just before the app links Google.
    window.pixlyGuard.linkPendingGoogleAfterPassword = async (u) => {
      const uid = Object.keys(M.accounts).find((k) => M.accounts[k].username === String(u).toLowerCase());
      if (uid) window.firebase.auth.currentUser = accountUser(uid);
      return realLink(u);
    };
    // 2FA: the code prompt appears only when the signed-in Auth user carries the 2FA claim.
    // A successful first-link 2FA also trusts this device for later Google sign-ins (same as the real prompt).
    window.pixlyTwoFactor = Object.assign({}, window.__prevTwoFactor || {}, {
      afterPassword: async (username, user) => {
        const c = user && user.getIdTokenResult ? ((await user.getIdTokenResult()).claims || {}) : {};
        if (c.pxtfa !== true) return { ok: true };
        M.prompts += 1;
        if (M.cancel2fa) return { ok: false, code: '2fa-cancelled' };
        if (user && user.uid) {
          const bytes = new Uint8Array(32);
          crypto.getRandomValues(bytes);
          let raw = '';
          for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]);
          const token = btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
          try { localStorage.setItem('pixly_google_device_' + user.uid, token); } catch (e) {}
          window.__googleTrust = window.__googleTrust || {};
          window.__googleTrust[user.uid] = window.__googleTrust[user.uid] || [];
          if (!window.__googleTrust[user.uid].includes(token)) window.__googleTrust[user.uid].push(token);
        }
        return { ok: true };
      }
    });
  }, opts);
}

async function restoreAuthModel(page) {
  await page.evaluate(() => {
    if (window.__prevFirebase) window.firebase = window.__prevFirebase;
    if (typeof window.__prevFirebaseReady === 'boolean') window.firebaseReady = window.__prevFirebaseReady;
    if (window.__realLinkPending && window.pixlyGuard) window.pixlyGuard.linkPendingGoogleAfterPassword = window.__realLinkPending;
    if (window.__prevTwoFactor !== undefined) window.pixlyTwoFactor = window.__prevTwoFactor;
    if (window.__gmOwnerKeys && window.pixlyGuard && window.pixlyGuard._contactOwners) window.__gmOwnerKeys.forEach((k) => { delete window.pixlyGuard._contactOwners[k]; });
    delete window.__gmOwnerKeys;
    delete window.__prevFirebase; delete window.__prevFirebaseReady; delete window.__realLinkPending; delete window.__prevTwoFactor;
    window._pixlyPendingGoogleLink = null;
    window._pixlyGoogleSignup = null;
    try {
      Object.keys(localStorage).filter((k) => k.indexOf('pixly_google_device_') === 0).forEach((k) => localStorage.removeItem(k));
    } catch (e) {}
    delete window.__googleTrust;
  }).catch(() => {});
}

async function logoutToLogin(page, h) {
  await page.evaluate(() => { try { if (typeof performLogout === 'function') performLogout(); } catch (e) {} });
  await tick(page, 150);
  await h.openLoginForm(page);
}

// Worker mock: /google/login mints pxmfa only when this device already passed 2FA for that uid
// (token listed on window.__googleTrust[uid]). Otherwise verify_first. /2fa/verify with a correct
// code stores the device token (wrong codes never do). fail({status, body}) to refuse /google/login.
const DEVICE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
function corsJson(status, body) {
  return { status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) };
}
async function withGoogleLoginWorker(page, fn) {
  const LOGIN = /workers\.dev\/google\/login/;
  const VERIFY = /workers\.dev\/2fa\/verify/;
  let fail = null;
  await page.evaluate(() => { window.__googleTrust = window.__googleTrust || {}; });
  await page.route(LOGIN, async (route) => {
    let body = {}; try { body = JSON.parse(route.request().postData() || '{}'); } catch (e) {}
    if (fail) return route.fulfill(corsJson(fail.status, fail.body));
    if (!body.idToken) return route.fulfill(corsJson(401, { ok: false, error: 'unauthorized' }));
    const uid = String(body.idToken).split('.')[1] || 'uid-reg-personal';
    const twoFactor = await page.evaluate((id) => !!(window.__gm && window.__gm.accounts && window.__gm.accounts[id] && window.__gm.accounts[id].tfa), uid);
    if (twoFactor) {
      const list = await page.evaluate((id) => (window.__googleTrust && window.__googleTrust[id]) || [], uid);
      if (!DEVICE_TOKEN_RE.test(String(body.deviceToken || '')) || list.indexOf(body.deviceToken) === -1) {
        return route.fulfill(corsJson(401, { ok: false, error: 'verify_first' }));
      }
    }
    return route.fulfill(corsJson(200, { ok: true, customToken: 'ct.' + uid, uid, username: 'reg_personal', trusted: !!twoFactor, twoFactor: !!twoFactor }));
  });
  await page.route(VERIFY, async (route) => {
    let body = {}; try { body = JSON.parse(route.request().postData() || '{}'); } catch (e) {}
    const code = String(body.code || '');
    const uid = String(body.idToken || '').split('.')[1] || 'uid-reg-personal';
    if (code === '000000' || code === 'wrong' || (!/^\d{6}$/.test(code) && code.toLowerCase().replace(/[^a-z0-9]/g, '').length !== 8)) {
      return route.fulfill(corsJson(400, { ok: false, error: 'wrong_code' }));
    }
    let deviceTrusted = false;
    if (DEVICE_TOKEN_RE.test(String(body.deviceToken || ''))) {
      await page.evaluate(({ uid, token }) => {
        window.__googleTrust = window.__googleTrust || {};
        window.__googleTrust[uid] = window.__googleTrust[uid] || [];
        if (window.__googleTrust[uid].indexOf(token) === -1) window.__googleTrust[uid].push(token);
      }, { uid, token: body.deviceToken });
      deviceTrusted = true;
    }
    return route.fulfill(corsJson(200, { ok: true, customToken: 'ct.' + uid, usedBackupCode: false, backupCodesLeft: 8, deviceTrusted }));
  });
  await page.evaluate(() => {
    window.firebase = window.firebase || {};
    window.firebase.signInWithCustomToken = async (auth, token) => {
      const uid = String(token).replace(/^ct\./, '');
      const u = (window.__gm && window.__gm.accountUser) ? window.__gm.accountUser(uid) : { uid, isAnonymous: false, providerData: [{ providerId: 'google.com' }] };
      u.getIdTokenResult = async () => ({ claims: { pxtfa: true, pxmfa: true } });
      window.firebase.auth.currentUser = u;
      return { user: u };
    };
  });
  try { return await fn({ fail: (v) => { fail = v; } }); }
  finally {
    await page.unroute(LOGIN).catch(() => {});
    await page.unroute(VERIFY).catch(() => {});
  }
}

async function trustThisDevice(page, uid) {
  await page.evaluate((uid) => {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    let raw = '';
    for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]);
    const token = btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    localStorage.setItem('pixly_google_device_' + uid, token);
    window.__googleTrust = window.__googleTrust || {};
    window.__googleTrust[uid] = window.__googleTrust[uid] || [];
    if (window.__googleTrust[uid].indexOf(token) === -1) window.__googleTrust[uid].push(token);
  }, uid);
}

async function enterLogin2FA(page, code) {
  await page.waitForFunction(() => {
    const m = document.getElementById('login-2fa-modal');
    return !!(m && !m.classList.contains('hidden') && m.getBoundingClientRect().width > 0);
  }, null, { timeout: 4000 }).catch(() => {});
  await page.fill('#login-2fa-code', code);
  await page.click('#btn-login-2fa-submit');
  await tick(page, 500);
}

const ACC = { 'uid-reg-personal': { username: 'reg_personal', tfa: false } };

// Google (different address) -> sign-up opens -> "Log in" -> password. Returns state after the password.
async function linkViaDifferentEmail(page, h, password) {
  await page.evaluate(() => { if (typeof setAuthMode === 'function') setAuthMode('splash'); });
  await clearToast(page);
  await page.click('#btn-splash-google');
  await tick(page, 300);
  await page.click('#btn-toggle-auth-mode');
  await tick(page, 120);
  await page.fill('#login-username', 'reg_personal');
  await page.fill('#login-password', password);
  await clearToast(page);
  await page.click('#btn-auth-submit');
  await tick(page, 600);
  return loginState(page);
}

module.exports = {
  name: 'Google link',
  tests: [
    {
      name: 'Google link: different Google address links on login, then Google alone signs in after logout (2FA off)',
      accounts: ['signed-out'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          // Earlier tests in the full run may have left a local history entry for this account; start clean.
          await page.evaluate(() => { try { localStorage.removeItem('pixly_profile_history_reg_personal'); window._profileHistory = null; } catch (e) {} });
          await installAuthModel(page, { googleEmail: 'brad.other@gmail.com', accounts: JSON.parse(JSON.stringify(ACC)) });
          await page.evaluate(() => { if (typeof setAuthMode === 'function') setAuthMode('splash'); });
          await page.click('#btn-splash-google');
          await tick(page, 300);
          let st = await loginState(page);
          a.ok(!st.loggedIn, 'not signed in before choosing an account');
          a.ok(await vis(page, '#auth-signup-container'), 'no account uses this Google address, so sign-up opens');
          a.ok(!/Welcome back|linked/i.test(st.toast), 'no success yet');
          await page.click('#btn-toggle-auth-mode');
          await tick(page, 120);
          a.ok(await vis(page, '#auth-login-container'), 'Log in opens from sign-up');
          await page.fill('#login-username', 'reg_personal');
          await page.fill('#login-password', 'TestPass123!');
          await clearToast(page);
          await page.click('#btn-auth-submit');
          await tick(page, 600);
          st = await loginState(page);
          const M = await page.evaluate(() => ({ deleted: window.__gm.deleted.slice(), links: window.__gm.links.slice(), linkedTo: window.__gm.linkedTo, pending: !!window._pixlyPendingGoogleLink }));
          a.ok(st.loggedIn && st.username.toLowerCase() === 'reg_personal', 'signed in as the account whose password was entered');
          a.equal(JSON.stringify(M.deleted), JSON.stringify(['google-temp-1']), 'the temporary Google-only user was removed');
          a.equal(JSON.stringify(M.links), JSON.stringify(['uid-reg-personal']), 'Google was linked to that account, once');
          a.ok(!M.pending, 'nothing is left waiting to link');
          a.ok(/now linked/i.test(st.toast) && /brad\.other@gmail\.com/.test(st.toast), 'linked toast names the Google address (got ' + st.toast + ')');
          // COS-69: the first link is logged under Account Info > Profile History > Google sign-in changes.
          const hist = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('pixly_profile_history_reg_personal') || '{}'); } catch (e) { return {}; } });
          const gl = (hist.google || []);
          a.equal(gl.length, 1, 'one Google history entry for the link (got ' + JSON.stringify(hist) + ')');
          a.ok(gl[0] && gl[0].from === '' && gl[0].to === 'brad.other@gmail.com', 'entry is link -> brad.other@gmail.com (got ' + JSON.stringify(gl[0]) + ')');

          // Logout, then Google again: no password, no sign-up, straight in.
          await logoutToLogin(page, h);
          await page.fill('#login-password', '');
          await clearToast(page);
          await page.click('#btn-login-google');
          await tick(page, 500);
          st = await loginState(page);
          const after = await page.evaluate(() => ({ temp: window.__gm.tempSeq, prompts: window.__gm.prompts }));
          a.ok(st.loggedIn && st.username.toLowerCase() === 'reg_personal', 'Google alone signs in after logout');
          a.ok(st.mainShown, 'main view opens');
          a.equal(after.temp, 1, 'no new temporary Google user (the link held)');
          a.equal(after.prompts, 0, 'no 2FA prompt when 2FA is off');
          a.ok(/Welcome back, @reg_personal/i.test(st.toast), 'welcome toast (got ' + st.toast + ')');

          // Again after another logout (every time, not just once).
          await logoutToLogin(page, h);
          await page.click('#btn-login-google');
          await tick(page, 500);
          st = await loginState(page);
          a.ok(st.loggedIn && st.username.toLowerCase() === 'reg_personal', 'second Google sign-in after logout also works');
        } finally {
          await restoreAuthModel(page);
        }
      }
    },
    {
      name: 'Google link: matching email links on password + 2FA; later Google sign-ins skip 2FA on this trusted device (on and off)',
      accounts: ['signed-out'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await withGoogleLoginWorker(page, async () => {
            await installAuthModel(page, {
              googleEmail: 'reg.personal@example.test',
              accounts: { 'uid-reg-personal': { username: 'reg_personal', tfa: true } },
              emailOwners: { 'reg.personal@example.test': ['reg_personal'] }
            });
            await h.openLoginForm(page);
            await page.click('#btn-login-google');
            await tick(page, 300);
            let st = await loginState(page);
            a.ok(!st.loggedIn, 'not signed in before the password');
            a.ok(/matches @reg_personal/i.test(st.toast), 'asks for the password of the matching account (got ' + st.toast + ')');
            await page.fill('#login-password', 'TestPass123!');
            await page.click('#btn-auth-submit');
            await tick(page, 600);
            st = await loginState(page);
            let M = await page.evaluate(() => ({ links: window.__gm.links.slice(), prompts: window.__gm.prompts }));
            a.ok(st.loggedIn, 'password + 2FA login works for the first link');
            a.equal(JSON.stringify(M.links), JSON.stringify(['uid-reg-personal']), 'Google linked to the matching account');
            a.equal(M.prompts, 1, 'first link asked for the 2FA code (password path)');

            await logoutToLogin(page, h);
            await page.fill('#login-password', '');
            await page.click('#btn-login-google');
            await tick(page, 500);
            st = await loginState(page);
            M = await page.evaluate(() => ({ prompts: window.__gm.prompts, temp: window.__gm.tempSeq, modalHidden: document.getElementById('login-2fa-modal').classList.contains('hidden') }));
            a.ok(st.loggedIn && st.username.toLowerCase() === 'reg_personal', '2FA on: Google signs in with no 2FA prompt');
            a.equal(M.prompts, 1, '2FA on: no new 2FA prompt after the first link');
            a.ok(M.modalHidden, '2FA on: the 2FA modal stays closed');
            a.equal(M.temp, 1, 'no new temporary Google user');

            await logoutToLogin(page, h);
            await page.evaluate(() => { window.__gm.accounts['uid-reg-personal'].tfa = false; });
            await page.click('#btn-login-google');
            await tick(page, 500);
            st = await loginState(page);
            M = await page.evaluate(() => ({ prompts: window.__gm.prompts }));
            a.ok(st.loggedIn, '2FA off: Google alone signs in');
            a.equal(M.prompts, 1, '2FA off: still no new 2FA prompt');

            await logoutToLogin(page, h);
            await page.evaluate(() => { window.__gm.accounts['uid-reg-personal'].tfa = true; });
            await page.click('#btn-login-google');
            await tick(page, 500);
            st = await loginState(page);
            M = await page.evaluate(() => ({ prompts: window.__gm.prompts, links: window.__gm.links.length }));
            a.ok(st.loggedIn, '2FA back on: Google still signs in with no 2FA prompt');
            a.equal(M.prompts, 1, '2FA back on: no 2FA prompt');
            a.equal(M.links, 1, 'never re-linked');
          });
        } finally {
          await restoreAuthModel(page);
        }
      }
    },
    {
      name: 'Google link: wrong password links nothing; the right password then links',
      accounts: ['signed-out'],
      covers: ['handler:handleLoginAction', 'handler:handleGoogleSignIn'],
      async run({ page, h, a }) {
        try {
          await installAuthModel(page, { googleEmail: 'brad.other@gmail.com', accounts: JSON.parse(JSON.stringify(ACC)) });
          let st = await linkViaDifferentEmail(page, h, 'WrongPass999!');
          let M = await page.evaluate(() => ({ links: window.__gm.links.slice(), linkedTo: window.__gm.linkedTo }));
          a.ok(!st.loggedIn && !st.mainShown, 'wrong password: not signed in');
          a.equal(M.links.length, 0, 'wrong password: nothing linked');
          a.equal(M.linkedTo, null, 'wrong password: Google is not attached to any account');
          a.ok(!/Welcome back|linked/i.test(st.toast), 'wrong password: no success toast (got ' + st.toast + ')');
          await page.fill('#login-password', 'TestPass123!');
          await page.click('#btn-auth-submit');
          await tick(page, 600);
          st = await loginState(page);
          M = await page.evaluate(() => ({ links: window.__gm.links.slice() }));
          a.ok(st.loggedIn, 'right password signs in');
          a.equal(JSON.stringify(M.links), JSON.stringify(['uid-reg-personal']), 'and then links Google');
        } finally {
          await restoreAuthModel(page);
        }
      }
    },
    {
      name: 'Google link: canceled popup leaves nothing pending, deletes nothing, signs in nobody',
      accounts: ['signed-out'],
      covers: ['handler:handleGoogleSignIn'],
      async run({ page, h, a }) {
        try {
          await installAuthModel(page, { googleEmail: 'brad.other@gmail.com', accounts: JSON.parse(JSON.stringify(ACC)), popupError: 'auth/popup-closed-by-user' });
          await h.openLoginForm(page);
          await clearToast(page);
          await page.click('#btn-login-google');
          await tick(page, 300);
          const st = await loginState(page);
          const M = await page.evaluate(() => ({ deleted: window.__gm.deleted.length, links: window.__gm.links.length, link: !!window._pixlyPendingGoogleLink, signup: !!window._pixlyGoogleSignup }));
          a.ok(!st.loggedIn && !st.mainShown, 'not signed in');
          a.ok(/canceled/i.test(st.toast), 'canceled toast (got ' + st.toast + ')');
          a.equal(M.deleted + M.links, 0, 'nothing deleted or linked');
          a.ok(!M.link && !M.signup, 'nothing left pending');
          // A later password login does not link anything.
          await page.fill('#login-username', 'reg_personal');
          await page.fill('#login-password', 'TestPass123!');
          await page.click('#btn-auth-submit');
          await tick(page, 600);
          const st2 = await loginState(page);
          a.ok(st2.loggedIn, 'password login still works');
          a.equal(await page.evaluate(() => window.__gm.links.length), 0, 'no link after a canceled popup');
          a.ok(!/linked/i.test(st2.toast), 'no linked toast');
        } finally {
          await restoreAuthModel(page);
        }
      }
    },
    {
      name: 'Google link: a Google account already linked to another Pixlynote account is refused',
      accounts: ['signed-out'],
      covers: ['handler:handleLoginAction', 'handler:handleGoogleSignIn'],
      async run({ page, h, a }) {
        try {
          // (1) Linking is refused by Auth (identity already on another account): signed in, but honest toast.
          await installAuthModel(page, { googleEmail: 'brad.other@gmail.com', accounts: JSON.parse(JSON.stringify(ACC)) });
          await page.evaluate(() => {
            const p = window.firebase.signInWithPopup;
            window.firebase.signInWithPopup = async (...args) => { const r = await p(...args); window.__gm.linkedTo = 'uid-someone-else'; return r; };
          });
          const st = await linkViaDifferentEmail(page, h, 'TestPass123!');
          const M = await page.evaluate(() => ({ links: window.__gm.links.slice(), linkedTo: window.__gm.linkedTo }));
          a.ok(st.loggedIn, 'password login itself still works');
          a.equal(M.links.length, 0, 'not linked to this account');
          a.equal(M.linkedTo, 'uid-someone-else', 'the other account keeps its Google link');
          a.ok(/already linked to a different Pixlynote account/i.test(st.toast), 'honest refusal toast (got ' + st.toast + ')');
          a.ok(!/now linked/i.test(st.toast), 'no linked success');
        } finally {
          await restoreAuthModel(page);
        }
      }
    },
    {
      name: 'Google link: a Google identity on an account with a password but no index is refused, never deleted',
      accounts: ['signed-out'],
      covers: ['handler:handleGoogleSignIn'],
      async run({ page, h, a }) {
        try {
          await installAuthModel(page, { googleEmail: 'brad.other@gmail.com', accounts: {} });
          await page.evaluate(() => {
            window.firebase.signInWithPopup = async () => {
              const user = { uid: 'uid-orphan-acct', isAnonymous: false, email: 'brad.other@gmail.com',
                providerData: [{ providerId: 'google.com', email: 'brad.other@gmail.com' }, { providerId: 'password', email: 'brad.other@gmail.com' }] };
              window.firebase.auth.currentUser = user;
              return { user };
            };
          });
          await h.openLoginForm(page);
          await clearToast(page);
          await page.click('#btn-login-google');
          await tick(page, 300);
          const st = await loginState(page);
          const M = await page.evaluate(() => ({ deleted: window.__gm.deleted.length, cur: !!window.firebase.auth.currentUser, signup: !!window._pixlyGoogleSignup }));
          a.ok(!st.loggedIn && !st.mainShown, 'not signed in');
          a.equal(M.deleted, 0, 'the account behind that Google identity is never deleted');
          a.ok(!M.cur, 'signed out of Firebase');
          a.ok(!M.signup, 'no sign-up started');
          a.ok(/already linked to a different Pixlynote account/i.test(st.toast), 'refusal toast (got ' + st.toast + ')');
        } finally {
          await restoreAuthModel(page);
        }
      }
    },
    {
      name: 'Google link: a pending Google sign-in expires and is dropped after one try',
      accounts: ['signed-out'],
      covers: ['handler:handleGoogleSignIn'],
      async run({ page, a }) {
        try {
          await installAuthModel(page, { googleEmail: 'g@gmail.com', accounts: JSON.parse(JSON.stringify(ACC)) });
          const r = await page.evaluate(async () => {
            const real = window.__realLinkPending;
            window.firebase.auth.currentUser = window.__gm.accountUser('uid-reg-personal');
            window._pixlyPendingGoogleLink = { credential: { idToken: 't' }, email: 'g@gmail.com', username: '', anyAccount: true, createdAt: Date.now() - 11 * 60 * 1000 };
            const expired = await real('reg_personal');
            const left = !!window._pixlyPendingGoogleLink;
            window._pixlyPendingGoogleLink = { credential: { idToken: 't' }, email: 'g@gmail.com', username: 'other_user' };
            const mismatch = await real('reg_personal');
            return { expired, left, mismatch, links: window.__gm.links.length };
          });
          a.equal(r.expired.ok, false, 'expired pending is not linked');
          a.equal(r.expired.code, 'expired', 'expired code');
          a.ok(!r.left, 'expired pending is dropped');
          a.equal(r.mismatch.ok, false, 'a link meant for another account is refused');
          a.equal(r.links, 0, 'nothing linked');
        } finally {
          await restoreAuthModel(page);
        }
      }
    },
    {
      name: 'Google link: logout drops any Google sign-in waiting to link or sign up',
      accounts: ['signed-out'],
      covers: ['handler:handleGoogleSignIn'],
      async run({ page, a }) {
        const r = await page.evaluate(() => {
          window._pixlyPendingGoogleLink = { credential: {}, anyAccount: true, createdAt: Date.now() };
          window._pixlyGoogleSignup = { uid: 'x' };
          try { performLogout(); } catch (e) {}
          return { link: !!window._pixlyPendingGoogleLink, signup: !!window._pixlyGoogleSignup };
        });
        a.ok(!r.link && !r.signup, 'both cleared on logout');
      }
    },
    {
      name: 'Google link: Account Info shows "Google sign-in: Linked to" only when this account has Google linked',
      accounts: ['personal', 'business'],
      covers: ['handler:handleLoginAction'],
      async run({ page, h, a, account }) {
        const read = () => page.evaluate(() => {
          setAccountCenterView('accountInfo');
          const row = document.getElementById('ac-info-google-row');
          const cs = getComputedStyle(row);
          const card = document.getElementById('ac-info-email').closest('.rounded-2xl');
          return { shown: !row.classList.contains('hidden') && cs.display !== 'none' && row.getBoundingClientRect().height > 0,
            text: (document.getElementById('ac-info-google').textContent || '').replace(/\s+/g, ' ').trim(), sameCard: card && card.contains(row) };
        });
        try {
          await page.evaluate((u) => {
            window.__acPrevFb = window.firebase; window.__acPrevAuthU = window._pixlyAuthUsername;
            window.firebase = Object.assign({}, window.firebase || {}, { auth: { currentUser: null } });
            window._pixlyAuthUsername = String(u).toLowerCase();
            if (typeof openAccountCenterModal === 'function') openAccountCenterModal();
          }, account.username);
          // Signed in without Google linked.
          await page.evaluate(() => { window.firebase.auth.currentUser = { uid: 'uid-acct', isAnonymous: false, providerData: [{ providerId: 'password', email: 'x@users.pixlynote.test' }] }; });
          let r = await read();
          a.ok(!r.shown, 'not linked: no Google row');
          // Linked (Google address differs from the profile email).
          await page.evaluate(() => { window.firebase.auth.currentUser.providerData.push({ providerId: 'google.com', email: 'Brad.Other@gmail.com' }); });
          r = await read();
          a.ok(r.shown, 'linked: Google row shows');
          a.equal(r.text, 'Linked to brad.other@gmail.com', 'names the linked Google address');
          a.ok(r.sameCard, 'row sits in the @username / Phone / Email / Country card');
          // A session that is not this account (e.g. Privileged Access) never shows another account's Google.
          await page.evaluate(() => { window._pixlyAuthUsername = 'someone_else_entirely'; });
          r = await read();
          a.ok(!r.shown, 'other session: no Google row');
          // No Firebase session at all.
          await page.evaluate((u) => { window._pixlyAuthUsername = String(u).toLowerCase(); window.firebase.auth.currentUser = null; }, account.username);
          r = await read();
          a.ok(!r.shown, 'no session: no Google row');
        } finally {
          await page.evaluate(() => {
            if (window.__acPrevFb !== undefined) window.firebase = window.__acPrevFb;
            window._pixlyAuthUsername = window.__acPrevAuthU || '';
            delete window.__acPrevFb; delete window.__acPrevAuthU;
            try { closeAccountCenterModal(); } catch (e) {}
          }).catch(() => {});
        }
      }
    },
    {
      name: 'Google link (trusted device): after first link (password + 2FA), Google from the signed-out home signs in with no 2FA prompt (phone and laptop)',
      accounts: ['signed-out'],
      covers: ['el:#btn-splash-google', 'listener:#btn-splash-google:click', 'handler:handleGoogleSignIn'],
      async run({ page, h, a }) {
        try {
          await withGoogleLoginWorker(page, async () => {
            for (const [w, ht, label] of [[390, 844, 'phone'], [1366, 768, 'laptop']]) {
              await page.setViewportSize({ width: w, height: ht });
              await installAuthModel(page, { googleEmail: 'brad.other@gmail.com', accounts: { 'uid-reg-personal': { username: 'reg_personal', tfa: true } } });
              let st = await linkViaDifferentEmail(page, h, 'TestPass123!');
              a.ok(st.loggedIn, label + ': first login + 2FA + link works');
              const tokenBefore = await page.evaluate(() => localStorage.getItem('pixly_google_device_uid-reg-personal'));
              a.ok(tokenBefore, label + ': first-link 2FA stored a device token');
              await page.evaluate(() => { performLogout(); });
              const tokenAfter = await page.evaluate(() => localStorage.getItem('pixly_google_device_uid-reg-personal'));
              a.equal(tokenAfter, tokenBefore, label + ': logout does not wipe the trusted-device token');
              await tick(page, 300);
              if (!(await vis(page, '#btn-splash-google'))) await page.evaluate(() => setAuthMode('splash'));
              await tick(page, 150);
              a.ok(await vis(page, '#btn-splash-google'), label + ': signed-out home is showing');
              await clearToast(page);
              await page.click('#btn-splash-google');
              await tick(page, 600);
              st = await loginState(page);
              const modal = await vis(page, '#login-2fa-modal');
              a.ok(!modal, label + ': trusted device: no 2FA prompt after a linked Google sign-in');
              a.ok(st.loggedIn && st.username.toLowerCase() === 'reg_personal', label + ': signed in directly (got ' + JSON.stringify(st) + ')');
              a.ok(st.mainShown, label + ': main view opens');
              a.equal(await page.evaluate(() => window.__gm.tempSeq), 1, label + ': no new temporary Google user');
              a.ok(!(await page.evaluate(() => !!window._pixlyGoogleBusy)), label + ': not stuck busy');
              await restoreAuthModel(page);
              await page.evaluate(() => { try { performLogout(); } catch (e) {} });
            }
          });
        } finally {
          await restoreAuthModel(page);
          await page.setViewportSize({ width: 390, height: 844 });
        }
      }
    },
    {
      name: 'Google link (t1435u): if the Google verified-session exchange fails, sign-in fails with an honest error, never silence',
      accounts: ['signed-out'],
      covers: ['el:#btn-splash-google', 'handler:handleGoogleSignIn'],
      async run({ page, h, a }) {
        try {
          await withGoogleLoginWorker(page, async (w) => {
            w.fail({ status: 503, body: { ok: false, error: 'unavailable' } });
            await installAuthModel(page, { googleEmail: 'g@gmail.com', linkedTo: 'uid-reg-personal', accounts: { 'uid-reg-personal': { username: 'reg_personal', tfa: true } } });
            await page.evaluate(() => setAuthMode('splash'));
            await clearToast(page);
            await page.click('#btn-splash-google');
            await tick(page, 800);
            const st = await loginState(page);
            a.ok(!st.loggedIn, 'not signed in');
            a.ok(st.toast.length > 0 && !/Welcome back/i.test(st.toast), 'an honest error toast is shown (got ' + st.toast + ')');
            a.ok(!(await vis(page, '#login-2fa-modal')), 'no hidden 2FA prompt');
            const btn = await page.evaluate(() => ({ disabled: document.getElementById('btn-splash-google').disabled, busy: !!window._pixlyGoogleBusy }));
            a.ok(!btn.disabled && !btn.busy, 'the Google button is usable again');
          });
        } finally {
          await restoreAuthModel(page);
        }
      }
    },
    {
      name: 'Google link (trusted device): 6 logout + Google sign-in cycles in a row, no 2FA prompt, on phone and laptop, including tapping right after logout',
      accounts: ['signed-out'],
      covers: ['el:#btn-splash-google', 'el:#btn-login-google', 'handler:handleGoogleSignIn'],
      async run({ page, h, a }) {
        try {
          await withGoogleLoginWorker(page, async () => {
            for (const [w, ht, label] of [[390, 844, 'phone'], [1366, 768, 'laptop']]) {
              await page.setViewportSize({ width: w, height: ht });
              await installAuthModel(page, { googleEmail: 'brad.other@gmail.com', linkedTo: 'uid-reg-personal', accounts: { 'uid-reg-personal': { username: 'reg_personal', tfa: true } } });
              await trustThisDevice(page, 'uid-reg-personal');
              await page.evaluate(() => {
                window.firebase.signOut = () => new Promise((res) => setTimeout(() => { window.firebase.auth.currentUser = null; res(); }, 150));
              });
              await page.evaluate(() => setAuthMode('splash'));
              for (let i = 1; i <= 6; i++) {
                const fromHome = i % 2 === 1;
                const quick = i >= 5;
                if (!fromHome) await h.openLoginForm(page);
                else await page.evaluate(() => setAuthMode('splash'));
                const btn = fromHome ? '#btn-splash-google' : '#btn-login-google';
                if (!quick) await tick(page, 200);
                await clearToast(page);
                await page.click(btn);
                await page.waitForFunction(() => !!(window.state && state.isLoggedIn), null, { timeout: 4000 }).catch(() => {});
                const st = await loginState(page);
                const modal = await vis(page, '#login-2fa-modal');
                a.ok(!modal, label + ' cycle ' + i + ': no 2FA prompt');
                a.ok(st.loggedIn && st.username.toLowerCase() === 'reg_personal', label + ' cycle ' + i + ' (' + (fromHome ? 'home' : 'login') + (quick ? ', right after logout' : '') + '): signed in');
                a.ok(!(await page.evaluate(() => !!window._pixlyGoogleBusy)), label + ' cycle ' + i + ': not stuck busy');
                await page.evaluate(() => { performLogout(); });
                if (!quick) await tick(page, 300);
                a.ok(!(await loginState(page)).loggedIn, label + ' cycle ' + i + ': logged out');
              }
              const M = await page.evaluate(() => ({ temp: window.__gm.tempSeq, links: window.__gm.links.length }));
              a.equal(M.temp, 0, label + ': no temporary Google users in any cycle');
              a.equal(M.links, 0, label + ': no re-linking in any cycle');
              await page.evaluate(() => setAuthMode('splash'));
              await tick(page, 200);
              await page.evaluate(() => { const b = document.getElementById('btn-splash-google'); b.click(); b.click(); });
              await page.waitForFunction(() => !!(window.state && state.isLoggedIn), null, { timeout: 4000 }).catch(() => {});
              a.ok((await loginState(page)).loggedIn, label + ': double tap signs in once');
              a.ok(!(await vis(page, '#login-2fa-modal')), label + ': double tap: no 2FA prompt');
              await restoreAuthModel(page);
              await page.evaluate(() => { try { performLogout(); } catch (e) {} });
            }
          });
        } finally {
          await restoreAuthModel(page);
          await page.setViewportSize({ width: 390, height: 844 });
        }
      }
    },
    {
      name: 'Google link (trusted device): a new or cleared device asks for 2FA once from the signed-out home, then is trusted (phone and laptop)',
      accounts: ['signed-out'],
      covers: ['el:#btn-splash-google', 'handler:handleGoogleSignIn'],
      async run({ page, h, a }) {
        try {
          await withGoogleLoginWorker(page, async () => {
            for (const [w, ht, label] of [[390, 844, 'phone'], [1366, 768, 'laptop']]) {
              await page.setViewportSize({ width: w, height: ht });
              await installAuthModel(page, { googleEmail: 'g@gmail.com', linkedTo: 'uid-reg-personal', accounts: { 'uid-reg-personal': { username: 'reg_personal', tfa: true } } });
              await page.evaluate(() => setAuthMode('splash'));
              await tick(page, 150);
              a.ok(await vis(page, '#btn-splash-google'), label + ': signed-out home is showing');
              a.ok(!(await page.evaluate(() => localStorage.getItem('pixly_google_device_uid-reg-personal'))), label + ': no stored device token yet');
              await clearToast(page);
              await page.click('#btn-splash-google');
              await tick(page, 500);
              a.ok(await vis(page, '#login-2fa-modal'), label + ': new device: 2FA prompt is visible from the signed-out home');
              a.ok(!(await loginState(page)).loggedIn, label + ': not signed in until the code is entered');
              await enterLogin2FA(page, '123456');
              let st = await loginState(page);
              a.ok(st.loggedIn && st.username.toLowerCase() === 'reg_personal', label + ': correct code signs in (got ' + JSON.stringify(st) + ')');
              a.ok(!(await vis(page, '#login-2fa-modal')), label + ': prompt closed after a correct code');
              a.ok(await page.evaluate(() => localStorage.getItem('pixly_google_device_uid-reg-personal')), label + ': device token stored after a correct code');
              a.ok(!(await page.evaluate(() => !!window._pixlyGoogleBusy)), label + ': not stuck busy');

              await page.evaluate(() => { performLogout(); });
              await tick(page, 300);
              if (!(await vis(page, '#btn-splash-google'))) await page.evaluate(() => setAuthMode('splash'));
              await clearToast(page);
              await page.click('#btn-splash-google');
              await tick(page, 600);
              st = await loginState(page);
              a.ok(!(await vis(page, '#login-2fa-modal')), label + ': trusted: later Google sign-in has no 2FA prompt');
              a.ok(st.loggedIn, label + ': trusted: signed in directly');

              await page.evaluate(() => { performLogout(); localStorage.removeItem('pixly_google_device_uid-reg-personal'); });
              await tick(page, 300);
              if (!(await vis(page, '#btn-splash-google'))) await page.evaluate(() => setAuthMode('splash'));
              await page.click('#btn-splash-google');
              await tick(page, 500);
              a.ok(await vis(page, '#login-2fa-modal'), label + ': cleared device: 2FA prompt is shown again');
              a.ok(!(await loginState(page)).loggedIn, label + ': cleared device: not signed in yet');
              await page.click('#btn-login-2fa-cancel');
              await tick(page, 200);
              await restoreAuthModel(page);
              await page.evaluate(() => { try { performLogout(); } catch (e) {} });
            }
          });
        } finally {
          await restoreAuthModel(page);
          await page.setViewportSize({ width: 390, height: 844 });
        }
      }
    },
    {
      name: 'Google link (trusted device): a wrong 2FA code is never trusted; another uid on the same device is not trusted; 2FA off has no prompt',
      accounts: ['signed-out'],
      covers: ['el:#btn-splash-google', 'handler:handleGoogleSignIn'],
      async run({ page, h, a }) {
        try {
          await withGoogleLoginWorker(page, async () => {
            await installAuthModel(page, { googleEmail: 'g@gmail.com', linkedTo: 'uid-reg-personal', accounts: { 'uid-reg-personal': { username: 'reg_personal', tfa: true }, 'uid-other': { username: 'other_user', tfa: true } } });
            await page.evaluate(() => setAuthMode('splash'));
            await tick(page, 150);
            await page.click('#btn-splash-google');
            await tick(page, 500);
            a.ok(await vis(page, '#login-2fa-modal'), 'new device: 2FA prompt is visible');
            await enterLogin2FA(page, '000000');
            a.ok(await vis(page, '#login-2fa-modal'), 'wrong code: prompt stays open');
            a.ok(!(await loginState(page)).loggedIn, 'wrong code: not signed in');
            a.ok(!(await page.evaluate(() => localStorage.getItem('pixly_google_device_uid-reg-personal'))), 'wrong code: no device token stored');
            a.ok(!(await page.evaluate(() => !!(window.__googleTrust && window.__googleTrust['uid-reg-personal'] && window.__googleTrust['uid-reg-personal'].length))), 'wrong code: server mock stored no trust');
            const msg = await page.evaluate(() => (document.getElementById('login-2fa-msg') || {}).textContent || '');
            a.ok(/didn't work/i.test(msg), 'wrong code: honest error (got ' + msg + ')');
            await page.click('#btn-login-2fa-cancel');
            await tick(page, 200);
            a.ok(!(await loginState(page)).loggedIn, 'cancel: still signed out');

            await page.evaluate(() => setAuthMode('splash'));
            await page.click('#btn-splash-google');
            await tick(page, 500);
            a.ok(await vis(page, '#login-2fa-modal'), 'after a wrong code, Google still asks for 2FA');
            await page.click('#btn-login-2fa-cancel');
            await tick(page, 200);

            await trustThisDevice(page, 'uid-other');
            const otherTok = await page.evaluate(() => localStorage.getItem('pixly_google_device_uid-other'));
            a.ok(otherTok, 'the other account has a token on this device');
            await page.evaluate(() => setAuthMode('splash'));
            await page.click('#btn-splash-google');
            await tick(page, 500);
            a.ok(await vis(page, '#login-2fa-modal'), 'another uid trusted on this device does not trust this account');
            a.equal(await page.evaluate(() => localStorage.getItem('pixly_google_device_uid-other')), otherTok, 'the other account\'s token is left in place');
            await page.click('#btn-login-2fa-cancel');
            await tick(page, 200);

            await page.evaluate(() => { window.__gm.accounts['uid-reg-personal'].tfa = false; });
            await page.evaluate(() => setAuthMode('splash'));
            await clearToast(page);
            await page.click('#btn-splash-google');
            await tick(page, 600);
            const st = await loginState(page);
            a.ok(!(await vis(page, '#login-2fa-modal')), '2FA off: no prompt');
            a.ok(st.loggedIn && st.username.toLowerCase() === 'reg_personal', '2FA off: signed in directly');
          });
        } finally {
          await restoreAuthModel(page);
        }
      }
    },
    {
      name: 'Google link: signed-out home Google button lines up with Sign up and the Sign in line (laptop and phone)',
      accounts: ['signed-out'],
      covers: ['el:#btn-splash-google'],
      async run({ page, a }) {
        for (const [w, ht, label] of [[1366, 768, 'laptop'], [1024, 768, 'small laptop'], [390, 844, 'phone'], [360, 740, 'small phone']]) {
          await page.setViewportSize({ width: w, height: ht });
          await page.evaluate(() => { if (typeof setAuthMode === 'function') setAuthMode('splash'); });
          await tick(page, 150);
          const m = await page.evaluate(() => ['btn-splash-get-started', 'btn-splash-google', 'btn-splash-login'].map((id) => {
            const el = document.getElementById(id); const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
            return { l: r.left, w: r.width, h: r.height, top: r.top, bottom: r.bottom, font: cs.fontSize, radius: cs.borderRadius, border: cs.borderTopWidth };
          }));
          const [up, g, si] = m;
          a.ok(Math.abs(g.l - up.l) < 1 && Math.abs(g.w - up.w) < 1, label + ': Google matches Sign up width and left edge (' + g.w + ' vs ' + up.w + ')');
          a.ok(Math.abs(si.l - up.l) < 1 && Math.abs(si.w - up.w) < 1, label + ': Sign in line spans the same column');
          a.ok(Math.abs(g.h - up.h) < 1, label + ': same height (' + g.h + ' vs ' + up.h + ')');
          a.equal(g.font, up.font, label + ': same font size');
          a.equal(g.radius, up.radius, label + ': same corner radius');
          a.equal(g.border, '1px', label + ': Google is an outlined button');
          a.ok(Math.abs((g.top - up.bottom) - (si.top - g.bottom)) < 2, label + ': even spacing above and below Google');
        }
        await page.setViewportSize({ width: 390, height: 844 });
      }
    }
  ]
};
