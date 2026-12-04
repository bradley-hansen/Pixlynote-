'use strict';

/**
 * Required 13+ confirmation checkbox on sign-up (preview, COS-92).
 * No birthday is collected. Existing users are not prompted.
 * Confirmation is saved privately at users/{u}/private/ageConfirmation when rules allow.
 * Mock Firestore only; never production.
 */

const { VERIFY_CODE } = require('../helpers/harness');
const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const COVERS = [
  'el:#signup-age-checkbox',
  'el:#signup-age-block',
  'el:#signup-age-terms-link',
  'listener:#signup-age-terms-link:click',
  'listener:#signup-age-terms-link:mousedown'
];

const TEXT = (page, sel) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '';
}, sel);

const toastText = (page) => TEXT(page, '#toast-text');
const mockDoc = (page, p) => page.evaluate((p) => JSON.parse(JSON.stringify((window.__pfs && window.__pfs.docs[p]) || null)), p);

async function fillSignup(page, h, uname) {
  await h.openSignupForm(page);
  const name = uname || ('age_new_' + String(Date.now()).slice(-8));
  await page.fill('#login-fullname', 'Age New User');
  await page.fill('#signup-username', name);
  await page.fill('#signup-password', 'TestPass123!');
  await page.fill('#login-email', name + '@example.test');
  await page.evaluate(() => {
    document.getElementById('login-email')?.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('signup-username')?.dispatchEvent(new Event('input', { bubbles: true }));
    if (typeof syncSignupVerifyUi === 'function') syncSignupVerifyUi();
    if (typeof updateSignUpValidationState === 'function') updateSignUpValidationState();
  });
  await page.waitForTimeout(100);
  await page.click('#btn-signup-send-email-code');
  await page.waitForTimeout(250);
  await page.fill('#signup-email-code', VERIFY_CODE);
  await page.click('#btn-signup-verify-email-code');
  await page.waitForFunction(() => !!(window.state && state.signupVerify && state.signupVerify.emailVerified), null, { timeout: 5000 });
  await page.evaluate(() => { if (typeof updateSignUpValidationState === 'function') updateSignUpValidationState(); });
  await page.waitForTimeout(80);
  return name;
}

async function acceptTosOnly(page) {
  await page.evaluate(() => {
    const p = document.getElementById('signup-tos-panel');
    if (p) { p.scrollTop = p.scrollHeight; p.dispatchEvent(new Event('scroll')); }
  });
  await page.waitForTimeout(60);
  const cb = await page.$('#signup-tos-checkbox');
  if (cb && !(await cb.isDisabled())) await cb.check({ force: true });
  await page.evaluate(() => {
    const age = document.getElementById('signup-age-checkbox');
    if (age) age.checked = false;
  });
}

async function installGoogleNewUserMocks(page) {
  return page.evaluate(() => {
    const uid = 'google-uid-age';
    const email = 'brand.new.age@gmail.com';
    const googleUser = {
      uid,
      email,
      displayName: 'Brand New Age',
      photoURL: '',
      isAnonymous: false,
      providerData: [{ email, providerId: 'google.com' }],
      delete: async () => { window.__googleDeleted = (window.__googleDeleted || 0) + 1; }
    };
    const credential = { idToken: 'google-id-token', providerId: 'google.com' };
    function GoogleAuthProvider() {
      this.addScope = function () {};
      this.setCustomParameters = function () {};
    }
    GoogleAuthProvider.credentialFromResult = function () { return credential; };
    const prev = window.firebase || {};
    window.__agePrevFirebase = {
      firebase: prev,
      ready: window.firebaseReady,
      setDoc: prev.setDoc,
      doc: prev.doc,
      db: prev.db,
      updatePassword: prev.updatePassword
    };
    window.firebase = Object.assign({}, prev, {
      auth: { currentUser: null },
      GoogleAuthProvider,
      signInWithPopup: async () => {
        window.firebase.auth.currentUser = googleUser;
        return { user: googleUser, credential };
      },
      signOut: async () => { window.firebase.auth.currentUser = null; },
      deleteUser: async (user) => {
        if (window.firebase.auth && window.firebase.auth.currentUser === user) window.firebase.auth.currentUser = null;
      },
      updatePassword: async () => {}
    });
    const origGetDoc = window.firebase.getDoc;
    window.firebase.getDoc = async (r) => {
      const path = String((r && r.path) || '');
      if (/^uidIndex\//.test(path)) {
        return { exists: () => false, data: () => ({}), id: path.split('/').pop(), ref: r, metadata: { hasPendingWrites: false } };
      }
      if (typeof origGetDoc === 'function') return origGetDoc(r);
      return { exists: () => false, data: () => ({}), ref: r, metadata: {} };
    };
    window.firebaseReady = true;
    if (window.pixlyGuard && window.pixlyGuard._contactOwners) {
      window.pixlyGuard._contactOwners['email:' + email] = [];
    }
    window.__googleDeleted = 0;
  });
}

async function restoreGoogleMocks(page) {
  await page.evaluate(() => {
    const prev = window.__agePrevFirebase;
    if (!prev) return;
    window.firebase = prev.firebase;
    window.firebaseReady = prev.ready;
    window.__agePrevFirebase = null;
    window._pixlyGoogleSignup = null;
    try { if (window.pixlyGuard && typeof window.pixlyGuard.pendingGoogleSignup === 'function') window.pixlyGuard.pendingGoogleSignup(null); } catch (e) {}
  });
}

module.exports = {
  name: 'Sign-up 13+ confirmation',
  tests: [
    {
      name: 'Sign-up shows a required 13+ checkbox; unchecked blocks account creation even after Terms are agreed',
      accounts: ['signed-out'],
      covers: COVERS,
      async run({ page, h, a }) {
        const uname = await fillSignup(page, h);
        const ui = await page.evaluate(() => {
          const cb = document.getElementById('signup-age-checkbox');
          const label = (document.getElementById('signup-age-block') || {}).textContent || '';
          const link = document.getElementById('signup-age-terms-link');
          return {
            exists: !!cb,
            checked: !!(cb && cb.checked),
            disabled: !!(cb && cb.disabled),
            label: String(label).replace(/\s+/g, ' ').trim(),
            link: link ? String(link.textContent || '').trim() : ''
          };
        });
        a.ok(ui.exists, 'The 13+ checkbox is on the sign-up form');
        a.ok(!ui.disabled, 'The 13+ checkbox is enabled without scrolling');
        a.ok(!ui.checked, 'It starts unchecked');
        a.ok(/I confirm I'm 13 or older and agree to the Terms/.test(ui.label), 'Label text is present: ' + ui.label);
        a.equal(ui.link, 'Terms', 'Terms is a link');

        await acceptTosOnly(page);
        a.ok(await page.evaluate(() => window.pixlySignupTos && window.pixlySignupTos.isAccepted()), 'Terms are agreed');
        a.ok(!(await page.evaluate(() => window.pixlySignupAge && window.pixlySignupAge.isAccepted())), 'Age is not confirmed');

        await page.click('#btn-signup-to-step2');
        await page.waitForTimeout(200);
        a.ok(!(await h.isVisible(page, '#signup-step-2')), 'Step 2 does not open without the 13+ confirmation');
        a.ok(/13 or older/i.test(await toastText(page)), 'A clear toast asks for the 13+ confirmation: ' + (await toastText(page)));

        await page.click('#btn-signup-direct-submit');
        await page.waitForTimeout(300);
        a.ok(!(await page.evaluate(() => !!(window.state && state.isLoggedIn))), 'Quick sign up does not sign in without the 13+ confirmation');
        a.ok(!(await page.evaluate((u) => !!localStorage.getItem('pixly_account_' + u), uname)), 'No account record was saved');

        await page.evaluate(() => {
          const s2 = document.getElementById('signup-step-2');
          s2.classList.remove('hidden'); s2.style.display = 'block';
          document.getElementById('btn-signup-complete').click();
        });
        await page.waitForTimeout(300);
        a.ok(!(await page.evaluate(() => !!(window.state && state.isLoggedIn))), 'Complete Sign Up also refuses without the 13+ confirmation');
        a.ok(/13 or older/i.test(await toastText(page)), 'The same message is shown from Complete Sign Up');
      }
    },
    {
      name: 'Checking the 13+ box lets sign-up succeed and saves a private 13+ confirmation; a failed private write does not undo the account',
      accounts: ['signed-out'],
      covers: ['el:#btn-signup-direct-submit', 'el:#signup-age-checkbox'],
      async run({ page, h, a }) {
        await page.evaluate(installPixlyMockFirestore, {});
        try {
          const uname = await fillSignup(page, h);
          const before = Date.now();
          await h.acceptSignupTos(page);
          a.ok(await page.evaluate(() => window.pixlySignupAge && window.pixlySignupAge.isAccepted()), 'The 13+ box is checked');
          await page.click('#btn-signup-direct-submit');
          await page.waitForFunction((u) => !!(window.state && state.isLoggedIn && state.currentUser && String(state.currentUser.username).toLowerCase() === u), uname, { timeout: 8000 });
          await page.waitForTimeout(400);
          const pub = await mockDoc(page, 'users/' + uname);
          a.ok(pub && pub.tosAcceptedAt, 'The public account doc was created');
          a.ok(!pub.ageConfirmedAt && !pub.kind, 'The 13+ confirmation is not on the public user doc');
          const priv = await mockDoc(page, 'users/' + uname + '/private/ageConfirmation');
          a.ok(priv, 'A private ageConfirmation doc was written');
          a.ok(typeof priv.confirmedAt === 'number' && priv.confirmedAt >= before - 5000, 'confirmedAt is a timestamp: ' + JSON.stringify(priv));
          a.equal(priv.kind, '13+', 'kind records that it was a 13+ confirmation');
          a.ok(!(await page.evaluate(() => window.pixlySignupAge && window.pixlySignupAge.isAccepted())), 'The 13+ box is reset for the next person');

          // Existing signed-in user: login / the app does not show the sign-up 13+ checkbox.
          a.ok(!(await h.isVisible(page, '#signup-age-checkbox')), 'The 13+ checkbox is not shown after sign-in');
        } finally {
          await page.evaluate(uninstallPixlyMockFirestore);
        }

        // Failed private write: account still created.
        await page.evaluate(() => { try { if (typeof performLogout === 'function') performLogout(); } catch (e) {} });
        await page.waitForTimeout(200);
        await page.evaluate(installPixlyMockFirestore, {});
        try {
          await page.evaluate(() => {
            const fb = window.firebase;
            const orig = fb.setDoc;
            fb.setDoc = function (r) {
              if (r && /\/private\/ageConfirmation$/.test(String(r.path || ''))) {
                const e = new Error('Missing or insufficient permissions.');
                e.code = 'permission-denied';
                return Promise.reject(e);
              }
              return orig.apply(this, arguments);
            };
          });
          const uname = await fillSignup(page, h);
          await h.acceptSignupTos(page);
          await page.click('#btn-signup-direct-submit');
          await page.waitForFunction((u) => !!(window.state && state.isLoggedIn && state.currentUser && String(state.currentUser.username).toLowerCase() === u), uname, { timeout: 8000 });
          const pub = await mockDoc(page, 'users/' + uname);
          const priv = await mockDoc(page, 'users/' + uname + '/private/ageConfirmation');
          a.ok(pub && pub.username, 'A refused private write does not undo the new account');
          a.ok(!priv, 'The private confirmation was not stored when the write was refused');
        } finally {
          await page.evaluate(uninstallPixlyMockFirestore);
        }
      }
    },
    {
      name: 'Google first sign-in opens sign-up with the 13+ checkbox; a new account cannot be used until it is checked',
      accounts: ['signed-out'],
      covers: ['el:#btn-splash-google', 'handler:handleGoogleSignIn', 'el:#signup-age-checkbox'],
      async run({ page, h, a }) {
        await page.evaluate(installPixlyMockFirestore, {});
        try {
          await page.evaluate(() => { try { if (typeof setAuthMode === 'function') setAuthMode('splash'); } catch (e) {} });
          await installGoogleNewUserMocks(page);
          await page.click('#btn-splash-google');
          await page.waitForTimeout(400);
          const opened = await page.evaluate(() => {
            const signup = document.getElementById('auth-signup-container');
            const cs = signup ? getComputedStyle(signup) : null;
            const shown = !!(signup && !signup.classList.contains('hidden') && cs && cs.display !== 'none');
            return {
              shown,
              loggedIn: !!(window.state && state.isLoggedIn),
              pending: !!(window._pixlyGoogleSignup && window._pixlyGoogleSignup.uid === 'google-uid-age'),
              hasAge: !!document.getElementById('signup-age-checkbox'),
              toast: (document.getElementById('toast-text') || {}).textContent || ''
            };
          });
          a.ok(opened.shown, 'Sign-up opens after a new Google sign-in');
          a.ok(!opened.loggedIn, 'The new Google user is not signed in yet');
          a.ok(opened.pending, 'Pending Google signup is kept');
          a.ok(opened.hasAge, 'The 13+ checkbox is on that sign-up form');

          // Finish the form (email is prefilled and verified) but leave the age box unchecked.
          const uname = 'age_g_' + String(Date.now()).slice(-8);
          await page.fill('#signup-username', uname);
          await page.fill('#signup-password', 'TestPass123!');
          if (!(await page.evaluate(() => ((document.getElementById('login-fullname') || {}).value || '').trim()))) {
            await page.fill('#login-fullname', 'Brand New Age');
          }
          await page.evaluate(() => {
            document.getElementById('signup-username')?.dispatchEvent(new Event('input', { bubbles: true }));
            if (typeof updateSignUpValidationState === 'function') updateSignUpValidationState();
          });
          await acceptTosOnly(page);
          await page.click('#btn-signup-direct-submit');
          await page.waitForTimeout(400);
          const blocked = await page.evaluate((u) => ({
            loggedIn: !!(window.state && state.isLoggedIn),
            pending: !!(window._pixlyGoogleSignup && window._pixlyGoogleSignup.uid === 'google-uid-age'),
            saved: !!localStorage.getItem('pixly_account_' + u),
            toast: (document.getElementById('toast-text') || {}).textContent || ''
          }), uname);
          a.ok(!blocked.loggedIn && !blocked.saved, 'Unchecked 13+ confirmation blocks the Google sign-up path too');
          a.ok(blocked.pending, 'Pending Google signup is still held (the account is not usable)');
          a.ok(/13 or older/i.test(blocked.toast), 'The same 13+ message is shown: ' + blocked.toast);

          await page.check('#signup-age-checkbox');
          await page.click('#btn-signup-direct-submit');
          await page.waitForFunction((u) => !!(window.state && state.isLoggedIn && state.currentUser && String(state.currentUser.username).toLowerCase() === u), uname, { timeout: 8000 });
          const priv = await mockDoc(page, 'users/' + uname + '/private/ageConfirmation');
          a.ok(priv && priv.kind === '13+' && typeof priv.confirmedAt === 'number', 'Private 13+ confirmation is saved on the Google path: ' + JSON.stringify(priv));
        } finally {
          await restoreGoogleMocks(page);
          await page.evaluate(uninstallPixlyMockFirestore);
        }
      }
    },
    {
      name: 'The Terms link on the 13+ checkbox opens the Terms of Service; existing users signing in are not asked',
      accounts: ['signed-out'],
      covers: ['el:#signup-age-terms-link', 'listener:#signup-age-terms-link:click'],
      async run({ page, h, a }) {
        await h.openSignupForm(page);
        const ageCheckedBefore = await page.evaluate(() => !!(document.getElementById('signup-age-checkbox') && document.getElementById('signup-age-checkbox').checked));
        await page.click('#signup-age-terms-link');
        await page.waitForTimeout(300);
        const after = await page.evaluate(() => {
          const modal = document.getElementById('modal-terms-policies');
          const cs = modal ? getComputedStyle(modal) : null;
          const open = !!(modal && !modal.classList.contains('hidden') && cs && cs.display !== 'none');
          const tos = document.getElementById('policy-section-tos');
          const tosShown = !!(tos && !tos.classList.contains('hidden'));
          const checked = !!(document.getElementById('signup-age-checkbox') && document.getElementById('signup-age-checkbox').checked);
          return { open, tosShown, checked };
        });
        a.ok(after.open, 'The Terms & Policies modal opens from the Terms link');
        a.ok(after.tosShown, 'The Terms of Service section is shown');
        a.equal(after.checked, ageCheckedBefore, 'Clicking Terms does not tick the 13+ checkbox');

        await page.evaluate(() => { try { if (typeof closeTermsPoliciesModal === 'function') closeTermsPoliciesModal(); } catch (e) {} });
        await h.openLoginForm(page);
        a.ok(!(await h.isVisible(page, '#signup-age-checkbox')), 'The login form does not show the 13+ checkbox');
        await h.loginAs(page, h.ACCOUNTS.personal);
        await page.waitForFunction(() => !!(window.state && state.isLoggedIn), null, { timeout: 8000 });
        a.ok(await page.evaluate(() => !!(window.state && state.isLoggedIn && state.currentUser && state.currentUser.username)), 'An existing user can sign in without the 13+ checkbox');
        a.ok(!(await h.isVisible(page, '#signup-age-checkbox')), 'Existing users never see the sign-up 13+ checkbox');
      }
    }
  ]
};
