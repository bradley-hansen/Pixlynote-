'use strict';

/**
 * Required 13+ confirmation (preview, COS-92).
 * Sign-up: required checkbox; no birthday is collected.
 * Existing accounts: in-app confirmation on next visit.
 *   - No Terms + no 13+: one screen with both boxes; both required.
 *   - Terms already agreed, 13+ not: age-only modal.
 *   - Both already done: no prompt.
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
  'listener:#signup-age-terms-link:mousedown',
  'el:#tos-consent-age-wrap',
  'el:#tos-consent-age-checkbox',
  'el:#tos-consent-age-terms-link',
  'listener:#tos-consent-age-terms-link:click',
  'listener:#tos-consent-age-terms-link:mousedown',
  'el:#age-consent-modal',
  'el:#age-consent-checkbox',
  'el:#age-consent-block',
  'el:#age-consent-terms-link',
  'el:#btn-age-consent-agree',
  'el:#btn-age-consent-logout',
  'listener:#age-consent-terms-link:click',
  'listener:#age-consent-terms-link:mousedown',
  'listener:#age-consent-checkbox:change',
  'listener:#btn-age-consent-agree:click',
  'listener:#btn-age-consent-logout:click',
  'listener:#tos-consent-age-checkbox:change'
];

const TEXT = (page, sel) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '';
}, sel);

const toastText = (page) => TEXT(page, '#toast-text');
const mockDoc = (page, p) => page.evaluate((p) => JSON.parse(JSON.stringify((window.__pfs && window.__pfs.docs[p]) || null)), p);

const FIXTURES = ['reg_personal', 'reg_business', 'reg_empty', 'pixlynote'];

function login(page, account) {
  return page.evaluate((a) => {
    performLogin(a.username, a.fullName, a.email, null, a.phone, a.accountType);
  }, account);
}
async function waitTos(page, open, ms) {
  try { await page.waitForFunction((open) => !!(window.pixlyTos && window.pixlyTos.isOpen()) === open, open, { timeout: ms || 10000 }); return true; } catch (e) { return false; }
}
async function waitAge(page, open, ms) {
  try { await page.waitForFunction((open) => !!(window.pixlyAge && window.pixlyAge.isOpen()) === open, open, { timeout: ms || 10000 }); return true; } catch (e) { return false; }
}
async function wrapVisible(page) {
  return page.evaluate(() => {
    const w = document.getElementById('tos-consent-age-wrap');
    if (!w) return false;
    const cs = getComputedStyle(w);
    return !w.classList.contains('hidden') && cs.display !== 'none';
  });
}
async function restoreFixtureProofs(page) {
  await page.evaluate((users) => {
    try { window.pixlyTos.hide(); } catch (e) {}
    try { window.pixlyAge.hide(); } catch (e) {}
    users.forEach((u) => {
      localStorage.setItem('pixly_tos_consent_' + u, JSON.stringify({ tosAcceptedAt: 1764000000000, tosVersion: '2026-11-23' }));
      localStorage.setItem('pixly_age_confirm_' + u, JSON.stringify({ confirmedAt: 1764000000000, kind: '13+', version: '13+' }));
    });
    document.querySelectorAll('[inert]').forEach((el) => el.removeAttribute('inert'));
  }, FIXTURES);
}
async function ageScenario(ctx, opts, fn) {
  const { page, account } = ctx;
  const me = account.username;
  const o = opts || {};
  const seed = {};
  if (o.doc !== null) seed['users/' + me] = Object.assign({ username: me, accountType: account.accountType }, o.doc || {});
  if (o.ageDoc) seed['users/' + me + '/private/ageConfirmation'] = o.ageDoc;
  await page.evaluate(installPixlyMockFirestore, seed);
  await page.evaluate(({ me, tosLocal, ageLocal }) => {
    if (!tosLocal) localStorage.removeItem('pixly_tos_consent_' + me);
    else localStorage.setItem('pixly_tos_consent_' + me, JSON.stringify({ tosAcceptedAt: 1764000000000, tosVersion: '2026-11-23' }));
    if (!ageLocal) localStorage.removeItem('pixly_age_confirm_' + me);
    else localStorage.setItem('pixly_age_confirm_' + me, JSON.stringify({ confirmedAt: 1764000000000, kind: '13+', version: '13+' }));
  }, { me, tosLocal: !!o.tosLocal, ageLocal: !!o.ageLocal });
  try { await fn(); } finally {
    await restoreFixtureProofs(page);
    await page.evaluate(uninstallPixlyMockFirestore);
  }
}
async function scrollTosPanel(page) {
  await page.evaluate(() => {
    const p = document.getElementById('tos-consent-panel');
    if (p) { p.scrollTop = p.scrollHeight; p.dispatchEvent(new Event('scroll')); }
  });
  await page.waitForTimeout(60);
}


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
        a.ok(!(await page.evaluate(() => !!(window.pixlyTos && pixlyTos.isOpen()) || !!(window.pixlyAge && pixlyAge.isOpen()))), 'A fixture account that already agreed to both is not prompted');
      }
    },
    {
      name: 'Existing account with no Terms and no 13+ sees one combined screen; both boxes are required; both are saved',
      accounts: ['personal'],
      covers: ['el:#tos-consent-age-wrap', 'el:#tos-consent-age-checkbox', 'el:#tos-consent-checkbox', 'el:#btn-tos-consent-agree'],
      async run(ctx) {
        const { page, a, account } = ctx;
        const me = account.username;
        await ageScenario(ctx, { doc: {}, tosLocal: false, ageLocal: false }, async () => {
          await login(page, account);
          a.ok(await waitTos(page, true), 'The Terms modal opens');
          a.ok(!(await waitAge(page, true, 500)), 'The age-only modal is not also shown (no back-to-back pop-ups)');
          a.ok(await wrapVisible(page), 'The 13+ checkbox is on the same Terms screen');
          const copy = await TEXT(page, '#tos-consent-age-wrap');
          a.ok(/I confirm I'm 13 or older/i.test(copy), 'Combined 13+ copy is present: ' + copy);

          await scrollTosPanel(page);
          await page.check('#tos-consent-checkbox');
          a.ok(await page.evaluate(() => document.getElementById('btn-tos-consent-agree').disabled), 'Agree stays disabled until the 13+ box is also checked');
          await page.check('#tos-consent-age-checkbox');
          a.ok(!(await page.evaluate(() => document.getElementById('btn-tos-consent-agree').disabled)), 'Agree turns on once both boxes are checked');

          const before = Date.now();
          await page.click('#btn-tos-consent-agree');
          a.ok(await waitTos(page, false), 'The combined modal closes after a successful save');
          a.ok(!(await page.evaluate(() => !!(window.pixlyAge && pixlyAge.isOpen()))), 'The age-only modal does not follow');

          const pub = await mockDoc(page, 'users/' + me);
          a.ok(typeof pub.tosAcceptedAt === 'number' && pub.tosAcceptedAt >= before - 2000, 'tosAcceptedAt is saved on the user doc');
          a.ok(!pub.ageConfirmedAt && !pub.kind, 'The 13+ confirmation is not on the public user doc');
          const priv = await mockDoc(page, 'users/' + me + '/private/ageConfirmation');
          a.ok(priv && priv.kind === '13+' && typeof priv.confirmedAt === 'number' && priv.confirmedAt >= before - 2000, 'Private 13+ confirmation was written: ' + JSON.stringify(priv));
          const proof = await page.evaluate((u) => ({
            tos: !!localStorage.getItem('pixly_tos_consent_' + u),
            age: !!localStorage.getItem('pixly_age_confirm_' + u)
          }), me);
          a.ok(proof.tos && proof.age, 'Local proof of both agreements is stored');
          a.ok(!(await page.evaluate(() => document.getElementById('main-view').hasAttribute('inert'))), 'The app is usable once both are saved');

          await login(page, account);
          a.ok(!(await waitTos(page, true, 700)), 'Not asked again at the next login');
          a.ok(!(await waitAge(page, true, 400)), 'The age-only modal does not appear at the next login');

          await page.evaluate((u) => {
            localStorage.removeItem('pixly_tos_consent_' + u);
            localStorage.removeItem('pixly_age_confirm_' + u);
          }, me);
          await login(page, account);
          a.ok(!(await waitTos(page, true, 700)) && !(await waitAge(page, true, 400)), 'Cloud records alone keep both prompts quiet');
        });
      }
    },
    {
      name: 'Existing account that already agreed to the Terms but not 13+ sees only the 13+ confirmation',
      accounts: ['personal'],
      covers: ['el:#age-consent-modal', 'el:#age-consent-checkbox', 'el:#btn-age-consent-agree'],
      async run(ctx) {
        const { page, a, account } = ctx;
        const me = account.username;
        const tosDoc = { tosAcceptedAt: 1764000000000, tosVersion: '2026-11-23' };
        await ageScenario(ctx, { doc: tosDoc, tosLocal: false, ageLocal: false }, async () => {
          await login(page, account);
          a.ok(await waitAge(page, true), 'The 13+ confirmation appears');
          a.ok(!(await waitTos(page, true, 500)), 'The Terms modal is not shown');
          const title = await TEXT(page, '#age-consent-title');
          a.ok(/Confirm your age/i.test(title), 'The age-only title is shown: ' + title);
          const copy = await TEXT(page, '#age-consent-block');
          a.ok(/I confirm I'm 13 or older/i.test(copy), 'Age-only copy is present: ' + copy);
          a.ok(await page.evaluate(() => document.getElementById('btn-age-consent-agree').disabled), 'Agree is disabled until the box is checked');
          a.ok(await page.evaluate(() => document.getElementById('main-view').hasAttribute('inert')), 'The app behind the 13+ confirmation is blocked');

          await page.keyboard.press('Escape');
          await page.mouse.click(2, 2);
          await page.waitForTimeout(250);
          a.ok(await page.evaluate(() => !!(window.pixlyAge && pixlyAge.isOpen())), 'Escape and an outside tap do not close it');

          await page.check('#age-consent-checkbox');
          a.ok(!(await page.evaluate(() => document.getElementById('btn-age-consent-agree').disabled)), 'Agree turns on once the box is checked');
          const before = Date.now();
          await page.click('#btn-age-consent-agree');
          a.ok(await waitAge(page, false), 'The 13+ confirmation closes after a successful save');
          const priv = await mockDoc(page, 'users/' + me + '/private/ageConfirmation');
          a.ok(priv && priv.kind === '13+' && typeof priv.confirmedAt === 'number' && priv.confirmedAt >= before - 2000, 'Private 13+ confirmation was written: ' + JSON.stringify(priv));
          const pub = await mockDoc(page, 'users/' + me);
          a.equal(pub && pub.tosAcceptedAt, 1764000000000, 'Agreeing to 13+ does not rewrite the existing Terms consent');
          a.ok(/13 or older/i.test(await toastText(page)), 'A success toast shows after the save: ' + (await toastText(page)));
          a.ok(!(await page.evaluate(() => document.getElementById('main-view').hasAttribute('inert'))), 'The app is usable again');

          await login(page, account);
          a.ok(!(await waitAge(page, true, 700)) && !(await waitTos(page, true, 400)), 'Not asked again at the next login');

          await page.evaluate((u) => localStorage.removeItem('pixly_age_confirm_' + u), me);
          await login(page, account);
          a.ok(!(await waitAge(page, true, 700)), 'The cloud 13+ record alone keeps the prompt quiet after a reload-like login');
        });
      }
    },
    {
      name: 'Existing account that already agreed to the Terms and 13+ sees nothing',
      accounts: ['personal'],
      covers: [],
      async run(ctx) {
        const { page, a, account } = ctx;
        const tosDoc = { tosAcceptedAt: 1764000000000, tosVersion: '2026-11-23' };
        const ageDoc = { confirmedAt: 1764000000000, kind: '13+', version: '13+' };
        await ageScenario(ctx, { doc: tosDoc, ageDoc: ageDoc, tosLocal: false, ageLocal: false }, async () => {
          await login(page, account);
          a.ok(!(await waitTos(page, true, 800)) && !(await waitAge(page, true, 400)), 'No prompt when both cloud records exist');
          const proof = await page.evaluate((u) => !!localStorage.getItem('pixly_age_confirm_' + u), account.username);
          a.ok(proof, 'The cloud 13+ confirmation is remembered locally');
        });
        await ageScenario(ctx, { doc: {}, tosLocal: true, ageLocal: true }, async () => {
          await login(page, account);
          a.ok(!(await waitTos(page, true, 800)) && !(await waitAge(page, true, 400)), 'No prompt when this device already holds proof of both');
        });
      }
    },
    {
      name: 'A failed 13+ save keeps the confirmation up with an honest error; retry works; reload still asks until it is saved',
      accounts: ['personal'],
      covers: ['el:#age-consent-error', 'el:#btn-age-consent-agree'],
      async run(ctx) {
        const { page, a, account } = ctx;
        const me = account.username;
        const tosDoc = { tosAcceptedAt: 1764000000000, tosVersion: '2026-11-23' };
        await ageScenario(ctx, { doc: tosDoc, tosLocal: true, ageLocal: false }, async () => {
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
            fb.__ageSetDocOrig = orig;
          });
          await login(page, account);
          a.ok(await waitAge(page, true), 'The 13+ confirmation appears');
          await page.check('#age-consent-checkbox');
          await page.click('#btn-age-consent-agree');
          await page.waitForTimeout(300);
          a.ok(await page.evaluate(() => !!(window.pixlyAge && pixlyAge.isOpen())), 'The confirmation stays up after a refused save');
          const err = await TEXT(page, '#age-consent-error');
          a.ok(/permission denied/i.test(err), 'An honest permission error is shown: ' + err);
          a.ok(!(await page.evaluate((u) => !!localStorage.getItem('pixly_age_confirm_' + u), me)), 'No local 13+ proof is stored after a failed save');
          a.ok(!(await mockDoc(page, 'users/' + me + '/private/ageConfirmation')), 'Nothing was written privately');
          a.ok(!/13 or older/i.test(await toastText(page)), 'No success toast after a failed save');

          await login(page, account);
          a.ok(await waitAge(page, true), 'A reload-like login still asks until the save succeeds');

          await page.evaluate(() => {
            if (window.firebase && window.firebase.__ageSetDocOrig) window.firebase.setDoc = window.firebase.__ageSetDocOrig;
          });
          await page.check('#age-consent-checkbox');
          await page.click('#btn-age-consent-agree');
          a.ok(await waitAge(page, false), 'Retry after the failure succeeds and closes the confirmation');
          const priv = await mockDoc(page, 'users/' + me + '/private/ageConfirmation');
          a.ok(priv && priv.kind === '13+', 'The private confirmation is saved on retry');
        });
      }
    },
    {
      name: 'A failed save on the combined Terms + 13+ screen keeps that same screen up; no age-only pop-up follows',
      accounts: ['personal'],
      covers: ['el:#tos-consent-error', 'el:#tos-consent-age-checkbox'],
      async run(ctx) {
        const { page, a, account } = ctx;
        const me = account.username;
        await ageScenario(ctx, { doc: {}, tosLocal: false, ageLocal: false }, async () => {
          await page.evaluate(() => {
            const fb = window.firebase;
            const orig = fb.setDoc;
            fb.setDoc = function (r) {
              if (r && /\/private\/ageConfirmation$/.test(String(r.path || ''))) {
                const e = new Error('Failed to fetch');
                e.code = 'unavailable';
                return Promise.reject(e);
              }
              return orig.apply(this, arguments);
            };
          });
          await login(page, account);
          a.ok(await waitTos(page, true) && await wrapVisible(page), 'The combined screen is shown');
          await scrollTosPanel(page);
          await page.check('#tos-consent-checkbox');
          await page.check('#tos-consent-age-checkbox');
          await page.click('#btn-tos-consent-agree');
          await page.waitForTimeout(300);
          a.ok(await page.evaluate(() => !!(window.pixlyTos && pixlyTos.isOpen())), 'The same combined screen stays up when the 13+ save fails');
          a.ok(!(await page.evaluate(() => !!(window.pixlyAge && pixlyAge.isOpen()))), 'The age-only modal does not replace it');
          const err = await TEXT(page, '#tos-consent-error');
          a.ok(/connection|no connection|unavailable/i.test(err), 'An honest connection error is shown: ' + err);
          a.ok(!(await page.evaluate((u) => !!localStorage.getItem('pixly_age_confirm_' + u), me)), 'No local 13+ proof after the failed save');
          a.ok(await wrapVisible(page), 'The 13+ box is still on that screen for a retry');
        });
      }
    },
    {
      name: 'The Terms link on both confirmation screens opens the Terms; Log out is the other choice on the 13+ confirmation',
      accounts: ['personal'],
      covers: ['el:#age-consent-terms-link', 'el:#tos-consent-age-terms-link', 'el:#btn-age-consent-logout'],
      async run(ctx) {
        const { page, a, account } = ctx;
        const tosDoc = { tosAcceptedAt: 1764000000000, tosVersion: '2026-11-23' };
        await ageScenario(ctx, { doc: tosDoc, tosLocal: true, ageLocal: false }, async () => {
          await login(page, account);
          a.ok(await waitAge(page, true), 'Age-only confirmation is open');
          const checkedBefore = await page.evaluate(() => !!(document.getElementById('age-consent-checkbox') && document.getElementById('age-consent-checkbox').checked));
          await page.click('#age-consent-terms-link');
          await page.waitForTimeout(300);
          const terms = await page.evaluate(() => {
            const modal = document.getElementById('modal-terms-policies');
            const cs = modal ? getComputedStyle(modal) : null;
            const open = !!(modal && !modal.classList.contains('hidden') && cs && cs.display !== 'none');
            const z = modal ? parseInt(cs.zIndex, 10) || 0 : 0;
            const tos = document.getElementById('policy-section-tos');
            return { open: open, z: z, tosShown: !!(tos && !tos.classList.contains('hidden')), checked: !!(document.getElementById('age-consent-checkbox') && document.getElementById('age-consent-checkbox').checked) };
          });
          a.ok(terms.open, 'The Terms & Policies modal opens from the age confirmation');
          a.ok(terms.tosShown, 'The Terms of Service section is shown');
          a.ok(terms.z >= 1100, 'The Terms modal sits above the confirmation (z=' + terms.z + ')');
          a.equal(terms.checked, checkedBefore, 'Clicking Terms does not tick the 13+ checkbox');
          await page.evaluate(() => { try { if (typeof closeTermsPoliciesModal === 'function') closeTermsPoliciesModal(); } catch (e) {} });
          await page.waitForTimeout(200);
          a.ok(await page.evaluate(() => !!(window.pixlyAge && pixlyAge.isOpen())), 'Closing Terms leaves the 13+ confirmation up');

          await page.click('#btn-age-consent-logout');
          await page.waitForTimeout(400);
          const after = await page.evaluate((u) => ({
            loggedIn: !!(window.state && state.isLoggedIn),
            ageOpen: !!(window.pixlyAge && pixlyAge.isOpen()),
            proof: !!localStorage.getItem('pixly_age_confirm_' + u)
          }), account.username);
          a.ok(!after.loggedIn, 'Log out from the 13+ confirmation signs the account out');
          a.ok(!after.ageOpen, 'The confirmation closes on log out');
          a.ok(!after.proof, 'Log out does not record a 13+ confirmation');
        });
        await ageScenario(ctx, { doc: {}, tosLocal: false, ageLocal: false }, async () => {
          await login(page, account);
          a.ok(await waitTos(page, true) && await wrapVisible(page), 'Combined screen is open');
          await page.click('#tos-consent-age-terms-link');
          await page.waitForTimeout(300);
          const open = await page.evaluate(() => {
            const modal = document.getElementById('modal-terms-policies');
            const cs = modal ? getComputedStyle(modal) : null;
            return !!(modal && !modal.classList.contains('hidden') && cs && cs.display !== 'none');
          });
          a.ok(open, 'The Terms link on the combined screen opens the Terms');
          await page.evaluate(() => { try { if (typeof closeTermsPoliciesModal === 'function') closeTermsPoliciesModal(); } catch (e) {} });
        });
      }
    },
    {
      name: 'A user who confirmed 13+ at sign-up is not shown the in-app confirmation after the account is created',
      accounts: ['signed-out'],
      covers: ['el:#signup-age-checkbox'],
      async run(ctx) {
        const { page, h, a } = ctx;
        await page.evaluate(installPixlyMockFirestore, {});
        try {
          const uname = await fillSignup(page, h);
          await h.acceptSignupTos(page);
          await page.click('#btn-signup-direct-submit');
          await page.waitForFunction((u) => !!(window.state && state.isLoggedIn && state.currentUser && String(state.currentUser.username).toLowerCase() === u), uname, { timeout: 8000 });
          await page.waitForTimeout(400);
          a.ok(!(await waitTos(page, true, 700)) && !(await waitAge(page, true, 400)), 'No in-app confirmation follows a sign-up that already confirmed 13+');
          const local = await page.evaluate((u) => !!localStorage.getItem('pixly_age_confirm_' + u), uname);
          a.ok(local, 'Sign-up stores local 13+ proof so the pop-up stays away');
        } finally {
          await page.evaluate(uninstallPixlyMockFirestore);
          await restoreFixtureProofs(page);
        }
      }
    }
  ]
};
