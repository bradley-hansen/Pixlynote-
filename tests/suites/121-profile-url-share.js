'use strict';

/**
 * Public profile URLs in the address bar (/@username) and the Share profile popover.
 * Share links stay on https://pixlynote.com/@username.
 */

const fs = require('fs');
const path = require('path');

const SHOTS = path.resolve(__dirname, '..', '..', '..', 'profile-url-notes');
try { fs.mkdirSync(SHOTS, { recursive: true }); } catch (e) {}

const COVERS = [
  'el:#btn-share-profile',
  'el:#btn-share-profile-close',
  'el:#btn-share-profile-copy-field',
  'el:#btn-share-profile-copy-link',
  'el:#btn-share-profile-email',
  'el:#btn-share-profile-facebook',
  'el:#btn-share-profile-messages',
  'el:#btn-share-profile-native',
  'el:#btn-share-profile-whatsapp',
  'el:#btn-share-profile-x',
  'el:#share-profile-link-input',
  'listener:#btn-share-profile-close:click',
  'listener:#btn-share-profile-copy-field:click',
  'listener:#btn-share-profile-copy-link:click',
  'listener:#btn-share-profile-email:click',
  'listener:#btn-share-profile-facebook:click',
  'listener:#btn-share-profile-messages:click',
  'listener:#btn-share-profile-native:click',
  'listener:#btn-share-profile-whatsapp:click',
  'listener:#btn-share-profile-x:click',
  'listener:#btn-share-profile:click',
  'listener:#share-profile-backdrop:click',
  'el:#btn-share-user-profile',
  'listener:#btn-share-user-profile:click',
  'handler:buildProfileShareUrl',
  'handler:buildProfileShareTargets',
  'handler:openShareProfilePopover',
  'handler:closeShareProfilePopover',
  'handler:copyShareProfileLink',
  'handler:shareProfileVia',
  'handler:shareProfileViaNative',
  'handler:usernameFromProfilePath',
  'handler:syncProfilePublicUrl'
];

const TOAST_OK = 'Link copied to clipboard!';

async function loadAppPath(page, h, port, pathName) {
  await page.goto('http://127.0.0.1:' + port + pathName, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => typeof performLogin === 'function' && window.state, null, { timeout: 45000 });
  // 404.html trampoline may have just written index.html; give the app a beat to bind.
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    window.firebaseReady = false;
    if (window.firebase) {
      const block = async () => { throw new Error('firebase blocked in regression suite'); };
      ['setDoc', 'updateDoc', 'deleteDoc', 'addDoc', 'writeBatch', 'runTransaction'].forEach((k) => {
        if (window.firebase[k]) window.firebase[k] = block;
      });
    }
  });
  // Give session restore + openSharedProfileFromUrl a moment to settle.
  await page.waitForTimeout(400);
}

function vis(page, id) {
  return page.evaluate((s) => {
    const el = document.getElementById(s);
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (el.classList.contains('hidden') || el.style.display === 'none') return false;
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }, id);
}

function toastText(page) {
  return page.evaluate(() => {
    const el = document.getElementById('toast-text');
    const toast = document.getElementById('toast');
    const shown = toast && (toast.classList.contains('opacity-100') || getComputedStyle(toast).opacity === '1' || !toast.classList.contains('hidden'));
    return { text: el ? (el.textContent || '').trim() : '', shown: !!shown };
  });
}

async function shotWithUrlBar(page, dest, caption) {
  const url = page.url();
  await page.evaluate((u) => {
    let bar = document.getElementById('pixly-test-url-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'pixly-test-url-bar';
      bar.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:2147483647;height:44px;background:#f4f4f5;display:flex;align-items:center;padding:0 12px;box-sizing:border-box;font:13px/1.2 system-ui,sans-serif;color:#18181b;border-bottom:1px solid #e4e4e7;';
      const pill = document.createElement('div');
      pill.id = 'pixly-test-url-pill';
      pill.style.cssText = 'flex:1;height:28px;background:#fff;border-radius:14px;display:flex;align-items:center;padding:0 12px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;border:1px solid #e4e4e7;';
      bar.appendChild(pill);
      document.body.appendChild(bar);
    }
    const pill = document.getElementById('pixly-test-url-pill');
    if (pill) pill.textContent = u;
  }, url);
  await page.screenshot({ path: path.join(SHOTS, dest), type: 'png' });
  await page.evaluate(() => {
    const bar = document.getElementById('pixly-test-url-bar');
    if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
  });
  fs.writeFileSync(path.join(SHOTS, dest.replace(/\.png$/, '.url.txt')), url + (caption ? '\n' + caption : '') + '\n');
  return url;
}

async function installShareNavStub(page) {
  await page.evaluate(() => {
    window._pixlyShareNavigations = [];
    window._pixlyShareNavigate = (href, channel) => {
      window._pixlyShareNavigations.push({ href, channel });
      return true;
    };
    const origOpen = window.open;
    window.open = function (u) {
      window._pixlyShareNavigations.push({ href: String(u), channel: 'open' });
      return { close: function () {} };
    };
    window._pixlyOrigOpen = origOpen;
  });
}

async function openAndroidPage(page, h, account) {
  const port = Number(new URL(page.url()).port);
  await page.setViewportSize({ width: 390, height: 844 });
  await h.loadApp(page, { port });
  await page.evaluate(() => {
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {}
    };
    document.documentElement.classList.add('pixly-android-app');
    const card = document.getElementById('pixly-native-push-ask');
    if (card) card.classList.add('hidden');
  });
  await h.loginAs(page, account);
  return port;
}

module.exports = {
  name: 'Profile URLs and Share profile popover',
  tests: [
    {
      name: 'Unit: profile share URL is https://pixlynote.com/@username and share targets use the specified intents',
      accounts: ['personal'],
      covers: ['handler:buildProfileShareUrl', 'handler:buildProfileShareTargets', 'handler:usernameFromProfilePath', 'handler:syncProfilePublicUrl'],
      async run({ page, a }) {
        const got = await page.evaluate(() => {
          const url = buildProfileShareUrl('Bradley_Hansen');
          const t = buildProfileShareTargets('Bradley_Hansen');
          return {
            url,
            t,
            fromPath: usernameFromProfilePath({ pathname: '/@bradley_hansen' }),
            fromNote: usernameFromProfilePath({ pathname: '/@bradley_hansen/note/n1' }),
            bad: usernameFromProfilePath({ pathname: '/feed' })
          };
        });
        a.equal(got.url, 'https://pixlynote.com/@bradley_hansen', 'buildProfileShareUrl uses https://pixlynote.com/@username, got ' + got.url);
        a.equal(got.t.url, 'https://pixlynote.com/@bradley_hansen', 'share target url matches');
        a.ok(got.t.sms.indexOf('sms:?&body=') === 0, 'Messages uses sms:?&body=, got ' + got.t.sms);
        a.ok(got.t.sms.indexOf(encodeURIComponent('https://pixlynote.com/@bradley_hansen')) !== -1, 'sms body includes the profile URL');
        a.equal(got.t.x, 'https://twitter.com/intent/tweet?url=' + encodeURIComponent('https://pixlynote.com/@bradley_hansen'), 'X uses twitter.com/intent/tweet?url=');
        a.equal(got.t.facebook, 'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent('https://pixlynote.com/@bradley_hansen'), 'Facebook uses sharer.php?u=');
        a.ok(got.t.email.indexOf('mailto:?subject=') === 0, 'Email uses mailto: with a subject, got ' + got.t.email);
        a.ok(/body=/.test(got.t.email) && got.t.email.indexOf(encodeURIComponent('https://pixlynote.com/@bradley_hansen')) !== -1, 'Email body includes the profile URL');
        a.ok(got.t.whatsapp.indexOf('https://wa.me/?text=') === 0, 'WhatsApp uses wa.me/?text=, got ' + got.t.whatsapp);
        a.ok(got.t.whatsapp.indexOf(encodeURIComponent('https://pixlynote.com/@bradley_hansen')) !== -1, 'WhatsApp text includes the profile URL');
        a.equal(got.fromPath, 'bradley_hansen', 'pathname /@bradley_hansen parses');
        a.equal(got.fromNote, 'bradley_hansen', 'pathname /@user/note/id still yields the username');
        a.equal(got.bad, '', '/feed is not a profile path');
      }
    },
    {
      name: 'Own profile tab puts /@username in the address bar; back and another user and unknown names work; reload opens /@name',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a, account }) {
        const port = Number(new URL(page.url()).port);
        await page.setViewportSize({ width: 1280, height: 800 });
        await h.loadApp(page, { port });
        await h.loginAs(page, account);
        await h.gotoMainTab(page, 'feed');
        await page.waitForTimeout(80);
        const before = await page.evaluate(() => ({ path: location.pathname, tab: state.activeTab, me: state.currentUser && state.currentUser.username }));
        a.equal(before.me, 'reg_personal', 'signed in as reg_personal');
        a.ok(before.path === '/' || /index\.html$/.test(before.path), 'feed stays on /, got ' + before.path);

        const deskNav = await page.$('#desk-nav-profile');
        if (deskNav && await deskNav.isVisible()) await page.click('#desk-nav-profile');
        else await h.gotoMainTab(page, 'profile');
        await page.waitForTimeout(200);
        const own = await page.evaluate(() => ({
          path: location.pathname,
          tab: state.activeTab,
          visible: !document.getElementById('tab-profile').classList.contains('hidden')
        }));
        a.equal(own.tab, 'profile', 'Profile tab is active');
        a.ok(own.visible, 'Own profile is visible');
        a.equal(own.path, '/@reg_personal', 'Address bar is /@reg_personal, got ' + own.path);
        await shotWithUrlBar(page, 'desktop-own-profile-url.png', 'own profile');

        await page.goBack();
        await page.waitForTimeout(200);
        const back = await page.evaluate(() => ({ path: location.pathname, tab: state.activeTab }));
        a.ok(back.path === '/' || /index\.html$/.test(back.path), 'Back leaves the profile path, got ' + back.path);
        a.ok(back.tab !== 'profile' || back.path === '/@reg_personal', 'Back leaves own profile or keeps it only if path still matches; tab=' + back.tab + ' path=' + back.path);
        a.equal(back.tab, 'feed', 'Back returns to the feed, got ' + back.tab);
        await shotWithUrlBar(page, 'desktop-back-to-feed.png', 'after back');

        await page.evaluate(() => { if (typeof viewUserProfile === 'function') viewUserProfile('elena_eats'); });
        await page.waitForTimeout(200);
        const other = await page.evaluate(() => ({
          path: location.pathname,
          tab: state.activeTab,
          user: state.viewedCreator && state.viewedCreator.username,
          notFound: document.getElementById('tab-user-profile') && document.getElementById('tab-user-profile').classList.contains('profile-not-found')
        }));
        a.equal(other.tab, 'user-profile', 'Other user profile is open');
        a.equal(other.path, '/@elena_eats', 'Address bar is /@elena_eats, got ' + other.path);
        a.ok(!other.notFound, 'Known user is not shown as missing');
        await shotWithUrlBar(page, 'desktop-other-profile-url.png', 'other profile');

        await loadAppPath(page, h, port, '/@zz_no_such_user_xyz');
        const loadingOrMissing = await page.evaluate(() => ({
          path: location.pathname,
          mode: (document.getElementById('tab-user-profile') || {}).getAttribute('data-profile-lookup') || '',
          title: (document.getElementById('user-profile-not-found-title') || {}).textContent || '',
          label: (document.getElementById('user-profile-not-found-name') || {}).textContent || ''
        }));
        a.equal(loadingOrMissing.path, '/@zz_no_such_user_xyz', 'Unknown username keeps /@zz_no_such_user_xyz, got ' + loadingOrMissing.path);
        a.ok(/Looking up this account|Couldn't find this account/.test(loadingOrMissing.title),
          'Unknown username starts as looking-up or not-found, got ' + JSON.stringify(loadingOrMissing));
        await page.evaluate(() => {
          window.firebaseReady = true;
          window.firebase = window.firebase || {};
          window.firebase.db = window.firebase.db || { name: 'stub' };
          window.firebase.doc = function (db, col, id) { return { col: col, id: id }; };
          window.firebase.getDoc = async function () { return { exists: function () { return false; }, data: function () { return {}; } }; };
          window.firebase.getDocs = async function () { return { forEach: function () {} }; };
          window.firebase.collection = function () { return {}; };
          window.firebase.query = function () { return {}; };
          window.firebase.where = function () { return {}; };
          var q = window._onFirebaseReadyQueue || [];
          window._onFirebaseReadyQueue = [];
          q.forEach(function (fn) { try { fn(); } catch (e) {} });
          if (typeof viewUserProfile === 'function') viewUserProfile('zz_no_such_user_xyz', '', { fromUrl: true, replaceUrl: true });
        });
        await page.waitForFunction(() => {
          const title = (document.getElementById('user-profile-not-found-title') || {}).textContent || '';
          return /Couldn't find this account/i.test(title);
        }, null, { timeout: 8000 });
        const missing = await page.evaluate(() => ({
          path: location.pathname,
          tab: state.activeTab,
          mode: (document.getElementById('tab-user-profile') || {}).getAttribute('data-profile-lookup') || '',
          notFound: !!(document.getElementById('tab-user-profile') && document.getElementById('tab-user-profile').classList.contains('profile-not-found')),
          title: (document.getElementById('user-profile-not-found-title') || {}).textContent || '',
          label: (document.getElementById('user-profile-not-found-name') || {}).textContent || '',
          panelHidden: (document.getElementById('user-profile-not-found') || {}).classList.contains('hidden')
        }));
        a.equal(missing.path, '/@zz_no_such_user_xyz', 'Unknown username keeps /@zz_no_such_user_xyz after lookup, got ' + missing.path);
        a.ok(missing.notFound && /Couldn't find this account/i.test(missing.title) && missing.label.indexOf('zz_no_such_user_xyz') !== -1,
          'Unknown username shows the not-found state after the lookup: ' + JSON.stringify(missing));
        await shotWithUrlBar(page, 'desktop-unknown-profile-url.png', 'unknown');

        // Reload own profile URL (session should still be in localStorage)
        await loadAppPath(page, h, port, '/@reg_personal');
        const reloaded = await page.evaluate(() => ({
          path: location.pathname,
          tab: state.activeTab,
          loggedIn: !!state.isLoggedIn,
          me: state.currentUser && state.currentUser.username,
          profileVisible: !!(document.getElementById('tab-profile') && !document.getElementById('tab-profile').classList.contains('hidden'))
        }));
        a.equal(reloaded.path, '/@reg_personal', 'Reload keeps /@reg_personal, got ' + reloaded.path);
        a.ok(reloaded.tab === 'profile' || reloaded.profileVisible, 'Reload of /@reg_personal opens own profile: ' + JSON.stringify(reloaded));
        await shotWithUrlBar(page, 'desktop-reload-own-profile-url.png', 'reload own');
      }
    },
    {
      name: 'Desktop Share profile popover: link field, each target URL, copy success, copy-failure fallback, Escape and outside click',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a, account }) {
        const port = Number(new URL(page.url()).port);
        await page.setViewportSize({ width: 1280, height: 800 });
        await h.loadApp(page, { port });
        await h.loginAs(page, account);
        await h.gotoMainTab(page, 'profile');
        await page.waitForTimeout(150);
        await page.evaluate(() => {
          try {
            Object.defineProperty(navigator, 'clipboard', {
              configurable: true,
              value: { writeText: (t) => { window._pixlyCopied = t; return Promise.resolve(); } }
            });
          } catch (e) {}
        });
        await installShareNavStub(page);

        await page.click('#btn-share-profile');
        await page.waitForTimeout(150);
        a.ok(await vis(page, 'popover-share-profile'), 'Share profile popover opens');
        const field = await page.evaluate(() => ({
          title: (document.getElementById('share-profile-title') || {}).textContent || '',
          value: (document.getElementById('share-profile-link-input') || {}).value || '',
          readonly: (document.getElementById('share-profile-link-input') || {}).readOnly,
          targets: window._pixlyShareProfileTargets
        }));
        a.ok(/Share profile/i.test(field.title), 'Popover is titled Share profile, got ' + field.title);
        a.equal(field.value, 'https://pixlynote.com/@reg_personal', 'Link field shows https://pixlynote.com/@reg_personal, got ' + field.value);
        a.ok(field.readonly, 'Link field is read-only');
        await page.screenshot({ path: path.join(SHOTS, 'desktop-share-popover.png') });

        const channels = ['messages', 'x', 'facebook', 'email', 'whatsapp'];
        const ids = {
          messages: 'btn-share-profile-messages',
          x: 'btn-share-profile-x',
          facebook: 'btn-share-profile-facebook',
          email: 'btn-share-profile-email',
          whatsapp: 'btn-share-profile-whatsapp'
        };
        const keys = { messages: 'sms', x: 'x', facebook: 'facebook', email: 'email', whatsapp: 'whatsapp' };
        for (const ch of channels) {
          await page.evaluate(() => { window._pixlyShareNavigations = []; window._pixlyLastShareHref = ''; });
          await page.click('#' + ids[ch]);
          await page.waitForTimeout(50);
          const nav = await page.evaluate((key) => ({
            last: window._pixlyLastShareHref,
            channel: window._pixlyLastShareChannel,
            expected: window._pixlyShareProfileTargets[key],
            navs: window._pixlyShareNavigations
          }), keys[ch]);
          a.equal(nav.last, nav.expected, ch + ' uses ' + nav.expected + ', got ' + nav.last);
          a.ok(nav.navs.length >= 1, ch + ' triggered a navigation stub');
        }

        await page.click('#btn-share-profile-copy-field');
        await page.waitForTimeout(150);
        const copied = await page.evaluate(() => window._pixlyCopied || window._pixlyLastCopiedLink);
        a.equal(copied, 'https://pixlynote.com/@reg_personal', 'Copy button copies the canonical URL, got ' + copied);
        const t1 = await toastText(page);
        a.ok(t1.text === TOAST_OK || /Link copied to clipboard!/.test(t1.text), 'Copy success toast is "Link copied to clipboard!", got ' + t1.text);
        await page.screenshot({ path: path.join(SHOTS, 'desktop-share-copied-toast.png') });

        await page.click('#btn-share-profile-copy-link');
        await page.waitForTimeout(120);
        const t2 = await toastText(page);
        a.ok(/Link copied to clipboard!/.test(t2.text), 'Copy Link grid button uses the same toast, got ' + t2.text);

        // Failure fallback
        await page.evaluate(() => {
          window._pixlyCopied = '';
          try {
            Object.defineProperty(navigator, 'clipboard', {
              configurable: true,
              value: { writeText: () => Promise.reject(new Error('denied')) }
            });
          } catch (e) {
            navigator.clipboard.writeText = () => Promise.reject(new Error('denied'));
          }
          document.execCommand = () => false;
        });
        await page.click('#btn-share-profile-copy-field');
        await page.waitForTimeout(200);
        const tFail = await toastText(page);
        a.ok(/Copy this link: https:\/\/pixlynote\.com\/@reg_personal/.test(tFail.text),
          'Copy failure shows the link in a toast, got ' + tFail.text);

        // Escape closes
        await page.evaluate(() => { if (typeof openShareProfilePopover === 'function') openShareProfilePopover('reg_personal'); });
        await page.waitForTimeout(80);
        a.ok(await vis(page, 'popover-share-profile'), 'Popover reopened');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(80);
        a.ok(!(await vis(page, 'popover-share-profile')), 'Escape closes the popover');

        await page.click('#btn-share-profile');
        await page.waitForTimeout(80);
        a.ok(await vis(page, 'popover-share-profile'), 'Popover opens again');
        // Click a corner of the dimmed backdrop (the card sits in the center and would intercept a default click).
        await page.locator('#share-profile-backdrop').click({ position: { x: 8, y: 8 } });
        await page.waitForTimeout(80);
        a.ok(!(await vis(page, 'popover-share-profile')), 'Outside click closes the popover');
      }
    },
    {
      name: 'Mobile web Share profile popover and /@username address bar',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a, account }) {
        const port = Number(new URL(page.url()).port);
        await page.setViewportSize({ width: 390, height: 844 });
        await h.loadApp(page, { port });
        await h.loginAs(page, account);
        await page.click('#nav-btn-profile');
        await page.waitForTimeout(200);
        const pathNow = await page.evaluate(() => location.pathname);
        a.equal(pathNow, '/@reg_personal', 'Mobile own profile uses /@reg_personal, got ' + pathNow);
        await shotWithUrlBar(page, 'mobile-own-profile-url.png', 'mobile own');
        await installShareNavStub(page);
        await page.click('#btn-share-profile');
        await page.waitForTimeout(150);
        a.ok(await vis(page, 'popover-share-profile'), 'Mobile popover opens');
        const value = await page.evaluate(() => (document.getElementById('share-profile-link-input') || {}).value || '');
        a.equal(value, 'https://pixlynote.com/@reg_personal', 'Mobile link field is the canonical URL, got ' + value);
        await page.screenshot({ path: path.join(SHOTS, 'mobile-share-popover.png') });
        await page.evaluate(() => { window._pixlyShareNavigations = []; });
        await page.click('#btn-share-profile-whatsapp');
        const wa = await page.evaluate(() => window._pixlyLastShareHref);
        a.ok(wa && wa.indexOf('https://wa.me/?text=') === 0, 'Mobile WhatsApp uses wa.me/?text=, got ' + wa);
      }
    },
    {
      name: 'Android app Share profile popover stays visible; native share is an extra option',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a, account }) {
        await openAndroidPage(page, h, account);
        await page.evaluate(() => {
          navigator.share = (payload) => { window._pixlyNativeShare = payload; return Promise.resolve(); };
        });
        await h.gotoMainTab(page, 'profile');
        await page.waitForTimeout(150);
        const pathNow = await page.evaluate(() => location.pathname);
        a.equal(pathNow, '/@reg_personal', 'Android own profile uses /@reg_personal, got ' + pathNow);
        a.ok(await page.evaluate(() => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())), 'Capacitor is present');
        await installShareNavStub(page);
        await page.click('#btn-share-profile');
        await page.waitForTimeout(150);
        a.ok(await vis(page, 'popover-share-profile'), 'Android still shows the Share profile popover (not only the native sheet)');
        const nativeShown = await vis(page, 'btn-share-profile-native');
        a.ok(nativeShown, 'Share via device is shown as an extra option when navigator.share exists');
        const value = await page.evaluate(() => (document.getElementById('share-profile-link-input') || {}).value || '');
        a.equal(value, 'https://pixlynote.com/@reg_personal', 'Android link field is the canonical URL');
        await page.screenshot({ path: path.join(SHOTS, 'android-share-popover.png') });
        await shotWithUrlBar(page, 'android-own-profile-url.png', 'android own');
        await page.click('#btn-share-profile-native');
        await page.waitForTimeout(80);
        const payload = await page.evaluate(() => window._pixlyNativeShare);
        a.ok(payload && payload.url === 'https://pixlynote.com/@reg_personal', 'Native share receives the canonical URL: ' + JSON.stringify(payload));

        // Copy failure on Android too
        await page.evaluate(() => {
          try {
            Object.defineProperty(navigator, 'clipboard', {
              configurable: true,
              value: { writeText: () => Promise.reject(new Error('denied')) }
            });
          } catch (e) {
            navigator.clipboard.writeText = () => Promise.reject(new Error('denied'));
          }
          document.execCommand = () => false;
        });
        await page.click('#btn-share-profile-copy-field');
        await page.waitForTimeout(200);
        const tFail = await toastText(page);
        a.ok(/Copy this link: https:\/\/pixlynote\.com\/@reg_personal/.test(tFail.text),
          'Android copy failure shows the link, got ' + tFail.text);
      }
    },
    {
      name: 'Cold /@username lookup shows Looking up, then the profile, missing, or a load error — never a premature not-found',
      accounts: ['personal'],
      covers: ['handler:setUserProfileLookupStatus', 'handler:hydrateViewedAccountFromCloud', 'el:#user-profile-not-found-title', 'el:#user-profile-not-found-retry'],
      async run({ page, h, a, account }) {
        const port = Number(new URL(page.url()).port);
        await page.setViewportSize({ width: 1280, height: 800 });
        await h.loadApp(page, { port });
        await h.loginAs(page, account);

        async function stubGetDoc(mode, data) {
          await page.evaluate(({ mode, data }) => {
            window.firebaseReady = true;
            window.firebase = window.firebase || {};
            window.firebase.db = window.firebase.db || { name: 'stub' };
            window.firebase.doc = function (db, col, id) { return { col: col, id: id }; };
            window.firebase.getDoc = async function (ref) {
              window._pixlyGetDocCalls = (window._pixlyGetDocCalls || 0) + 1;
              if (mode === 'throw') throw new Error('stub-network');
              if (mode === 'missing') return { exists: function () { return false; }, data: function () { return {}; } };
              const rec = data || { username: (ref && ref.id) || 'stub_user' };
              return { exists: function () { return true; }, data: function () { return rec; } };
            };
            window.firebase.getDocs = async function () { return { forEach: function () {} }; };
            window.firebase.collection = function () { return {}; };
            window.firebase.query = function () { return {}; };
            window.firebase.where = function () { return {}; };
            var q = window._onFirebaseReadyQueue || [];
            window._onFirebaseReadyQueue = [];
            q.forEach(function (fn) { try { fn(); } catch (e) {} });
          }, { mode, data });
        }

        function lookupState() {
          return page.evaluate(() => {
            const tab = document.getElementById('tab-user-profile');
            const title = (document.getElementById('user-profile-not-found-title') || {}).textContent || '';
            const name = (document.getElementById('user-profile-not-found-name') || {}).textContent || '';
            const retry = document.getElementById('user-profile-not-found-retry');
            const header = (document.getElementById('user-profile-header-username') || {}).textContent || '';
            const uname = (document.getElementById('user-profile-username') || {}).textContent || '';
            return {
              path: location.pathname,
              mode: (tab && tab.getAttribute('data-profile-lookup')) || '',
              notFoundClass: !!(tab && tab.classList.contains('profile-not-found')),
              title,
              name,
              retryShown: !!(retry && !retry.classList.contains('hidden')),
              header: header.trim(),
              uname: uname.trim()
            };
          });
        }

        // 1) Existing cloud user: show Looking up first, then the profile (not "Couldn't find").
        await page.evaluate(() => { window.firebaseReady = false; });
        await page.evaluate(() => {
          if (typeof viewUserProfile === 'function') viewUserProfile('cloud_user_abc', '', { fromUrl: true, replaceUrl: true });
        });
        await page.waitForTimeout(80);
        let st = await lookupState();
        a.equal(st.path, '/@cloud_user_abc', 'Path stays /@cloud_user_abc, got ' + st.path);
        a.ok(st.mode === 'loading' && /Looking up this account/i.test(st.title), 'Shows Looking up this account before the cloud returns: ' + JSON.stringify(st));
        a.ok(!/Couldn't find this account/i.test(st.title), 'Does not claim the account is missing while still looking it up');
        await stubGetDoc('exists', { username: 'cloud_user_abc', fullName: 'Cloud User' });
        await page.evaluate(() => {
          if (typeof viewUserProfile === 'function') viewUserProfile('cloud_user_abc', '', { fromUrl: true, replaceUrl: true });
        });
        await page.waitForFunction(() => {
          const tab = document.getElementById('tab-user-profile');
          return tab && !tab.classList.contains('profile-not-found');
        }, null, { timeout: 8000 });
        st = await lookupState();
        a.ok(!st.notFoundClass, 'Existing cloud user is not left on the not-found panel: ' + JSON.stringify(st));
        a.ok(/cloud_user_abc/i.test(st.header + ' ' + st.uname), 'Existing cloud user profile is shown, got ' + JSON.stringify(st));

        // 2) Missing cloud user: ends on Couldn't find this account.
        await stubGetDoc('missing');
        await page.evaluate(() => {
          if (typeof viewUserProfile === 'function') viewUserProfile('zz_really_missing_user', '', { fromUrl: true, replaceUrl: true });
        });
        await page.waitForFunction(() => /Couldn't find this account/i.test((document.getElementById('user-profile-not-found-title') || {}).textContent || ''), null, { timeout: 8000 });
        st = await lookupState();
        a.ok(st.mode === 'missing' && /zz_really_missing_user/.test(st.name), 'Missing user is not-found after lookup: ' + JSON.stringify(st));

        // 3) Lookup failure: honest load error and Try again, not "Couldn't find".
        await stubGetDoc('throw');
        await page.evaluate(() => {
          window._pixlyGetDocCalls = 0;
          if (typeof viewUserProfile === 'function') viewUserProfile('cloud_user_retry', '', { fromUrl: true, replaceUrl: true });
        });
        await page.waitForFunction(() => /couldn't load this profile/i.test((document.getElementById('user-profile-not-found-title') || {}).textContent || ''), null, { timeout: 8000 });
        st = await lookupState();
        a.ok(st.mode === 'error' && st.retryShown, 'Failed lookup shows a load error with Try again: ' + JSON.stringify(st));
        a.ok(!/Couldn't find this account/i.test(st.title), 'Failed lookup does not claim the account is missing');
        await stubGetDoc('exists', { username: 'cloud_user_retry', fullName: 'Retry User' });
        await page.click('#user-profile-not-found-retry');
        await page.waitForFunction(() => {
          const tab = document.getElementById('tab-user-profile');
          return tab && !tab.classList.contains('profile-not-found');
        }, null, { timeout: 8000 });
        st = await lookupState();
        a.ok(!st.notFoundClass && /cloud_user_retry/i.test(st.header + ' ' + st.uname), 'Try again loads the profile once the lookup succeeds: ' + JSON.stringify(st));

        // 4) Deactivated cloud user: "isn't available" for a regular viewer (not "Couldn't find").
        await stubGetDoc('exists', { username: 'hidden_user_terms', deactivated: true, deactivationReason: 'terms' });
        await page.evaluate(() => {
          if (typeof viewUserProfile === 'function') viewUserProfile('hidden_user_terms', '', { fromUrl: true, replaceUrl: true });
        });
        await page.waitForFunction(() => /isn't available/i.test((document.getElementById('user-profile-not-found-title') || {}).textContent || ''), null, { timeout: 8000 });
        st = await lookupState();
        a.ok(st.mode === 'unavailable' && /hidden_user_terms/.test(st.name), 'Deactivated account is marked unavailable: ' + JSON.stringify(st));
        a.ok(!/Couldn't find this account/i.test(st.title), 'Deactivated account is not described as missing');

        // 5) In-app open of a local user with no cloud doc must keep the profile (and the More button).
        await stubGetDoc('missing');
        await page.evaluate(() => {
          if (typeof hideUserProfileNotFound === 'function') hideUserProfileNotFound();
          if (typeof viewUserProfile === 'function') viewUserProfile('local_only_user');
        });
        await page.waitForTimeout(300);
        st = await lookupState();
        const moreVisible = await vis(page, 'btn-user-profile-more');
        a.ok(!st.notFoundClass && !/Couldn't find this account|Looking up this account|couldn't load this profile/i.test(st.title),
          'In-app profile with no cloud doc stays on the profile, not a lookup panel: ' + JSON.stringify(st));
        a.ok(moreVisible, 'More stays visible on an in-app profile that has no cloud doc');
      }
    }
  ]
};
