'use strict';

/**
 * Birthdate at startup. The 18+ Pixlynote AI button and the "Suggest with Gemini" caption button
 * (Create new post) both depend on the private birthday (users/{u}/birthday/profile). A cold start
 * restores the saved session before Firebase is ready, so the birthday must be loaded as soon as
 * Firebase is ready (and again when Auth reports the user), not only when Edit profile is opened.
 * Rules are unchanged: 18+ sees both; under 18, no birthday, and a failed read see neither.
 * The "Suggested captions" chips are not age gated.
 * Firebase is blocked in this suite, so each cold start installs the Firestore mock after the page
 * loads and then runs the same ready queue the real Firebase module runs.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

function isoFromToday(yearsAgo, dayOffset) {
  const t = new Date();
  t.setFullYear(t.getFullYear() - yearsAgo);
  if (dayOffset) t.setDate(t.getDate() + dayOffset);
  return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
}

// A fresh signed-in page that is then reloaded so the session is restored the way a cold start does it.
async function coldStart(page, h, account) {
  const port = Number(new URL(page.url()).port);
  const session = { browser: page.context().browser(), port, writeLog: [] };
  const p = await h.newPage(session, { width: 390, height: 844 });
  await h.loadApp(p, session);
  await h.loginAs(p, account);
  await p.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
  await p.waitForFunction(() => typeof performLogin === 'function' && window.state && state.isLoggedIn, null, { timeout: 45000 });
  await p.evaluate(() => { window.firebaseReady = false; });
  return p;
}

// What the real Firebase module does when it finishes loading: set ready, run the queued callbacks.
function firebaseBecomesReadyInPage(args) {
  const seedBirthday = args.iso, mode = args.mode;
  const installPixlyMockFirestore = (0, eval)('(' + args.install + ')');
  const u = state.currentUser.username;
  const seed = {};
  if (seedBirthday) seed['users/' + u + '/birthday/profile'] = { birthday: seedBirthday };
  installPixlyMockFirestore(seed);
  const real = window.firebase.getDoc;
  window.__birthdayReads = 0;
  window.__releaseBirthday = null;
  window.firebase.getDoc = function (r) {
    if (r && /\/birthday\/profile$/.test(r.path || '')) {
      window.__birthdayReads++;
      if (mode === 'fail') return Promise.reject(new Error('permission-denied'));
      if (mode === 'slow') return new Promise((res) => { window.__releaseBirthday = () => res(real(r)); });
    }
    return real(r);
  };
  window.firebaseReady = true;
  const q = window._onFirebaseReadyQueue || [];
  window._onFirebaseReadyQueue = [];
  q.forEach((fn) => { try { fn(); } catch (e) {} });
}

function ready(p, iso, mode) {
  return p.evaluate(firebaseBecomesReadyInPage, { iso, mode: mode || '', install: String(installPixlyMockFirestore) });
}

function ui(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return !el.classList.contains('hidden') && cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    return {
      nav: vis(document.getElementById('nav-btn-pixai')),
      header: vis(document.getElementById('btn-header-pixai')),
      bodyClass: document.body.classList.contains('pixly-ai-18plus'),
      failed: !!window._pixlyBirthdayDocReadFailed,
      birthday: (state.currentUser && state.currentUser.birthday) || '',
      reads: window.__birthdayReads || 0
    };
  });
}

async function createState(page) {
  await page.evaluate(() => { try { openCreatePostModal(); } catch (e) {} });
  await page.waitForTimeout(150);
  return page.evaluate(() => {
    const vis = (el) => !!el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
    const chips = document.querySelectorAll('#create-caption-suggestion-chips button').length;
    return { gemini: vis(document.getElementById('btn-caption-gemini')), chips };
  });
}

async function waitFor(page, fn, arg) {
  await page.waitForFunction(fn, arg, { timeout: 4000 }).catch(() => {});
}

const COVERS = ['el:#nav-btn-pixai', 'el:#btn-header-pixai', 'el:#btn-caption-gemini', 'handler:updatePixlynoteAiVisibility', 'handler:updateGeminiCaptionButtonVisibility'];

module.exports = {
  name: 'Birthdate loads at startup (AI button and Suggest with Gemini)',
  tests: [
    {
      name: 'Cold start, 18+: AI button and Suggest with Gemini show once Firebase is ready, without opening Edit profile (390px shots)',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a, account }) {
        const p = await coldStart(page, h, account);
        try {
          const before = await ui(p);
          a.equal(before.nav, false, 'before the birthday is known the AI tab is hidden (not shown to a possible under-18)');
          a.equal(before.header, false, 'before the birthday is known the header AI button is hidden');
          await ready(p, isoFromToday(40, 0));
          await waitFor(p, () => document.body.classList.contains('pixly-ai-18plus'));
          const after = await ui(p);
          a.equal(after.reads >= 1, true, 'the birthday doc was read at startup');
          a.equal(after.birthday, isoFromToday(40, 0), 'birthday is loaded into the signed-in user');
          a.equal(after.bodyClass, true, 'body has pixly-ai-18plus');
          a.equal(after.nav, true, 'AI tab is visible without opening Edit profile');
          a.equal(after.header, true, 'header AI button is visible without opening Edit profile');
          await p.evaluate(() => { try { switchMainTab('feed'); } catch (e) {} });
          await p.waitForTimeout(250);
          require('fs').mkdirSync(require('path').join(h.REPO, 'shots', 'birthdate-startup'), { recursive: true });
          await p.screenshot({ path: require('path').join(h.REPO, 'shots', 'birthdate-startup', 'cold-start-18plus-feed-390.png') });
          const cr = await createState(p);
          a.equal(cr.gemini, true, 'Suggest with Gemini is visible in Create right after startup');
          a.ok(cr.chips > 0, 'Suggested captions chips are shown');
          await p.screenshot({ path: require('path').join(h.REPO, 'shots', 'birthdate-startup', 'cold-start-18plus-create-390.png') });
          a.equal((p._errors || []).filter((e) => /birthday|refreshGeminiCaptionAccess/i.test(e)).length, 0, 'no page errors about the birthday');
        } finally {
          await p.context().close();
        }
      }
    },
    {
      name: 'Cold start, under 18 (17 years 364 days) and no birthday: AI button and Suggest with Gemini never show; Suggested captions chips still do',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a, account }) {
        for (const c of [{ label: '17y364d', iso: isoFromToday(18, 1) }, { label: 'no birthday', iso: '' }]) {
          const p = await coldStart(page, h, account);
          try {
            await ready(p, c.iso);
            await waitFor(p, () => (window.__birthdayReads || 0) >= 1);
            await p.waitForTimeout(200);
            const s = await ui(p);
            a.equal(s.reads >= 1, true, c.label + ': birthday read happened at startup');
            a.equal(s.nav, false, c.label + ': AI tab hidden');
            a.equal(s.header, false, c.label + ': header AI button hidden');
            a.equal(s.bodyClass, false, c.label + ': no pixly-ai-18plus class');
            const cr = await createState(p);
            a.equal(cr.gemini, false, c.label + ': Suggest with Gemini hidden');
            a.ok(cr.chips > 0, c.label + ': Suggested captions chips still shown');
          } finally {
            await p.context().close();
          }
        }
      }
    },
    {
      name: 'Cold start, birthday read fails: AI button and Suggest with Gemini stay hidden, nothing false is claimed, and a later retry shows them',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a, account }) {
        const p = await coldStart(page, h, account);
        try {
          await ready(p, isoFromToday(40, 0), 'fail');
          await waitFor(p, () => window._pixlyBirthdayDocReadFailed === true);
          const s = await ui(p);
          a.equal(s.failed, true, 'the failed read is recorded');
          a.equal(s.nav, false, 'AI tab stays hidden after a failed read');
          a.equal(s.header, false, 'header AI button stays hidden after a failed read');
          a.equal(s.birthday, '', 'no birthday is invented for the user');
          const toast = await p.evaluate(() => { const t = document.getElementById('toast-text'); return t ? (t.textContent || '') : ''; });
          a.ok(!/birthday|18|age/i.test(toast), 'no toast about the birthday: ' + toast);
          // Auth verified later (onAuthStateChanged runs refreshGeminiCaptionAccess again) and the read now works.
          await p.evaluate(() => { window.firebase.getDoc = window.__pfsRealGetDoc || window.firebase.getDoc; });
          await p.evaluate(() => {
            const u = state.currentUser.username;
            window.__pfs.docs['users/' + u + '/birthday/profile'] = { birthday: '1985-10-24' };
            window.firebase.getDoc = async (r) => ({ exists: () => !!window.__pfs.docs[r.path], data: () => window.__pfs.docs[r.path], id: 'x' });
            return refreshGeminiCaptionAccess();
          });
          await waitFor(p, () => document.body.classList.contains('pixly-ai-18plus'));
          const s2 = await ui(p);
          a.equal(s2.failed, false, 'failed flag clears after a good read');
          a.equal(s2.nav, true, 'AI tab shows after the retry succeeds');
          const cr = await createState(p);
          a.equal(cr.gemini, true, 'Suggest with Gemini shows after the retry succeeds');
        } finally {
          await p.context().close();
        }
      }
    },
    {
      name: 'Cold start, slow birthday read: hidden while it is pending, then shown when it resolves; a stale older read cannot override a newer one',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a, account }) {
        const p = await coldStart(page, h, account);
        try {
          await ready(p, isoFromToday(40, 0), 'slow');
          await waitFor(p, () => (window.__birthdayReads || 0) >= 1);
          await p.waitForTimeout(400);
          const pending = await ui(p);
          a.equal(pending.reads >= 1, true, 'the read started');
          a.equal(pending.nav, false, 'AI tab is hidden while the read is pending');
          a.equal(pending.header, false, 'header AI button is hidden while the read is pending');
          a.equal(pending.failed, false, 'a pending read is not reported as failed');
          await p.evaluate(() => { window.__releaseBirthday && window.__releaseBirthday(); });
          await waitFor(p, () => document.body.classList.contains('pixly-ai-18plus'));
          const done = await ui(p);
          a.equal(done.nav, true, 'AI tab shows after the slow read resolves');
          a.equal(done.header, true, 'header AI button shows after the slow read resolves');
          const cr = await createState(p);
          a.equal(cr.gemini, true, 'Suggest with Gemini shows after the slow read resolves');

          // Stale-read guard: an older slow read that fails must not hide the result of a newer good read.
          await p.evaluate(() => {
            const real = window.firebase.getDoc;
            let n = 0;
            window.__lateFail = null;
            window.firebase.getDoc = function (r) {
              if (/\/birthday\/profile$/.test(r.path || '')) {
                n++;
                if (n === 1) return new Promise((res, rej) => { window.__lateFail = () => rej(new Error('late')); });
              }
              return real(r);
            };
            refreshGeminiCaptionAccess();
            refreshGeminiCaptionAccess();
          });
          await p.waitForTimeout(250);
          await p.evaluate(() => { window.__lateFail && window.__lateFail(); });
          await p.waitForTimeout(250);
          const stale = await ui(p);
          a.equal(stale.failed, false, 'late failure of an older read is ignored');
          a.equal(stale.nav, true, 'AI tab stays visible after the stale failure');
        } finally {
          await p.context().close();
        }
      }
    },
    {
      name: 'Signed-in startup hooks load the birthday: Firebase-ready queue and the Auth-verified handler both call refreshGeminiCaptionAccess',
      accounts: ['personal'],
      covers: ['handler:updateGeminiCaptionButtonVisibility'],
      async run({ a }) {
        const html = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'index.html'), 'utf8');
        const auth = html.slice(html.indexOf('onAuthStateChanged(auth, async (user)'), html.indexOf('Firebase initialization notice'));
        a.ok(/refreshGeminiCaptionAccess\(\)/.test(auth), 'the Auth-verified handler reloads the birthday');
        a.ok(/whenFirebaseReady\(function \(\) \{\s*if \(seq === window\._pixlyBirthdayRefreshSeq\) refreshGeminiCaptionAccess\(\);/.test(html), 'refresh waits for Firebase ready instead of skipping');
      }
    }
  ]
};
