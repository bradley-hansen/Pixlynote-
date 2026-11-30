'use strict';

/**
 * To-do #16: a hyphen (-) is allowed in usernames at sign-up.
 *  - Same treatment as periods: no leading, trailing or double hyphen. Length, taken, built-in names and every other
 *    rule are unchanged. A hyphen cannot make a look-alike of a built-in account (bradley-hansen, pixly-note, ...).
 *  - The account keeps the hyphen (lowercased) and works: login, profile, lookup, Account Center, @mentions.
 *  - Cloud sign-up waits for the users doc write. If it fails or times out: no success, nothing kept, not signed in.
 * Firestore/Auth are the in-page mock only, installed inside try/finally.
 */

const { VERIFY_CODE } = require('../helpers/harness');
const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

async function checkUsername(page, h, value) {
  await h.openSignupForm(page);
  await page.fill('#signup-username', value);
  await page.evaluate(() => document.getElementById('signup-username').dispatchEvent(new Event('input', { bubbles: true })));
  return page.evaluate(() => {
    const v = updateSignUpValidationState();
    const ind = document.getElementById('signup-username-indicator');
    const err = document.getElementById('signup-username-error');
    return { status: v.unRes.status, msg: v.unRes.message || '', badge: ind ? ind.textContent : '', err: err && !err.classList.contains('hidden') ? err.textContent : '' };
  });
}

// Fill the real sign-up form, verify the email with the test code, accept the ToS and tap Create.
async function signUp(page, h, uname, opts) {
  opts = opts || {};
  await h.openSignupForm(page);
  const email = (opts.email || (uname.replace(/[^a-z0-9]/gi, '') + '@example.test')).toLowerCase();
  await page.fill('#login-fullname', 'Hyphen Person');
  await page.fill('#signup-username', uname);
  await page.fill('#signup-password', 'TestPass123!');
  await page.fill('#login-email', email);
  await page.evaluate(() => {
    document.getElementById('login-email').dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('signup-username').dispatchEvent(new Event('input', { bubbles: true }));
    if (typeof syncSignupVerifyUi === 'function') syncSignupVerifyUi();
    updateSignUpValidationState();
  });
  await page.waitForTimeout(80);
  await page.click('#btn-signup-send-email-code');
  await page.waitForTimeout(250);
  await page.fill('#signup-email-code', VERIFY_CODE);
  await page.click('#btn-signup-verify-email-code');
  await page.waitForFunction(() => !!(state.signupVerify && state.signupVerify.emailVerified), null, { timeout: 5000 });
  await page.evaluate(() => updateSignUpValidationState());
  await h.acceptSignupTos(page);
  await page.evaluate(() => { const b = document.getElementById('btn-signup-direct-submit'); if (b && !b.disabled) b.click(); else handleCompleteSignUp(true); });
  await page.waitForTimeout(opts.wait || 600);
}

function signedInInfo(page) {
  return page.evaluate(() => {
    const main = document.getElementById('main-view');
    return {
      loggedIn: !!state.isLoggedIn,
      user: state.currentUser && state.currentUser.username,
      main: !!(main && !main.classList.contains('hidden') && getComputedStyle(main).display !== 'none')
    };
  });
}

function captureToasts(page) {
  return page.evaluate(() => {
    window.__t85 = [];
    window.__t85orig = window.__t85orig || window.showToast;
    const orig = window.__t85orig;
    window.showToast = function (m) { window.__t85.push(String(m || '')); try { return orig.apply(this, arguments); } catch (e) {} };
  });
}
function restoreToasts(page) {
  return page.evaluate(() => { if (window.__t85orig) { window.showToast = window.__t85orig; window.__t85orig = null; } });
}

// Mock Firebase Auth on top of the mock Firestore so the real lockdown sign-up path (createAuthAccount) runs.
function installMockAuth() {
  const fb = window.firebase;
  window.__auth85 = { created: [], deleted: [], signedOut: 0 };
  fb.auth = { currentUser: null };
  fb.createUserWithEmailAndPassword = async (auth, email) => {
    const uid = 'uid85_' + window.__auth85.created.length;
    const user = { uid, email, delete: async () => { window.__auth85.deleted.push(uid); if (fb.auth.currentUser === user) fb.auth.currentUser = null; } };
    window.__auth85.created.push({ uid, email });
    fb.auth.currentUser = user;
    return { user };
  };
  fb.signInWithEmailAndPassword = async () => { throw Object.assign(new Error('x'), { code: 'auth/wrong-password' }); };
  fb.signOut = async () => { window.__auth85.signedOut++; fb.auth.currentUser = null; };
  return true;
}

async function resetSignedOut(page) {
  await page.evaluate(() => {
    try { if (state.isLoggedIn && typeof performLogout === 'function') performLogout(); } catch (e) {}
    window.__signupSaveTimeoutMs = 0;
    window._signupBusy = false;
  });
  await page.waitForTimeout(150);
}

module.exports = {
  name: 'Username hyphen',
  tests: [
    {
      name: 'Sign-up username rule: hyphens allowed like periods (no leading, trailing or double); every other rule unchanged',
      accounts: ['signed-out'],
      covers: ['el:#signup-username', 'el:#signup-username-indicator', 'el:#signup-username-error'],
      async run({ page, h, a }) {
        for (const ok of ['jane-doe', 'Jane-Doe', 'a-b', 'a-b-c-d', 'jane.doe-x', 'j_d-1', 'jane_doe', 'jane.doe', 'x'.repeat(28) + '-y']) {
          const r = await checkUsername(page, h, ok);
          a.equal(r.status, 'valid', ok + ' is accepted (' + r.msg + ')');
        }
        const bad = [
          ['', 'empty'], ['ab', 'least 3'], ['a-', 'least 3'], ['x'.repeat(31), '30 characters'], ['abc-' + 'x'.repeat(27), '30 characters'],
          ['jane doe', 'letters'], ['jane!doe', 'letters'], ['jane@doe', 'letters'], ['jane+doe', 'letters'], ['jane/doe', 'letters'],
          ['jane–doe', 'letters'], ['jane,doe', 'letters'], ['jane#doe', 'letters'],
          ['-jane', 'hyphen'], ['jane-', 'hyphen'], ['jane--doe', 'hyphen'], ['---', 'hyphen'],
          ['.jane', 'period'], ['jane.', 'period'], ['jane..doe', 'period'],
          ['bradley_hansen', 'taken'], ['pixlynote', 'taken'], ['digital_asset_pro', 'taken'], ['reg_personal', 'taken'],
          ['bradley-hansen', 'taken'], ['Bradley-Hansen', 'taken'], ['pixly-note', 'taken'], ['pixly-', 'hyphen'], ['digital-asset-pro', 'taken'], ['digital-assetpro', 'taken']
        ];
        for (const [v, why] of bad) {
          const r = await checkUsername(page, h, v);
          if (why === 'empty') { a.equal(r.status, 'empty', 'empty is not valid'); continue; }
          a.equal(r.status, 'invalid', JSON.stringify(v) + ' is rejected (' + why + ')');
          a.ok(new RegExp(why, 'i').test(r.msg), JSON.stringify(v) + ' message mentions ' + why + ': ' + r.msg);
          a.ok(r.err === r.msg && /✕/.test(r.badge), JSON.stringify(v) + ' shows the error and badge under the field');
        }
        const msg = (await checkUsername(page, h, 'bad name')).msg;
        a.ok(/hyphens \(-\)/.test(msg), 'Message lists hyphens as allowed: ' + msg);
      }
    },
    {
      name: 'Sign-up with jane-doe keeps the hyphen; the account logs in, has its profile, lookup, Account Center, and can be mentioned',
      accounts: ['signed-out'],
      covers: ['el:#signup-username', 'el:#btn-signup-direct-submit', 'el:#login-username', 'el:#btn-auth-submit'],
      async run({ page, h, a }) {
        const uname = 'jane-doe-' + String(Date.now()).slice(-6);
        try {
          await signUp(page, h, 'Jane-Doe-' + uname.slice(9));
          await page.waitForFunction((u) => state.isLoggedIn && String(state.currentUser.username).toLowerCase() === u, uname, { timeout: 8000 }).catch(() => {});
          let info = await signedInInfo(page);
          a.ok(info.loggedIn && info.main, 'Signed in after sign-up: ' + JSON.stringify(info));
          a.equal(String(info.user).toLowerCase(), uname, 'Username keeps the hyphen (lowercased)');
          const stored = await page.evaluate((u) => {
            const s = JSON.parse(localStorage.getItem('pixly_account_' + u) || 'null');
            return { stored: s && String(s.username).toLowerCase(), owner: (findUsernameOwner(u) || {}).username };
          }, uname);
          a.equal(stored.stored, uname, 'Saved account record keeps the hyphen');
          a.equal(String(stored.owner).toLowerCase(), uname, 'Lookup finds the hyphenated account');
          // Profile and Account Center show it
          const ui = await page.evaluate(() => {
            if (typeof switchMainTab === 'function') switchMainTab('profile');
            if (typeof renderProfile === 'function') renderProfile();
            const prof = (document.getElementById('profile-username-display') || document.getElementById('profile-username') || {}).textContent || document.getElementById('tab-profile').innerText;
            openAccountCenterModal();
            const ac = document.getElementById('modal-account-center') ? document.getElementById('modal-account-center').innerText : '';
            closeAccountCenterModal();
            return { prof, ac };
          });
          a.ok(ui.prof.toLowerCase().includes(uname), 'Profile shows @' + uname);
          a.ok(ui.ac.toLowerCase().includes(uname), 'Account Center shows @' + uname);
          // Same name again is taken
          await resetSignedOut(page);
          const again = await checkUsername(page, h, uname);
          a.equal(again.status, 'invalid', 'The new hyphenated name is now taken');
          a.ok(/taken/i.test(again.msg), 'Says taken: ' + again.msg);
          // Login with the hyphenated username
          await page.evaluate(() => { if (typeof setAuthMode === 'function') setAuthMode('login'); const l = document.getElementById('auth-login-container'); if (l) { l.classList.remove('hidden'); l.style.display = ''; } });
          await page.fill('#login-username', uname);
          await page.fill('#login-password', 'TestPass123!');
          await page.click('#btn-auth-submit');
          await page.waitForFunction((u) => state.isLoggedIn && String(state.currentUser.username).toLowerCase() === u, uname, { timeout: 8000 }).catch(() => {});
          info = await signedInInfo(page);
          a.ok(info.loggedIn && String(info.user).toLowerCase() === uname, 'Logs back in with ' + uname + ': ' + JSON.stringify(info));
          // Wrong password still fails
          await resetSignedOut(page);
          await page.evaluate(() => { if (typeof setAuthMode === 'function') setAuthMode('login'); });
          await page.fill('#login-username', uname);
          await page.fill('#login-password', 'WrongPass000!');
          await page.click('#btn-auth-submit');
          await page.waitForTimeout(500);
          info = await signedInInfo(page);
          a.ok(!info.loggedIn, 'A wrong password does not sign in');
          // @mention of the hyphenated name reaches that account, not the "jane" prefix
          const m = await page.evaluate((u) => {
            const got = [];
            const orig = window.addNotificationForUser;
            const prevUser = state.currentUser;
            window.addNotificationForUser = function (t) { got.push(t); };
            state.currentUser = Object.assign({}, prevUser || {}, { username: 'someone_else_85' });
            try {
              notifyMentionsInText('hi @' + u + ' and @jane_doe, also @Bob-Smith. and @x--y and @tail- end');
            } finally { window.addNotificationForUser = orig; state.currentUser = prevUser; }
            return got;
          }, uname);
          a.ok(m.includes(uname), '@' + uname + ' notifies that account: ' + JSON.stringify(m));
          a.ok(!m.includes('jane'), 'The prefix "jane" is not notified');
          a.ok(m.includes('jane_doe') && m.includes('bob-smith') && m.includes('x') && m.includes('tail'), 'Other mentions unchanged; a trailing or double hyphen is not part of the name: ' + JSON.stringify(m));
          // Explore safe-user and delegate chip keep the hyphen
          const keep = await page.evaluate((u) => ({ ex: exploreSafeUser('@' + u), chip: privilegedDelegateBadgeHtml(u), bill: normalizeBillingRecord('b1', { delegatedBy: u }).delegatedBy }), uname);
          a.equal(keep.ex, uname, 'Explore keeps the hyphen');
          a.ok(keep.chip.includes('@' + uname), 'Delegate chip keeps the hyphen');
          a.equal(keep.bill, uname, 'Billing record delegate keeps the hyphen');
        } finally {
          await resetSignedOut(page);
        }
      }
    },
    {
      name: 'Usernames without a hyphen are unchanged',
      accounts: ['personal'],
      covers: ['handler:handleCompleteSignUp'],
      async run({ page, a }) {
        const r = await page.evaluate(() => ({
          me: state.currentUser.username,
          ex: ['reg_personal', 'jane.doe', 'Bradley_Hansen'].map((u) => exploreSafeUser(u)),
          owner: (findUsernameOwner('reg_personal') || {}).username,
          lookalike: ['reg_personal', 'bradley_hansen', 'bradley.hansen', 'pixlynote'].map((u) => isProtectedHyphenLookalike(u))
        }));
        a.equal(r.me, 'reg_personal', 'Existing account still reg_personal');
        a.equal(JSON.stringify(r.ex), JSON.stringify(['reg_personal', 'jane.doe', 'bradley_hansen']), 'Existing names pass through untouched');
        a.equal(r.owner, 'reg_personal', 'Lookup unchanged');
        a.ok(r.lookalike.every((x) => x === false), 'The look-alike block only applies to names with a hyphen');
      }
    },
    {
      name: 'Edit Profile username change allows a hyphen the same way and still rejects invalid values',
      accounts: ['personal'],
      covers: ['el:#edit-profile-username'],
      async run({ page, h, a }) {
        try {
          await page.evaluate(() => openEditProfileModal());
          await page.waitForTimeout(150);
          const check = async (v) => page.evaluate((v) => {
            const el = document.getElementById('edit-profile-username');
            el.value = v;
            const r = validateEditProfileForm();
            const e = r.errors.find((x) => x.field === 'username');
            return e ? e.message : '';
          }, v);
          for (const ok of ['reg-personal-new', 'reg.personal-x', 'r-p']) a.equal(await check(ok), '', ok + ' is allowed');
          for (const [bad, why] of [['-regp', 'hyphens'], ['regp-', 'hyphens'], ['reg--p', 'hyphens'], ['reg!p', '3–30'], ['ab', '3–30'], ['x'.repeat(31), '3–30'], ['.regp', 'periods'], ['bradley-hansen', 'taken'], ['pixly-note', 'taken'], ['reg_business', 'taken']]) {
            const m = await check(bad);
            a.ok(m && new RegExp(why).test(m), bad + ' is rejected: ' + m);
          }
          a.equal(await check('reg_personal'), '', 'Keeping the current username is fine');
        } finally {
          await page.evaluate(() => { const el = document.getElementById('edit-profile-username'); if (el) el.value = state.currentUser.username; try { closeEditProfileModal(); } catch (e) {} });
          await h.closeOverlays(page);
        }
      }
    },
    {
      name: 'Cloud sign-up: jane-doe is written as users/jane-doe with a matching sign-in email; a failed or timed-out write shows no success and leaves nobody signed in; retry works',
      accounts: ['signed-out'],
      covers: ['handler:handleCompleteSignUp', 'el:#btn-signup-direct-submit'],
      async run({ page, h, a }) {
        const base = 'cloud-jd-' + String(Date.now()).slice(-6);
        try {
          await page.evaluate(installPixlyMockFirestore, {});
          await page.evaluate(installMockAuth);
          await captureToasts(page);
          // 1) Refused write
          await page.evaluate(() => { window.__pfs.failWrites = true; });
          await signUp(page, h, base, { wait: 700 });
          let info = await signedInInfo(page);
          let st = await page.evaluate((u) => ({
            toasts: window.__t85.slice(), local: localStorage.getItem('pixly_account_' + u), doc: window.__pfs.docs['users/' + u] || null,
            auth: JSON.parse(JSON.stringify(window.__auth85)), authUser: !!window.firebase.auth.currentUser, active: localStorage.getItem('pixly_active_username')
          }), base);
          a.ok(!info.loggedIn && !info.main, 'Failed write: not signed in: ' + JSON.stringify(info));
          a.ok(!st.toasts.some((t) => /account created|welcome/i.test(t)), 'Failed write: no success toast: ' + JSON.stringify(st.toasts));
          a.ok(st.toasts.some((t) => /could not create your account/i.test(t)), 'Failed write: says it could not create the account');
          a.ok(!st.local && !st.doc, 'Failed write: nothing saved locally or in the cloud');
          a.ok(st.active !== base, 'Failed write: not the active account');
          a.ok(st.auth.created.length === 1 && st.auth.deleted.length === 1 && !st.authUser, 'Failed write: the new sign-in user is removed and signed out: ' + JSON.stringify(st.auth));
          a.ok(/^cloud-jd-\d+\.[0-9a-f]{12}@/.test(st.auth.created[0].email), 'Sign-in email keeps the hyphen: ' + st.auth.created[0].email);
          // 2) Timeout
          await page.evaluate(() => {
            window.__pfs.failWrites = false; window.__t85.length = 0; window.__signupSaveTimeoutMs = 300;
            window.__keepSetDoc = window.firebase.setDoc; window.firebase.setDoc = () => new Promise(() => {});
          });
          await signUp(page, h, base, { wait: 900 });
          info = await signedInInfo(page);
          st = await page.evaluate((u) => ({ toasts: window.__t85.slice(), local: localStorage.getItem('pixly_account_' + u), auth: JSON.parse(JSON.stringify(window.__auth85)) }), base);
          a.ok(!info.loggedIn, 'Timeout: not signed in');
          a.ok(!st.toasts.some((t) => /account created/i.test(t)) && st.toasts.some((t) => /could not confirm/i.test(t)), 'Timeout: no success, says it could not confirm: ' + JSON.stringify(st.toasts));
          a.ok(!st.local, 'Timeout: nothing kept locally');
          a.ok(st.auth.deleted.length === 1 && st.auth.signedOut >= 2, 'Timeout: signed out, sign-in user kept in case the write lands');
          // 3) Retry succeeds
          await page.evaluate(() => { window.firebase.setDoc = window.__keepSetDoc; window.__signupSaveTimeoutMs = 0; window.__t85.length = 0; });
          await signUp(page, h, base, { wait: 900 });
          await page.waitForFunction((u) => state.isLoggedIn && String(state.currentUser.username).toLowerCase() === u, base, { timeout: 8000 }).catch(() => {});
          info = await signedInInfo(page);
          st = await page.evaluate((u) => ({ toasts: window.__t85.slice(), doc: window.__pfs.docs['users/' + u] || null, idx: Object.keys(window.__pfs.docs).filter((k) => k.startsWith('uidIndex/')).map((k) => window.__pfs.docs[k].username) }), base);
          a.ok(info.loggedIn && String(info.user).toLowerCase() === base, 'Retry: signed in as ' + base);
          a.ok(st.doc && st.doc.username === base && st.doc.uid && /^cloud-jd-/.test(st.doc.authEmail), 'Retry: users/' + base + ' written with the hyphen, uid and sign-in email: ' + JSON.stringify(st.doc && { u: st.doc.username, e: st.doc.authEmail }));
          a.ok(!('passwordHash' in (st.doc || {})), 'Retry: no password hash in the cloud doc');
          a.ok(st.toasts.some((t) => t.includes('Account created') && t.includes(base)), 'Retry: success toast names @' + base);
          a.ok(st.idx.includes(base), 'Retry: uidIndex points at ' + base);
        } finally {
          await page.evaluate(() => { if (window.__keepSetDoc) window.firebase.setDoc = window.__keepSetDoc; window.__keepSetDoc = null; });
          await restoreToasts(page);
          await resetSignedOut(page);
          await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
        }
      }
    }
  ]
};
