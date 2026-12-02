'use strict';

/**
 * COS-69: change or remove the Google address linked to a Pixlynote account (Account Info > Google sign-in).
 * Remove / Change need a fresh check (current password, or a two-factor code when 2FA is on) and the Worker route
 * /google/remove does the unlink. The page never says removed / linked unless the Worker or Firebase said ok.
 * Change = remove, then link the new Google account in a fresh click (one Google account links to one Pixlynote
 * account). Each link / change / remove is a Profile History entry under "Google sign-in changes" (owner only,
 * newest first, last 20). Also: an account that already has Google A and attaches Google B is refused by Firebase
 * (auth/provider-already-linked) and the login says so honestly. Firebase, Firestore and the Worker are mocked
 * in the page only and restored in finally; nothing touches production.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const COVERS = [
  'el:#ac-info-google-actions', 'el:#btn-ac-google-change', 'el:#btn-ac-google-remove',
  'listener:#btn-ac-google-change:click', 'listener:#btn-ac-google-remove:click',
  'el:#google-manage-modal', 'el:#gm-password', 'el:#gm-code', 'el:#btn-gm-cancel', 'el:#btn-gm-confirm',
  'el:#btn-gm-choose', 'el:#btn-gm-later', 'el:#btn-gm-done', 'el:#ac-history-opt-google',
  'listener:#btn-gm-cancel:click', 'listener:#btn-gm-confirm:click', 'listener:#btn-gm-choose:click',
  'listener:#btn-gm-later:click', 'listener:#btn-gm-done:click'
];

const tick = (page, ms) => page.waitForTimeout(ms || 120);
const RM = /workers\.dev\/google\/remove/;

function corsJson(status, body) {
  return { status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) };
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

// One account (reg username) signed in with its own Firebase user: password + Google (googleEmail) linked.
// tfa: the Auth token carries pxtfa. Mock Firestore holds profileHistory. Worker /google/remove is answered from `script`.
async function setup(page, account, opts) {
  opts = opts || {};
  const username = String(account.username).toLowerCase();
  await page.evaluate(installPixlyMockFirestore, opts.seed || {});
  await page.evaluate(({ username, opts }) => {
    const M = window.__gmg = {
      google: opts.googleEmail === undefined ? 'parent@gmail.com' : opts.googleEmail,
      tfa: !!opts.tfa, takenEmails: opts.takenEmails || [], nextGoogle: opts.nextGoogle || 'kid@gmail.com',
      popupError: '', reauth: [], reauthError: '', tokenForced: [], links: [], reloadFails: false, calls: 0
    };
    window.__gmgPrev = { fb: window.firebase, authUser: window._pixlyAuthUsername, ph: window._profileHistory, phLocal: localStorage.getItem('pixly_profile_history_' + username) };
    function GoogleAuthProvider() { this.addScope = function () {}; this.setCustomParameters = function () {}; }
    const user = {
      uid: 'uid-' + username, isAnonymous: false, email: username + '@users.pixlynote.test', providerData: [],
      getIdToken: async (force) => { M.tokenForced.push(!!force); return 'idt.' + username + '.' + M.tokenForced.length; },
      getIdTokenResult: async () => ({ claims: M.tfa ? { pxtfa: true, pxmfa: true } : {} }),
      reload: async () => { if (M.reloadFails) throw Object.assign(new Error('net'), { code: 'auth/network-request-failed' }); sync(); }
    };
    function sync() {
      user.providerData.length = 0;
      user.providerData.push({ providerId: 'password', email: user.email });
      if (M.google) user.providerData.push({ providerId: 'google.com', email: M.google });
    }
    M.sync = sync; sync();
    M.user = user;
    window.firebase = Object.assign({}, window.firebase, {
      auth: { currentUser: user },
      GoogleAuthProvider,
      EmailAuthProvider: { credential: (email, secret) => ({ email, secret }) },
      reauthenticateWithCredential: async (u, cred) => {
        M.reauth.push(cred);
        if (M.reauthError) throw Object.assign(new Error(M.reauthError), { code: M.reauthError });
        if (cred.secret !== 'pixlynote_v1:TestPass123!') throw Object.assign(new Error('bad'), { code: 'auth/invalid-credential' });
      },
      linkWithPopup: async (u, provider) => {
        M.links.push(M.nextGoogle);
        if (M.popupError) throw Object.assign(new Error(M.popupError), { code: M.popupError });
        // What Firebase documents: a second Google on an account that already has one is refused, even if it is a
        // different Google account; a Google account that belongs to another Pixlynote account is refused too.
        if (M.google) throw Object.assign(new Error('provider-already-linked'), { code: 'auth/provider-already-linked' });
        if (M.takenEmails.indexOf(M.nextGoogle) >= 0) throw Object.assign(new Error('in use'), { code: 'auth/credential-already-in-use' });
        M.google = M.nextGoogle; sync();
        return { user };
      }
    });
    window._pixlyAuthUsername = username;
    if (typeof state !== 'undefined' && state.currentUser) state.currentUser.username = state.currentUser.username || username;
    localStorage.setItem('pixly_google_device_uid-' + username, 'x'.repeat(43));
  }, { username, opts });
}

async function teardown(page, account) {
  const username = String(account.username).toLowerCase();
  await page.unroute(RM).catch(() => {});
  await page.evaluate((username) => {
    try { window.pixlyGoogleManage && window.pixlyGoogleManage.close(); } catch (e) {}
    try { closeAccountCenterModal(); } catch (e) {}
    const prev = window.__gmgPrev || {};
    if (prev.fb !== undefined) window.firebase = prev.fb;
    window._pixlyAuthUsername = prev.authUser || '';
    window._profileHistory = prev.ph;
    try { if (prev.phLocal == null) localStorage.removeItem('pixly_profile_history_' + username); else localStorage.setItem('pixly_profile_history_' + username, prev.phLocal); } catch (e) {}
    try { localStorage.removeItem('pixly_google_device_uid-' + username); } catch (e) {}
    delete window.__gmg; delete window.__gmgPrev;
  }, username).catch(() => {});
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
}

// Worker /google/remove: `script` is a list of answers used in order ({status, body} | 'abort'); the last repeats.
// On an ok answer the fake Worker also removes Google from the mocked Auth user (as the real one does).
async function workerRemove(page, script) {
  const seen = [];
  let i = 0;
  await page.route(RM, async (route) => {
    let body = {}; try { body = JSON.parse(route.request().postData() || '{}'); } catch (e) {}
    seen.push(body);
    const step = script[Math.min(i, script.length - 1)]; i += 1;
    if (step === 'abort') return route.abort('failed');
    if (step.status === 200 && step.body && step.body.ok && step.body.removed) {
      await page.evaluate(() => { window.__gmg.google = null; });
    }
    return route.fulfill(corsJson(step.status, step.body));
  });
  return seen;
}

async function openAccountInfo(page, username) {
  await page.evaluate(() => { if (typeof openAccountCenterModal === 'function') openAccountCenterModal(); });
  await tick(page, 100);
  await page.evaluate(() => { setAccountCenterView('accountInfo'); });
  await tick(page, 100);
}

const rowState = (page) => page.evaluate(() => {
  const row = document.getElementById('ac-info-google-row'), act = document.getElementById('ac-info-google-actions');
  const shown = (el) => !!el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0;
  return { row: shown(row), actions: shown(act), text: (document.getElementById('ac-info-google').textContent || '').replace(/\s+/g, ' ').trim() };
});
const modalState = (page) => page.evaluate(() => {
  const vis = (id) => { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none'; };
  return {
    open: vis('google-manage-modal'), pw: vis('gm-pw-wrap'), code: vis('gm-code-wrap'), verify: vis('gm-actions-verify'), link: vis('gm-actions-link'), done: vis('gm-actions-done'),
    title: (document.getElementById('gm-title').textContent || '').trim(), intro: (document.getElementById('gm-intro').textContent || '').trim(),
    msg: vis('gm-msg') ? (document.getElementById('gm-msg').textContent || '').trim() : '', toast: ((document.getElementById('toast-text') || {}).textContent || '').trim()
  };
});
const clearToast = (page) => page.evaluate(() => { const t = document.getElementById('toast-text'); if (t) t.textContent = ''; });
const gmg = (page) => page.evaluate(() => ({ google: window.__gmg.google, reauth: window.__gmg.reauth.length, tokenForced: window.__gmg.tokenForced.slice(), links: window.__gmg.links.slice() }));
const historyDoc = (page, username) => page.evaluate((u) => { const d = window.__pfs && window.__pfs.docs['profileHistory/' + u]; return d ? (d.fields || {}).google || [] : []; }, username);
async function fillPw(page, v) { await page.fill('#gm-password', v); }
async function clickConfirm(page) { await page.click('#btn-gm-confirm'); await tick(page, 350); }

module.exports = {
  name: 'Google sign-in: change / remove',
  tests: [
    {
      name: 'Google manage: Change and Remove show with the linked Google row only for this account\'s own login; nothing shows when not linked',
      accounts: ['personal'],
      covers: COVERS.slice(0, 5).concat(['el:#ac-info-google-row']),
      async run({ page, a, account }) {
        try {
          await setup(page, account);
          await openAccountInfo(page, account.username);
          let r = await rowState(page);
          a.ok(r.row && r.actions, 'linked: row and Change / Remove show');
          a.equal(r.text, 'Linked to parent@gmail.com');
          a.equal(await page.evaluate(() => document.getElementById('btn-ac-google-change').textContent.trim()), 'Change');
          a.equal(await page.evaluate(() => document.getElementById('btn-ac-google-remove').textContent.trim()), 'Remove');
          await page.evaluate(() => { window.__gmg.google = null; window.__gmg.sync(); setAccountCenterView('accountInfo'); });
          r = await rowState(page);
          a.ok(!r.row && !r.actions, 'not linked: no row, no buttons');
          await page.evaluate(() => { window.__gmg.google = 'parent@gmail.com'; window.__gmg.sync(); window._pixlyAuthUsername = 'someone_else_entirely'; setAccountCenterView('accountInfo'); });
          r = await rowState(page);
          a.ok(!r.row && !r.actions, 'another account session (Privileged Access): no Google row or buttons');
          // Opening the dialog without an own session or without Google linked does nothing and says why.
          await page.evaluate(() => { window.pixlyGoogleManage.open('remove'); });
          await tick(page, 150);
          a.ok(!(await modalState(page)).open, 'no dialog for a session that is not this account');
        } finally { await teardown(page, account); }
      }
    },
    {
      name: 'Google remove (password): needs the password, wrong password or a missing password change nothing, the right one removes Google via the Worker and logs it',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a, account }) {
        const u = account.username.toLowerCase();
        try {
          await setup(page, account);
          const seen = await workerRemove(page, [{ status: 200, body: { ok: true, removed: true, email: 'parent@gmail.com' } }]);
          await openAccountInfo(page, u);
          await page.click('#btn-ac-google-remove');
          await tick(page, 150);
          let m = await modalState(page);
          a.ok(m.open && m.verify && m.pw && !m.code && !m.link && !m.done, 'password dialog (no code field without 2FA)');
          a.equal(m.title, 'Remove Google sign-in');
          a.ok(/parent@gmail\.com/.test(m.intro) && /password/i.test(m.intro), 'names the address and asks for the password: ' + m.intro);
          // empty password
          await clickConfirm(page);
          m = await modalState(page);
          a.ok(/Enter your password/i.test(m.msg), 'empty password is refused: ' + m.msg);
          a.equal(seen.length, 0, 'no Worker call without a password'); a.equal((await gmg(page)).reauth, 0, 'no reauth without a password');
          // wrong password
          await fillPw(page, 'WrongPass999!'); await clickConfirm(page);
          m = await modalState(page);
          a.ok(/incorrect/i.test(m.msg) && /Nothing was changed/i.test(m.msg), 'wrong password: honest error: ' + m.msg);
          a.equal(seen.length, 0, 'wrong password never reaches the Worker');
          let g = await gmg(page); a.equal(g.google, 'parent@gmail.com', 'still linked');
          a.ok(!m.done, 'no success state');
          a.equal((await historyDoc(page, u)).length, 0, 'nothing logged');
          // right password
          await fillPw(page, 'TestPass123!'); await clickConfirm(page);
          m = await modalState(page);
          a.equal(seen.length, 1, 'one Worker call');
          a.ok(typeof seen[0].idToken === 'string' && seen[0].idToken.length > 5 && !('password' in seen[0]) && !('code' in seen[0]), 'sends a fresh ID token only (never the password): ' + JSON.stringify(Object.keys(seen[0])));
          g = await gmg(page);
          a.ok(g.tokenForced[g.tokenForced.length - 1] === true, 'token refreshed after the password check');
          a.ok(m.open && m.done && !m.verify, 'done state');
          a.ok(/parent@gmail\.com was removed/.test(m.msg), 'says what was removed: ' + m.msg);
          a.equal(g.google, null, 'Google gone from the Auth user');
          const r = await rowState(page); a.ok(!r.row && !r.actions, 'Account Info no longer shows Google');
          a.ok(/Google sign-in removed/i.test(m.toast), 'toast: ' + m.toast);
          a.equal(await page.evaluate((u) => localStorage.getItem('pixly_google_device_uid-' + u), u), null, 'this browser forgets its trusted-device token');
          const h = await historyDoc(page, u);
          a.equal(h.length, 1, 'one history entry'); a.equal(h[0].from, 'parent@gmail.com'); a.equal(h[0].to, ''); a.ok(Math.abs(h[0].at - Date.now()) < 60000, 'timestamp is now');
          await page.click('#btn-gm-done'); await tick(page, 100);
          a.ok(!(await modalState(page)).open, 'Done closes the dialog');
        } finally { await teardown(page, account); }
      }
    },
    {
      name: 'Google remove failures: Worker errors, network down, old Worker, rate limit and an ok without "removed" never show success and never change the row',
      accounts: ['personal'],
      covers: ['el:#btn-gm-confirm', 'el:#btn-gm-cancel', 'listener:#btn-gm-confirm:click', 'listener:#btn-gm-cancel:click'],
      async run({ page, a, account }) {
        const u = account.username.toLowerCase();
        const cases = [
          ['save_failed 502', { status: 502, body: { ok: false, error: 'save_failed' } }, /Couldn't remove Google, so nothing was changed/i],
          ['try_again 409', { status: 409, body: { ok: false, error: 'try_again' } }, /nothing was changed/i],
          ['recent_login 403', { status: 403, body: { ok: false, error: 'recent_login' } }, /enter your password again/i],
          ['rate_limited 429', { status: 429, body: { ok: false, error: 'rate_limited' } }, /Too many tries/i],
          ['unauthorized 401', { status: 401, body: { ok: false, error: 'unauthorized' } }, /log in again/i],
          ['old Worker 404', { status: 404, body: { ok: false, error: 'not_found' } }, /isn't available right now. Nothing was changed/i],
          ['unavailable 503', { status: 503, body: { ok: false, error: 'two_factor_unavailable' } }, /isn't available right now/i],
          ['network down', 'abort', /Couldn't reach Pixlynote, so nothing was changed/i],
          ['ok without removed', { status: 200, body: { ok: true } }, /isn't available right now|nothing was changed/i],
          ['garbage reply', { status: 200, body: { hello: 1 } }, /isn't available right now|nothing was changed/i]
        ];
        try {
          await setup(page, account);
          await openAccountInfo(page, u);
          for (const [label, step, re] of cases) {
            const seen = await workerRemove(page, [step]);
            await clearToast(page);
            await page.click('#btn-ac-google-remove'); await tick(page, 120);
            await fillPw(page, 'TestPass123!'); await clickConfirm(page);
            const m = await modalState(page);
            a.equal(seen.length, 1, label + ': Worker was called once');
            a.ok(re.test(m.msg), label + ': honest message (got ' + JSON.stringify(m.msg) + ')');
            a.ok(m.open && m.verify && !m.done, label + ': dialog stays on the check step');
            a.ok(!/removed|Google sign-in removed/i.test(m.toast), label + ': no success toast (' + m.toast + ')');
            a.equal((await gmg(page)).google, 'parent@gmail.com', label + ': still linked');
            const r = await rowState(page); a.ok(r.row && r.actions && /parent@gmail\.com/.test(r.text), label + ': row unchanged');
            a.equal((await historyDoc(page, u)).length, 0, label + ': nothing logged');
            await page.click('#btn-gm-cancel'); await tick(page, 80);
            a.ok(!(await modalState(page)).open, label + ': Cancel closes');
            await page.unroute(RM);
          }
          // not_linked: the row catches up with the truth
          await page.evaluate(() => { window.__gmg.google = null; });
          const seen = await workerRemove(page, [{ status: 409, body: { ok: false, error: 'not_linked' } }]);
          await page.evaluate(() => { window.__gmg.google = 'parent@gmail.com'; window.__gmg.sync(); });
          await page.click('#btn-ac-google-remove'); await tick(page, 120);
          await page.evaluate(() => { window.__gmg.google = null; });
          await fillPw(page, 'TestPass123!'); await clickConfirm(page);
          const m = await modalState(page); void seen;
          a.ok(/No Google account is linked/i.test(m.msg), 'not_linked says so: ' + m.msg);
          const r = await rowState(page); a.ok(!r.row, 'row follows the real state');
        } finally { await teardown(page, account); }
      }
    },
    {
      name: 'Google remove (2FA on): asks for a code (no password), validates its shape, sends code or backup code, wrong code and verify_first stay honest',
      accounts: ['personal'],
      covers: ['el:#gm-code', 'el:#btn-gm-confirm', 'listener:#btn-gm-confirm:click'],
      async run({ page, a, account }) {
        const u = account.username.toLowerCase();
        try {
          await setup(page, account, { tfa: true });
          await openAccountInfo(page, u);
          await page.click('#btn-ac-google-remove'); await tick(page, 150);
          let m = await modalState(page);
          a.ok(m.open && m.code && !m.pw, 'code dialog, no password field with 2FA on');
          a.ok(/authenticator/i.test(m.intro), 'intro asks for the authenticator code: ' + m.intro);
          // bad shapes never reach the Worker
          let seen = await workerRemove(page, [{ status: 400, body: { ok: false, error: 'wrong_code' } }]);
          for (const bad of ['', '12345', 'abc']) { await page.fill('#gm-code', bad); await clickConfirm(page); m = await modalState(page); a.ok(/6-digit code/i.test(m.msg), 'bad shape "' + bad + '": ' + m.msg); }
          a.equal(seen.length, 0, 'no Worker call for bad shapes');
          // wrong code from the Worker
          await page.fill('#gm-code', '000000'); await clickConfirm(page);
          m = await modalState(page);
          a.equal(seen.length, 1); a.equal(seen[0].code, '000000'); a.ok(!('backupCode' in seen[0]), 'a 6-digit code goes as code');
          a.equal((await gmg(page)).reauth, 0, 'no password reauth on a 2FA account (it would drop the verified session)');
          a.ok(/That code didn't work/i.test(m.msg) && m.verify && !m.done, 'wrong code: honest, still on the check: ' + m.msg);
          a.equal((await gmg(page)).google, 'parent@gmail.com', 'still linked');
          await page.unroute(RM);
          // session that has not passed 2FA
          seen = await workerRemove(page, [{ status: 403, body: { ok: false, error: 'verify_first' } }]);
          await page.fill('#gm-code', '123456'); await clickConfirm(page);
          m = await modalState(page);
          a.ok(/log out and log in again with your two-factor code/i.test(m.msg), 'verify_first: ' + m.msg);
          await page.unroute(RM);
          // backup code
          seen = await workerRemove(page, [{ status: 200, body: { ok: true, removed: true, email: 'parent@gmail.com' } }]);
          await page.fill('#gm-code', 'abcd-2345'); await clickConfirm(page);
          m = await modalState(page);
          a.equal(seen.length, 1); a.equal(seen[0].backupCode, 'abcd-2345'); a.ok(!('code' in seen[0]), 'a backup code goes as backupCode');
          a.ok(m.done && /was removed/.test(m.msg), 'removed with a backup code');
          a.equal((await gmg(page)).google, null);
          const h = await historyDoc(page, u); a.equal(h.length, 1);
        } finally { await teardown(page, account); }
      }
    },
    {
      name: 'Google change: remove first, then Choose Google account links the new one; one history entry old -> new; failures keep Google removed and say so',
      accounts: ['personal'],
      covers: ['el:#btn-gm-choose', 'el:#btn-gm-later', 'listener:#btn-gm-choose:click', 'listener:#btn-gm-later:click', 'el:#btn-gm-done'],
      async run({ page, a, account }) {
        const u = account.username.toLowerCase();
        try {
          await setup(page, account, { takenEmails: ['taken@gmail.com'] });
          await workerRemove(page, [{ status: 200, body: { ok: true, removed: true, email: 'parent@gmail.com' } }]);
          await openAccountInfo(page, u);
          await page.click('#btn-ac-google-change'); await tick(page, 150);
          let m = await modalState(page);
          a.equal(m.title, 'Change Google sign-in'); a.ok(/Step 1 removes parent@gmail\.com/.test(m.intro), m.intro);
          await fillPw(page, 'TestPass123!'); await clickConfirm(page);
          m = await modalState(page);
          a.ok(m.link && !m.verify && !m.done, 'now on the choose step');
          a.ok(/parent@gmail\.com was removed/.test(m.msg), m.msg);
          a.equal((await gmg(page)).google, null, 'old Google is removed before the new one is chosen');
          // popup canceled
          await page.evaluate(() => { window.__gmg.popupError = 'auth/popup-closed-by-user'; });
          await page.click('#btn-gm-choose'); await tick(page, 200);
          m = await modalState(page);
          a.ok(/Canceled/i.test(m.msg) && /still removed/i.test(m.msg) && m.link, 'canceled: honest and can retry: ' + m.msg);
          a.equal((await historyDoc(page, u)).length, 1, 'only the removal is logged so far');
          // popup blocked
          await page.evaluate(() => { window.__gmg.popupError = 'auth/popup-blocked'; });
          await page.click('#btn-gm-choose'); await tick(page, 200);
          a.ok(/blocked/i.test((await modalState(page)).msg), 'blocked says so');
          // network
          await page.evaluate(() => { window.__gmg.popupError = 'auth/network-request-failed'; });
          await page.click('#btn-gm-choose'); await tick(page, 200);
          a.ok(/Could not reach Google/i.test((await modalState(page)).msg), 'network says so');
          // unexpected
          await page.evaluate(() => { window.__gmg.popupError = 'auth/internal-weird'; window.__gmg.popupError = 'auth/something-else'; });
          await page.click('#btn-gm-choose'); await tick(page, 200);
          a.ok(/Nothing was linked/i.test((await modalState(page)).msg), 'unknown error: nothing linked');
          // a Google account that belongs to another Pixlynote account
          await page.evaluate(() => { window.__gmg.popupError = ''; window.__gmg.nextGoogle = 'taken@gmail.com'; });
          await page.click('#btn-gm-choose'); await tick(page, 200);
          m = await modalState(page);
          a.ok(/already linked to a different Pixlynote account/i.test(m.msg) && m.link, 'in use by another account: honest, can pick another: ' + m.msg);
          a.equal((await gmg(page)).google, null, 'nothing linked');
          const row = await rowState(page); a.ok(!row.row, 'row still shows no Google');
          a.ok(!/changed/i.test(m.toast), 'no success toast');
          // finally a good one
          await page.evaluate(() => { window.__gmg.nextGoogle = 'Kid@Gmail.com'; });
          await page.click('#btn-gm-choose'); await tick(page, 250);
          m = await modalState(page);
          a.ok(m.done && /changed from parent@gmail\.com to kid@gmail\.com/.test(m.msg), 'changed: ' + m.msg);
          a.ok(/Google sign-in changed/i.test(m.toast), m.toast);
          const r2 = await rowState(page); a.ok(r2.row && r2.text === 'Linked to kid@gmail.com', 'row shows the new address: ' + r2.text);
          const h = await historyDoc(page, u);
          a.equal(h.length, 1, 'ONE entry for the whole change (the removal entry is replaced)');
          a.equal(h[0].from, 'parent@gmail.com'); a.equal(h[0].to, 'kid@gmail.com');
          await page.click('#btn-gm-done'); await tick(page, 80);
          a.ok(!(await modalState(page)).open, 'Done closes');
        } finally { await teardown(page, account); }
      }
    },
    {
      name: 'Google change: Not now leaves Google removed (removal logged); too slow a link is refused; re-picking the same Google logs removed + linked; a failed history save is mentioned',
      accounts: ['personal'],
      covers: ['el:#btn-gm-later', 'listener:#btn-gm-later:click', 'el:#btn-gm-choose', 'listener:#btn-gm-choose:click'],
      async run({ page, a, account }) {
        const u = account.username.toLowerCase();
        const goChange = async () => {
          await page.click('#btn-ac-google-change'); await tick(page, 120);
          await fillPw(page, 'TestPass123!'); await clickConfirm(page);
        };
        try {
          await setup(page, account);
          await workerRemove(page, [{ status: 200, body: { ok: true, removed: true, email: 'parent@gmail.com' } }]);
          await openAccountInfo(page, u);
          // Not now
          await goChange();
          await clearToast(page);
          await page.click('#btn-gm-later'); await tick(page, 120);
          let m = await modalState(page);
          a.ok(!m.open, 'Not now closes'); a.ok(/Google was removed/i.test(m.toast), 'toast says it stays removed: ' + m.toast);
          a.equal((await gmg(page)).google, null);
          let h = await historyDoc(page, u); a.equal(h.length, 1); a.equal(h[0].to, '');
          // too slow
          await page.evaluate(() => { window.__gmg.google = 'parent@gmail.com'; window.__gmg.sync(); setAccountCenterView('accountInfo'); });
          await goChange();
          await page.evaluate(() => { window.pixlyGoogleManage.state.linkUntil = Date.now() - 1000; });
          await page.click('#btn-gm-choose'); await tick(page, 150);
          m = await modalState(page);
          a.ok(m.done && /took too long/i.test(m.msg), 'expired: ' + m.msg);
          a.equal((await gmg(page)).links.length, 0, 'no Google window opened');
          await page.click('#btn-gm-done'); await tick(page, 80);
          // same Google again: removed + linked, two honest entries
          await page.evaluate(() => { window.__gmg.google = 'parent@gmail.com'; window.__gmg.nextGoogle = 'parent@gmail.com'; window.__gmg.sync(); setAccountCenterView('accountInfo'); });
          await goChange();
          await page.click('#btn-gm-choose'); await tick(page, 250);
          h = await historyDoc(page, u);
          const last2 = h.slice().sort((x, y) => y.at - x.at).slice(0, 2);
          a.ok(last2[0].from === '' && last2[0].to === 'parent@gmail.com' && last2[1].to === '', 'same address: a removed entry and a linked entry, not a fake "change": ' + JSON.stringify(last2));
          await page.click('#btn-gm-done'); await tick(page, 80);
          // history cannot be saved: the change still happened, and the dialog says the history write failed
          await page.evaluate(() => { window.__gmg.google = 'parent@gmail.com'; window.__gmg.nextGoogle = 'kid@gmail.com'; window.__gmg.sync(); setAccountCenterView('accountInfo'); window.__pfs.failWrites = true; });
          await goChange();
          m = await modalState(page);
          a.ok(/removed/.test(m.msg) && /Profile History/.test(m.msg), 'history failure is mentioned: ' + m.msg);
          await page.click('#btn-gm-choose'); await tick(page, 250);
          m = await modalState(page);
          a.ok(/changed from parent@gmail\.com to kid@gmail\.com/.test(m.msg) && /Profile History/.test(m.msg), 'still changed, history failure mentioned: ' + m.msg);
          a.equal((await gmg(page)).google, 'kid@gmail.com');
          await page.evaluate(() => { window.__pfs.failWrites = false; });
        } finally { await teardown(page, account); }
      }
    },
    {
      name: 'Google attach B while A is linked (login after password): refused honestly (has-google, names A, points to Change); B owned by another account is a different message',
      accounts: ['personal'],
      covers: ['handler:handleLoginAction'],
      async run({ page, a, account }) {
        try {
          await setup(page, account);
          const run = (err) => page.evaluate(async (err) => {
            const M = window.__gmg;
            window.firebase.linkWithCredential = async () => { throw Object.assign(new Error(err), { code: err }); };
            window.pixlyGuard.knownUids[window._pixlyAuthUsername] = { uid: M.user.uid, authEmail: M.user.email };
            window.pixlyGuard.pendingGoogleLink({ credential: { providerId: 'google.com' }, email: 'kid@gmail.com', anyAccount: true, createdAt: Date.now() });
            const r = await window.pixlyGuard.linkPendingGoogleAfterPassword(window._pixlyAuthUsername);
            return { r, pending: !!window.pixlyGuard.pendingGoogleLink() };
          }, err);
          let x = await run('auth/provider-already-linked');
          a.equal(x.r.code, 'has-google', 'A -> B: its own code');
          a.equal(x.r.current, 'parent@gmail.com', 'names the Google account already linked');
          a.ok(!x.pending, 'the pending Google is dropped');
          x = await run('auth/credential-already-in-use');
          a.equal(x.r.code, 'in-use', 'B belongs to another Pixlynote account: its own code');
          x = await run('auth/email-already-in-use');
          a.equal(x.r.code, 'in-use');
          x = await run('auth/network-request-failed');
          a.equal(x.r.code, 'network');
          // the login toast texts (the real function the login handler calls)
          const msgs = await page.evaluate(() => ({
            has: window.googleLinkFailedMessage('reg_personal', { ok: false, code: 'has-google', current: 'parent@gmail.com' }),
            hasNoName: window.googleLinkFailedMessage('reg_personal', { ok: false, code: 'has-google' }),
            inUse: window.googleLinkFailedMessage('reg_personal', { ok: false, code: 'in-use' }),
            other: window.googleLinkFailedMessage('reg_personal', { ok: false, code: 'failed' })
          }));
          a.ok(/already has a Google account linked \(parent@gmail\.com\)/.test(msgs.has) && /Account Info > Google sign-in > Change/.test(msgs.has) && /wasn't linked/.test(msgs.has), 'A -> B toast: ' + msgs.has);
          a.ok(/already has a Google account linked,/.test(msgs.hasNoName), 'no name known: ' + msgs.hasNoName);
          a.ok(/different Pixlynote account/.test(msgs.inUse) && !/Change/.test(msgs.inUse), 'other-account toast: ' + msgs.inUse);
          a.ok(/couldn't be linked/.test(msgs.other), msgs.other);
          a.equal((await gmg(page)).google, 'parent@gmail.com', 'A stays linked in every case');
        } finally { await teardown(page, account); }
      }
    },
    {
      name: 'Google sign-in changes history: Show option for the owner only, newest first, last 20 kept, link / change / removed labelled',
      accounts: ['personal'],
      covers: ['el:#ac-history-opt-google', 'el:#ac-history-field'],
      async run({ page, a, account }) {
        const u = account.username.toLowerCase();
        try {
          await setup(page, account);
          await openAccountInfo(page, u);
          await page.evaluate(async (u) => {
            const t0 = Date.now() - 100000;
            await window.recordProfileHistory(u, [{ field: 'google', from: '', to: 'a@gmail.com', at: t0 }]);
            await window.recordProfileHistory(u, [{ field: 'google', from: 'a@gmail.com', to: 'b@gmail.com', at: t0 + 1000 }]);
            await window.recordProfileHistory(u, [{ field: 'google', from: 'b@gmail.com', to: '', at: t0 + 2000 }]);
            setAccountInfoTab('history');
          }, u);
          const opts = await page.evaluate(() => [...document.getElementById('ac-history-field').options].filter((o) => !o.hidden && !o.disabled).map((o) => o.textContent.trim()));
          a.ok(opts.includes('Google sign-in changes'), 'option present for the owner: ' + opts.join(' | '));
          a.ok(opts.indexOf('Google sign-in changes') === opts.indexOf('Email changes') + 1, 'sits right after Email changes');
          await page.selectOption('#ac-history-field', 'google'); await tick(page, 120);
          const rows = await page.evaluate(() => [...document.querySelectorAll('#ac-history-list .ac-history-entry')].map((r) => ({
            kind: (r.querySelector('.ac-history-kind') || {}).textContent, from: r.querySelector('.ac-history-from').textContent, to: r.querySelector('.ac-history-to').textContent, at: Number(r.querySelector('.ac-history-at').getAttribute('data-at')) })));
          a.equal(rows.length, 3); a.ok(rows[0].at > rows[1].at && rows[1].at > rows[2].at, 'newest first');
          a.equal(rows[0].kind, 'Removed'); a.equal(rows[0].from, 'b@gmail.com'); a.equal(rows[0].to, '(removed)');
          a.equal(rows[1].kind, 'Changed'); a.equal(rows[1].from, 'a@gmail.com'); a.equal(rows[1].to, 'b@gmail.com');
          a.equal(rows[2].kind, 'Linked'); a.equal(rows[2].from, '(not linked)'); a.equal(rows[2].to, 'a@gmail.com');
          // last 20 kept
          await page.evaluate(async (u) => { for (let i = 0; i < 25; i++) await window.recordProfileHistory(u, [{ field: 'google', from: 'x' + i + '@gmail.com', to: 'x' + (i + 1) + '@gmail.com', at: Date.now() + i }]); renderProfileHistoryPanel(); }, u);
          const n = await page.evaluate(() => document.querySelectorAll('#ac-history-list .ac-history-entry').length);
          a.equal(n, 20, 'last 20 kept');
          a.equal((await historyDoc(page, u)).length, 20, 'and in the saved doc');
          // not the owner (another account session): the option disappears and the list falls back
          await page.evaluate(() => { window._pixlyAuthUsername = 'someone_else_entirely'; renderProfileHistoryPanel(); });
          const after = await page.evaluate(() => { const sel = document.getElementById('ac-history-field'); const o = document.getElementById('ac-history-opt-google'); return { value: sel.value, hidden: o.hidden && o.disabled }; });
          a.ok(after.hidden && after.value !== 'google', 'owner only: hidden for another session and the list does not show Google entries: ' + JSON.stringify(after));
        } finally { await teardown(page, account); }
      }
    }
  ]
};
