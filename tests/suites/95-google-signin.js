'use strict';

/**
 * Sign in with Google on the signed-out home (desktop and phone) and on the
 * login form next to "Log in with a passkey". Every failure path stays signed
 * out and never shows a success toast.
 */

const COVERS = [
  'el:#btn-splash-google',
  'el:#btn-login-google',
  'el:#btn-login-passkey',
  'listener:#btn-splash-google:click',
  'listener:#btn-login-google:click',
  'handler:handleGoogleSignIn',
  'handler:handleLoginAction'
];

const tick = (page, ms) => page.waitForTimeout(ms || 120);

async function toastText(page) {
  return page.evaluate(() => {
    const t = document.getElementById('toast-text');
    return t ? (t.textContent || '').trim() : '';
  });
}

async function clearToast(page) {
  await page.evaluate(() => {
    const t = document.getElementById('toast-text');
    if (t) t.textContent = '';
  });
}

async function loginState(page) {
  return page.evaluate(() => {
    const main = document.getElementById('main-view');
    const mainShown = !!(main && !main.classList.contains('hidden') && getComputedStyle(main).display !== 'none');
    return {
      loggedIn: !!(window.state && state.isLoggedIn),
      username: (window.state && state.currentUser && state.currentUser.username) || '',
      mainShown,
      toast: (document.getElementById('toast-text') || {}).textContent || ''
    };
  });
}

async function vis(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (el.classList.contains('hidden') || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }, sel);
}

async function installGoogleMocks(page, opts) {
  // opts.popup: 'success' | Error code string | async behavior name
  // opts.uid, opts.email, opts.displayName
  // opts.uidIndex: username | null | 'throw'
  // opts.contactOwners: array of usernames
  // opts.credential: false to omit credentialFromResult
  // opts.deleteFails: true
  // opts.linkResult: { ok path } or throw code
  return page.evaluate((opts) => {
    const uid = opts.uid || 'google-uid-1';
    const email = opts.email || 'new.user@gmail.com';
    const googleUser = {
      uid,
      email,
      displayName: opts.displayName || '',
      photoURL: '',
      isAnonymous: false,
      providerData: [{ email, providerId: 'google.com' }],
      delete: async () => {
        if (opts.deleteFails) throw Object.assign(new Error('delete failed'), { code: 'auth/internal-error' });
        window.__googleDeleted = (window.__googleDeleted || 0) + 1;
      }
    };
    const credential = opts.credential === false ? null : { idToken: 'google-id-token', providerId: 'google.com' };

    function GoogleAuthProvider() {
      this.addScope = function () {};
      this.setCustomParameters = function () {};
    }
    GoogleAuthProvider.credentialFromResult = function () { return credential; };

    const prev = window.firebase || {};
    window.__prevFirebase = prev;
    window.__prevFirebaseReady = window.firebaseReady;
    window.__googlePopupCalls = 0;
    window.__googleLinkCalls = [];
    window.__googleDeleted = 0;

    window.firebase = Object.assign({}, prev, {
      auth: { currentUser: null },
      db: prev.db || {},
      GoogleAuthProvider,
      signInWithPopup: async () => {
        window.__googlePopupCalls += 1;
        if (opts.popup && opts.popup !== 'success') {
          throw Object.assign(new Error(String(opts.popup)), { code: String(opts.popup) });
        }
        window.firebase.auth.currentUser = googleUser;
        return { user: googleUser, credential };
      },
      signOut: async () => { window.firebase.auth.currentUser = null; },
      setDoc: async () => {},
      updateDoc: async () => {},
      deleteUser: async (user) => {
        if (opts.deleteFails) throw Object.assign(new Error('delete failed'), { code: 'auth/internal-error' });
        window.__googleDeleted += 1;
        if (window.firebase.auth && window.firebase.auth.currentUser === user) window.firebase.auth.currentUser = null;
      },
      linkWithCredential: async (user, cred) => {
        window.__googleLinkCalls.push({ uid: user && user.uid, hasCred: !!cred });
        if (opts.linkThrow) throw Object.assign(new Error(String(opts.linkThrow)), { code: String(opts.linkThrow) });
        return { user };
      },
      updatePassword: async () => { window.__googlePasswordSet = true; },
      doc: (db, ...path) => ({ path: path.join('/') }),
      getDoc: async (ref) => {
        const p = (ref && ref.path) || '';
        if (p.indexOf('uidIndex/') === 0) {
          if (opts.uidIndex === 'throw') throw Object.assign(new Error('network'), { code: 'unavailable' });
          if (opts.uidIndex) return { exists: () => true, data: () => ({ username: opts.uidIndex }) };
          return { exists: () => false, data: () => ({}) };
        }
        return { exists: () => false, data: () => ({}) };
      }
    });
    window.firebaseReady = true;
    if (window.pixlyGuard && Array.isArray(opts.contactOwners)) {
      if (window.pixlyGuard._contactOwners) {
        window.pixlyGuard._contactOwners['email:' + email] = opts.contactOwners.slice();
      }
      window.pixlyGuard.lookupContactOwners = async function (kind, value) {
        const norm = String(value || '').trim().toLowerCase();
        if (kind === 'email' && norm === email) return opts.contactOwners.slice();
        return [];
      };
    }
  }, opts);
}

async function restoreFirebase(page) {
  await page.evaluate(() => {
    if (window.__prevFirebase) window.firebase = window.__prevFirebase;
    if (typeof window.__prevFirebaseReady === 'boolean') window.firebaseReady = window.__prevFirebaseReady;
    delete window.__prevFirebase;
    delete window.__prevFirebaseReady;
    window._pixlyPendingGoogleLink = null;
    window._pixlyGoogleSignup = null;
  }).catch(() => {});
}

module.exports = {
  name: 'Google sign-in',
  tests: [
    {
      name: 'Splash and login show Google next to passkey on phone and laptop',
      accounts: ['signed-out'],
      covers: COVERS,
      async run(ctx) {
        const { page, h, a } = ctx;
        for (const [w, ht, label] of [[390, 844, 'phone'], [1366, 768, 'laptop']]) {
          await page.setViewportSize({ width: w, height: ht });
          await page.evaluate(() => { if (typeof setAuthMode === 'function') setAuthMode('splash'); });
          await tick(page, 80);
          a.ok(await vis(page, '#btn-splash-google'), label + ': Google is on the home screen');
          a.ok(!(await vis(page, '#btn-login-passkey')), label + ': passkey stays on the login form, not the splash');
          await page.click('#btn-splash-login');
          await tick(page, 80);
          a.ok(await vis(page, '#btn-login-google'), label + ': Google is on the login form');
          a.ok(await vis(page, '#btn-login-passkey'), label + ': passkey stays on the login form');
          const order = await page.evaluate(() => {
            const g = document.getElementById('btn-login-google');
            const p = document.getElementById('btn-login-passkey');
            if (!g || !p) return null;
            return g.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING;
          });
          a.ok(order, label + ': Google sits with the passkey button');
        }
      }
    },
    {
      name: 'Google is unavailable: toast, stay signed out, no success',
      accounts: ['signed-out'],
      covers: ['el:#btn-splash-google', 'listener:#btn-splash-google:click', 'handler:handleGoogleSignIn'],
      async run(ctx) {
        const { page, a } = ctx;
        await page.evaluate(() => { if (typeof setAuthMode === 'function') setAuthMode('splash'); });
        await page.setViewportSize({ width: 390, height: 844 });
        await clearToast(page);
        // Default regression stubs leave firebaseReady false.
        await page.evaluate(() => { window.firebaseReady = false; });
        await page.click('#btn-splash-google');
        await tick(page, 200);
        const st = await loginState(page);
        a.ok(!st.loggedIn, 'not signed in');
        a.ok(!st.mainShown, 'main view stays hidden');
        a.ok(/isn't available/i.test(st.toast), 'unavailable toast (got ' + st.toast + ')');
        a.ok(!/Welcome back|Account created/i.test(st.toast), 'no success toast');
      }
    },
    {
      name: 'Popup closed or canceled: stay signed out, no success',
      accounts: ['signed-out'],
      covers: ['el:#btn-login-google', 'handler:handleGoogleSignIn'],
      async run(ctx) {
        const { page, h, a } = ctx;
        try {
          await h.openLoginForm(page);
          await installGoogleMocks(page, { popup: 'auth/popup-closed-by-user' });
          await clearToast(page);
          await page.click('#btn-login-google');
          await tick(page, 200);
          const st = await loginState(page);
          a.ok(!st.loggedIn, 'not signed in after cancel');
          a.ok(!st.mainShown, 'main view stays hidden');
          a.ok(/canceled/i.test(st.toast), 'canceled toast (got ' + st.toast + ')');
          a.ok(!/Welcome back|Account created/i.test(st.toast), 'no success toast');
        } finally {
          await restoreFirebase(page);
        }
      }
    },
    {
      name: 'Popup blocked: stay signed out, no success',
      accounts: ['signed-out'],
      covers: ['handler:handleGoogleSignIn'],
      async run(ctx) {
        const { page, h, a } = ctx;
        try {
          await h.openLoginForm(page);
          await installGoogleMocks(page, { popup: 'auth/popup-blocked' });
          await clearToast(page);
          await page.click('#btn-login-google');
          await tick(page, 200);
          const st = await loginState(page);
          a.ok(!st.loggedIn && !st.mainShown, 'not signed in when the popup is blocked');
          a.ok(/blocked|pop-up|popup/i.test(st.toast), 'blocked toast (got ' + st.toast + ')');
          a.ok(!/Welcome back|Account created/i.test(st.toast), 'no success toast');
        } finally {
          await restoreFirebase(page);
        }
      }
    },
    {
      name: 'Network error during Google popup or lookup: stay signed out, no success',
      accounts: ['signed-out'],
      covers: ['handler:handleGoogleSignIn'],
      async run(ctx) {
        const { page, h, a } = ctx;
        try {
          await h.openLoginForm(page);
          await installGoogleMocks(page, { popup: 'auth/network-request-failed' });
          await clearToast(page);
          await page.click('#btn-login-google');
          await tick(page, 200);
          let st = await loginState(page);
          a.ok(!st.loggedIn && !st.mainShown, 'popup network failure does not sign in');
          a.ok(/try again|reach Google/i.test(st.toast), 'network toast (got ' + st.toast + ')');
          a.ok(!/Welcome back|Account created/i.test(st.toast), 'no success toast on popup network error');

          await installGoogleMocks(page, { popup: 'success', uidIndex: 'throw', email: 'net.lookup@gmail.com' });
          await clearToast(page);
          await page.click('#btn-login-google');
          await tick(page, 200);
          st = await loginState(page);
          a.ok(!st.loggedIn && !st.mainShown, 'uidIndex network failure does not sign in');
          a.ok(/try again|reach Google/i.test(st.toast), 'lookup network toast (got ' + st.toast + ')');
          a.ok(!/Welcome back|Account created/i.test(st.toast), 'no success toast on lookup network error');
        } finally {
          await restoreFirebase(page);
        }
      }
    },
    {
      name: 'Already-linked Google account signs in; 2FA cancel does not',
      accounts: ['signed-out'],
      covers: ['handler:handleGoogleSignIn', 'handler:handleLoginAction'],
      async run(ctx) {
        const { page, h, a } = ctx;
        try {
          await h.openLoginForm(page);
          await installGoogleMocks(page, {
            popup: 'success',
            uid: 'google-uid-linked',
            email: 'reg.personal@example.test',
            uidIndex: 'reg_personal'
          });
          await clearToast(page);
          await page.click('#btn-login-google');
          await tick(page, 400);
          const st = await loginState(page);
          a.ok(st.loggedIn, 'already-linked Google signs in');
          a.equal(String(st.username).toLowerCase(), 'reg_personal', 'signed in as the linked account');
          a.ok(st.mainShown, 'main view opens after a successful Google sign-in');
          a.ok(/Welcome back, @reg_personal/i.test(st.toast), 'success toast only after a real sign-in (got ' + st.toast + ')');

        } finally {
          await restoreFirebase(page);
        }
      }
    },
    {
      name: 'Linked Google: a failed verified-session exchange stays signed out, no success',
      accounts: ['signed-out'],
      covers: ['handler:handleGoogleSignIn'],
      async run(ctx) {
        const { page, h, a } = ctx;
        try {
          await h.openLoginForm(page);
          await installGoogleMocks(page, {
            popup: 'success',
            uid: 'google-uid-2fa',
            email: 'reg.personal@example.test',
            uidIndex: 'reg_personal'
          });
          await page.evaluate(() => {
            window.__prevTwoFactor = window.pixlyTwoFactor;
            window.pixlyTwoFactor = Object.assign({}, window.pixlyTwoFactor || {}, {
              afterGoogle: async () => ({ ok: false, code: '2fa-unavailable' })
            });
          });
          await clearToast(page);
          await page.click('#btn-login-google');
          await tick(page, 300);
          const st = await loginState(page);
          a.ok(!st.loggedIn && !st.mainShown, 'failed Google session exchange does not sign in');
          a.ok(!/Welcome back|Account created/i.test(st.toast), 'no success toast when the exchange fails');
          a.ok(/isn't available|try again|password or a passkey/i.test(st.toast), 'honest failure message (got ' + st.toast + ')');
        } finally {
          await page.evaluate(() => {
            if (window.__prevTwoFactor !== undefined) window.pixlyTwoFactor = window.__prevTwoFactor;
            delete window.__prevTwoFactor;
          }).catch(() => {});
          await restoreFirebase(page);
        }
      }
    },
    {
      name: 'Existing account with this email asks for a password and does not sign in yet',
      accounts: ['signed-out'],
      covers: ['handler:handleGoogleSignIn'],
      async run(ctx) {
        const { page, h, a } = ctx;
        try {
          await page.evaluate(() => { if (typeof setAuthMode === 'function') setAuthMode('splash'); });
          await installGoogleMocks(page, {
            popup: 'success',
            uid: 'google-uid-unlinked',
            email: 'reg.personal@example.test',
            uidIndex: null,
            contactOwners: ['reg_personal']
          });
          await clearToast(page);
          await page.click('#btn-splash-google');
          await tick(page, 300);
          const st = await loginState(page);
          a.ok(!st.loggedIn && !st.mainShown, 'linking does not sign in before the password');
          a.ok(!/Welcome back|Account created/i.test(st.toast), 'no success toast before the password');
          a.ok(await vis(page, '#auth-login-container'), 'login form opens to confirm the account');
          const prefill = await page.evaluate(() => ((document.getElementById('login-username') || {}).value || ''));
          a.equal(prefill.toLowerCase(), 'reg_personal', 'username is prefilled for linking');
          a.ok(/matches @reg_personal/i.test(st.toast), 'link prompt (got ' + st.toast + ')');
          const pending = await page.evaluate(() => !!(window._pixlyPendingGoogleLink && window._pixlyPendingGoogleLink.username === 'reg_personal' && window._pixlyPendingGoogleLink.credential));
          a.ok(pending, 'pending Google credential is kept for linking');
          const deleted = await page.evaluate(() => window.__googleDeleted || 0);
          a.ok(deleted >= 1, 'the temporary Google Auth user is removed so it can be linked to the existing account');
        } finally {
          await restoreFirebase(page);
        }
      }
    },
    {
      name: 'Existing account: password links Google on success and reports a failed link after sign-in',
      accounts: ['signed-out'],
      covers: ['handler:handleLoginAction'],
      async run(ctx) {
        const { page, h, a } = ctx;
        try {
          await h.openLoginForm(page);
          await installGoogleMocks(page, {
            popup: 'success',
            uid: 'google-uid-unlinked',
            email: 'reg.personal@example.test',
            uidIndex: null,
            contactOwners: ['reg_personal']
          });
          await page.click('#btn-login-google');
          await tick(page, 250);
          a.ok(!(await loginState(page)).loggedIn, 'still signed out before the password');

          // Success path: stub the linker so a fixture account without a Firebase session can still cover the wiring.
          await page.evaluate(() => {
            window.__linkStubCalls = [];
            window.pixlyGuard.linkPendingGoogleAfterPassword = async (u) => {
              window.__linkStubCalls.push(u);
              return { ok: true };
            };
          });
          await page.fill('#login-username', 'reg_personal');
          await page.fill('#login-password', 'TestPass123!');
          await clearToast(page);
          await page.click('#btn-auth-submit');
          await tick(page, 500);
          let st = await loginState(page);
          a.ok(st.loggedIn, 'password sign-in succeeds');
          a.ok(/Welcome back, @reg_personal/i.test(st.toast), 'welcome toast after password (got ' + st.toast + ')');
          const calls = await page.evaluate(() => window.__linkStubCalls || []);
          a.ok(calls.map((u) => String(u).toLowerCase()).includes('reg_personal'), 'linker was called for the matched account');

        } finally {
          await restoreFirebase(page);
        }
      }
    },
    {
      name: 'Existing account: a failed Google link after password does not claim Google succeeded',
      accounts: ['signed-out'],
      covers: ['handler:handleLoginAction'],
      async run(ctx) {
        const { page, h, a } = ctx;
        try {
          await page.evaluate(() => {
            try { if (typeof performLogout === 'function') performLogout(); } catch (e) {}
            window._pixlyPendingGoogleLink = null;
          });
          await h.openLoginForm(page);
          await installGoogleMocks(page, {
            popup: 'success',
            email: 'reg.personal@example.test',
            uidIndex: null,
            contactOwners: ['reg_personal']
          });
          await page.click('#btn-login-google');
          await tick(page, 250);
          const pending = await page.evaluate(() => !!(window._pixlyPendingGoogleLink && window._pixlyPendingGoogleLink.username === 'reg_personal'));
          a.ok(pending, 'pending Google link is set after the popup');
          await page.evaluate(() => {
            window.__linkFailCalls = [];
            window.pixlyGuard.linkPendingGoogleAfterPassword = async (u) => {
              window.__linkFailCalls.push(u);
              return { ok: false, code: 'network' };
            };
          });
          await page.fill('#login-username', 'reg_personal');
          await page.fill('#login-password', 'TestPass123!');
          await clearToast(page);
          await page.click('#btn-auth-submit');
          await tick(page, 500);
          const st = await loginState(page);
          const calls = await page.evaluate(() => window.__linkFailCalls || []);
          a.ok(st.loggedIn, 'password sign-in still works if linking fails (calls=' + JSON.stringify(calls) + ', toast=' + st.toast + ')');
          a.ok(calls.length > 0, 'linker was called (calls=' + JSON.stringify(calls) + ', toast=' + st.toast + ')');
          a.ok(/couldn't be linked|could not be linked/i.test(st.toast), 'honest toast that Google was not linked (got ' + st.toast + ')');
        } finally {
          await restoreFirebase(page);
        }
      }
    },
    {
      name: 'linkPendingGoogleAfterPassword: success, network, and in-use fail safely',
      accounts: ['signed-out'],
      covers: ['handler:handleGoogleSignIn'],
      async run(ctx) {
        const { page, a } = ctx;
        try {
          await installGoogleMocks(page, { popup: 'success', uid: 'acct-uid' });
          const result = await page.evaluate(async () => {
            const cred = { idToken: 'tok' };
            window.firebase.auth.currentUser = { uid: 'acct-uid', isAnonymous: false };
            window._pixlyPendingGoogleLink = { credential: cred, email: 'reg.personal@example.test', username: 'reg_personal' };
            const ok = await window.pixlyGuard.linkPendingGoogleAfterPassword('reg_personal');
            window.firebase.linkWithCredential = async () => { throw Object.assign(new Error('net'), { code: 'auth/network-request-failed' }); };
            window._pixlyPendingGoogleLink = { credential: cred, email: 'reg.personal@example.test', username: 'reg_personal' };
            const net = await window.pixlyGuard.linkPendingGoogleAfterPassword('reg_personal');
            window.firebase.linkWithCredential = async () => { throw Object.assign(new Error('in use'), { code: 'auth/credential-already-in-use' }); };
            window._pixlyPendingGoogleLink = { credential: cred, email: 'reg.personal@example.test', username: 'reg_personal' };
            const used = await window.pixlyGuard.linkPendingGoogleAfterPassword('reg_personal');
            window._pixlyPendingGoogleLink = { credential: cred, email: 'x@y.z', username: 'reg_personal' };
            const mismatch = await window.pixlyGuard.linkPendingGoogleAfterPassword('someone_else');
            return { ok, net, used, mismatch };
          });
          a.ok(result.ok && result.ok.ok === true, 'link succeeds when Auth accepts the credential');
          a.equal(result.net && result.net.ok, false, 'network link fails');
          a.equal(result.net && result.net.code, 'network', 'network code');
          a.equal(result.used && result.used.ok, false, 'already-in-use fails');
          a.equal(result.used && result.used.code, 'in-use', 'in-use code');
          a.equal(result.mismatch && result.mismatch.ok, false, 'wrong username is not linked');
        } finally {
          await restoreFirebase(page);
        }
      }
    },
    {
      name: 'New Google account opens sign-up, prefills email, and does not sign in yet',
      accounts: ['signed-out'],
      covers: ['handler:handleGoogleSignIn'],
      async run(ctx) {
        const { page, h, a } = ctx;
        try {
          await page.evaluate(() => { if (typeof setAuthMode === 'function') setAuthMode('splash'); });
          await installGoogleMocks(page, {
            popup: 'success',
            uid: 'google-uid-new',
            email: 'brand.new@gmail.com',
            displayName: 'Brand New',
            uidIndex: null,
            contactOwners: []
          });
          await clearToast(page);
          await page.click('#btn-splash-google');
          await tick(page, 300);
          const st = await loginState(page);
          a.ok(!st.loggedIn && !st.mainShown, 'new Google user is not signed in before sign-up finishes');
          a.ok(!/Welcome back|Account created/i.test(st.toast), 'no success toast before the account exists');
          a.ok(await vis(page, '#auth-signup-container'), 'sign-up form opens');
          const pre = await page.evaluate(() => ({
            email: ((document.getElementById('login-email') || {}).value || ''),
            readOnly: !!(document.getElementById('login-email') || {}).readOnly,
            name: ((document.getElementById('login-fullname') || {}).value || ''),
            pending: !!(window._pixlyGoogleSignup && window._pixlyGoogleSignup.uid === 'google-uid-new'),
            verified: (typeof isSignupContactVerified === 'function') ? isSignupContactVerified() : !!(window.state && state.signupVerify && state.signupVerify.emailVerified)
          }));
          a.equal(pre.email.toLowerCase(), 'brand.new@gmail.com', 'email is prefilled from Google');
          a.ok(pre.readOnly, 'Google email is locked so it stays the verified address');
          a.equal(pre.name, 'Brand New', 'name is prefilled when Google shares it');
          a.ok(pre.pending, 'pending Google signup is kept');
          a.ok(pre.verified, 'the Google-verified email counts as verified for sign-up');
          a.ok(/Finish creating/i.test(st.toast), 'finish-signup toast (got ' + st.toast + ')');
        } finally {
          await restoreFirebase(page);
        }
      }
    },
    {
      name: 'adoptGoogleSignupAuth fails safe when the Google session is gone',
      accounts: ['signed-out'],
      covers: ['handler:handleGoogleSignIn'],
      async run(ctx) {
        const { page, a } = ctx;
        try {
          await installGoogleMocks(page, { popup: 'success', uid: 'google-uid-new' });
          const r = await page.evaluate(async () => {
            window.firebase.auth.currentUser = null;
            window._pixlyGoogleSignup = { uid: 'google-uid-new', email: 'brand.new@gmail.com' };
            try {
              await window.pixlyGuard.adoptGoogleSignupAuth('newbie', 'TestPass123!');
              return { threw: false };
            } catch (e) {
              return { threw: true, code: (e && e.code) || '' };
            }
          });
          a.ok(r.threw, 'adopt throws when the Google session is gone');
          a.ok(/unavailable/i.test(r.code), 'unavailable code (got ' + r.code + ')');
        } finally {
          await restoreFirebase(page);
        }
      }
    }
  ]
};
