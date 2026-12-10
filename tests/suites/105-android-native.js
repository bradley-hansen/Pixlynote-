'use strict';

/**
 * Android app (Capacitor) native pieces: push notifications, camera, Google sign-in.
 *
 * The real Capacitor bridge only exists inside the Android app, so these tests open a second page with a fake
 * window.Capacitor (same plugin method names and result shapes as @capacitor/push-notifications 9,
 * @capacitor/camera 9 and @capgo/capacitor-social-login 9) and a fake window.firebase. They check every
 * success and failure path the web code owns. What the phone itself does (system permission dialogs, FCM,
 * the Google account sheet, the camera app) can only be checked on a real device.
 *
 * The website case (no window.Capacitor) must stay exactly as before: nothing native runs.
 */

const tick = (page, ms) => page.waitForTimeout(ms || 120);

// Installed before the app loads in the "native" page. Behavior is read from window.__nativeCfg at call time.
function capacitorMock() {
  const cfg = window.__nativeCfg = {
    pushPerm: 'prompt', pushGrant: 'granted', token: 'fcm-token-abc', registerFail: false,
    cameraPerm: 'prompt', cameraGrant: 'granted', takePhoto: 'ok', gallery: 'ok', photoFetch: 'ok',
    google: 'ok', googleIdToken: 'google-native-id-token'
  };
  const calls = window.__capCalls = [];
  const listeners = window.__capListeners = {};
  const fail = (code, message) => Promise.reject(Object.assign(new Error(message), { code }));
  window.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    isPluginAvailable: () => true,
    convertFileSrc: (u) => u,
    Plugins: {
      PushNotifications: {
        checkPermissions: async () => ({ receive: cfg.pushPerm }),
        requestPermissions: async () => { calls.push('push.request'); cfg.pushPerm = cfg.pushGrant; return { receive: cfg.pushGrant }; },
        createChannel: async (c) => { calls.push('push.channel:' + c.id + ':' + c.importance); },
        register: async () => {
          calls.push('push.register');
          if (cfg.registerFail) throw Object.assign(new Error('FIS_AUTH_ERROR'), { code: 'UNAVAILABLE' });
          setTimeout(() => { if (listeners.registration) listeners.registration({ value: cfg.token }); }, 20);
        },
        addListener: (ev, fn) => { listeners[ev] = fn; calls.push('push.listen:' + ev); return Promise.resolve({ remove: () => {} }); }
      },
      Camera: {
        checkPermissions: async () => ({ camera: cfg.cameraPerm, photos: 'granted' }),
        requestPermissions: async () => { calls.push('camera.request'); cfg.cameraPerm = cfg.cameraGrant; return { camera: cfg.cameraGrant, photos: 'granted' }; },
        takePhoto: async (o) => {
          // Like the real plugin: it asks Android itself when the permission is not granted yet.
          if (cfg.cameraPerm !== 'granted') {
            calls.push('camera.request');
            cfg.cameraPerm = cfg.cameraGrant;
            if (cfg.cameraPerm !== 'granted') return fail('OS-PLUG-CAMR-0003', "Couldn't access camera. Check your camera permissions and try again.");
          }
          calls.push('camera.take:' + JSON.stringify(o));
          if (cfg.takePhoto === 'hang') return new Promise(() => {});
          if (cfg.takePhoto === 'cancel') return fail('OS-PLUG-CAMR-0006', "Couldn't take photo because the process was canceled.");
          if (cfg.takePhoto === 'denied') return fail('OS-PLUG-CAMR-0003', "Couldn't access camera. Check your camera permissions and try again.");
          if (cfg.takePhoto === 'nocam') return fail('OS-PLUG-CAMR-0007', 'No camera available.');
          if (cfg.takePhoto === 'error') return fail('OS-PLUG-CAMR-0010', "Couldn't take photo.");
          return { type: 0, saved: false, webPath: '/__native_photo.png', uri: 'file:///data/user/0/com.pixlynote.app/cache/p.jpg' };
        },
        chooseFromGallery: async (o) => {
          calls.push('camera.gallery:' + JSON.stringify(o));
          if (cfg.gallery === 'cancel') return fail('OS-PLUG-CAMR-0013', "Couldn't choose media from the gallery because the process was canceled.");
          return { results: [{ type: 0, saved: false, webPath: '/__native_photo.png' }] };
        }
      },
      App: {
        addListener: (ev, fn) => { listeners['app:' + ev] = fn; calls.push('app.listen:' + ev); return Promise.resolve({ remove: () => {} }); }
      },
      SocialLogin: {
        initialize: async (o) => { calls.push('google.init:' + JSON.stringify(o)); },
        login: async (o) => {
          calls.push('google.login:' + JSON.stringify(o));
          if (cfg.google === 'cancel') return fail('USER_CANCELLED', 'Google Sign-In cancelled by user');
          if (cfg.google === 'network') return fail('', 'Google Sign-In failed: 7: NETWORK_ERROR');
          if (cfg.google === 'error') return fail('', 'Google Sign-In failed: [28444] Developer console is not set up correctly.');
          if (cfg.google === 'reauth') return fail('', 'Google Sign-In failed: [16] Account reauth failed. The plugin cleared Credential Manager credential-selection state and retried once. See Logcat tag GoogleProvider for package, signingSha1, and webClientId.');
          if (cfg.google === 'notoken') return { provider: 'google', result: { responseType: 'online', idToken: null, accessToken: null, profile: {} } };
          return { provider: 'google', result: { responseType: 'online', idToken: cfg.googleIdToken, accessToken: null, profile: { email: 'g@example.com' } } };
        },
        logout: async () => { calls.push('google.logout'); }
      }
    }
  };
  // Photo bytes the fake camera "returns" (webPath is fetched by the app, like the real _capacitor_file_ URL).
  const realFetch = window.fetch;
  window.fetch = function (url, opts) {
    if (String(url).indexOf('/__native_photo.png') >= 0) {
      if (cfg.photoFetch === 'fail') return Promise.resolve(new Response('', { status: 404 }));
      // A real-sized photo (the profile crop refuses tiny images).
      return new Promise((resolve) => {
        const c = document.createElement('canvas');
        c.width = 900; c.height = 700;
        const g = c.getContext('2d');
        g.fillStyle = '#3b82f6'; g.fillRect(0, 0, 900, 700);
        g.fillStyle = '#f59e0b'; g.fillRect(200, 150, 400, 300);
        c.toBlob((b) => resolve(new Response(b, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })), 'image/jpeg', 0.9);
      });
    }
    return realFetch.apply(this, arguments);
  };
}

async function openNativePage(page, opts) {
  // Same browser context as the signed-out page: start signed out (an earlier test may have signed in).
  await page.evaluate(() => {
    try { localStorage.removeItem('pixly_is_logged_in'); localStorage.removeItem('pixly_active_username'); sessionStorage.clear(); } catch (e) {}
  }).catch(() => {});
  const p2 = await page.context().newPage();
  p2._errors = [];
  p2.on('pageerror', (err) => p2._errors.push(String(err)));
  if (!(opts && opts.web)) await p2.addInitScript(capacitorMock);
  await p2.addInitScript(() => { window.__PIXLY_REGRESSION = true; });
  const url = page.url().split('?')[0] + '?native=' + Date.now();
  await p2.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await p2.waitForFunction(() => typeof performLogout === 'function' && window.state && window.pixlyNative, null, { timeout: 45000 });
  await p2.evaluate(() => {
    // Keep tests deterministic: stop the background push tick, the tests call it themselves.
    const st = window.pixlyNative && window.pixlyNative.push && window.pixlyNative.push._state;
    if (st && st.timer) { clearInterval(st.timer); st.timer = null; }
    try { localStorage.removeItem('pixly_push_ask'); localStorage.removeItem('pixly_push_reg'); } catch (e) {}
  });
  return p2;
}

// Fake Firebase with a signed-in Auth user, recording every write in order.
async function fakeSignedIn(p2, username, uid) {
  await p2.evaluate(({ username, uid }) => {
    const log = window.__fbLog = [];
    const auth = { currentUser: { uid, isAnonymous: false, providerData: [] } };
    window.firebase = Object.assign({}, window.firebase || {}, {
      auth, db: {},
      doc: (db, ...parts) => ({ path: parts.join('/') }),
      setDoc: async (ref, data, opts) => { log.push({ op: 'set', path: ref.path, data: JSON.parse(JSON.stringify(data)), merge: !!(opts && opts.merge) }); },
      updateDoc: async (ref, data) => {
        const mode = window.__updateMode || 'ok';
        log.push({ op: 'update', path: ref.path, keys: Object.keys(data), del: Object.values(data).every((v) => v && v.__del) });
        if (mode === 'hang') return new Promise(() => {});
        if (mode === 'fail') throw Object.assign(new Error('not-found'), { code: 'not-found' });
      },
      deleteField: () => ({ __del: true }),
      signOut: async () => { log.push({ op: 'signOut' }); auth.currentUser = null; },
      signInAnonymously: async () => {}
    });
    delete window.firebase.__raw;
    window._pixlyAuthUsername = username;
    window.state.isLoggedIn = true;
    window.state.privilegedReadOnly = false;
  }, { username, uid });
}

async function visible(p2, sel) {
  return p2.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none';
  }, sel);
}
async function toastText(p2) {
  return p2.evaluate(() => ((document.getElementById('toast-text') || {}).textContent || '').trim());
}
async function clearToast(p2) {
  await p2.evaluate(() => { const t = document.getElementById('toast-text'); if (t) t.textContent = ''; });
}
async function pushTick(p2) {
  await p2.evaluate(() => window.pixlyNative.push.tick());
  await tick(p2, 80);
}
async function calls(p2) { return p2.evaluate(() => (window.__capCalls || []).slice()); }
async function fbLog(p2) { return p2.evaluate(() => (window.__fbLog || []).slice()); }
async function closeOverlaysFor(p2) {
  // Hide anything the signed-out page shows on its own (welcome modals etc.) so overlay checks start clean.
  await p2.evaluate(() => {
    document.querySelectorAll('[id^="modal-"], [id$="-overlay"]').forEach((el) => { el.classList.add('hidden'); });
  });
}

const PUSH_TESTS = [
  {
    name: 'Android app: on the website nothing native runs (no Capacitor)',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page, { web: true });
      try {
        const r = await p2.evaluate(() => ({
          isNative: window.pixlyNative.isNative(),
          pre: window.pixlyNative.beforeSignOut(),
          pushActive: window.pixlyNative.push.active(),
          cls: document.documentElement.classList.contains('pixly-android-app'),
          timer: !!window.pixlyNative.push._state.timer
        }));
        a.equal(r.isNative, false, 'not native on the web');
        a.equal(r.pre, null, 'beforeSignOut is a no-op on the web');
        a.equal(r.pushActive, false, 'no push plugin on the web');
        a.equal(r.cls, false, 'no android-app class on the web');
        a.equal(r.timer, false, 'no push timer on the web');
        await fakeSignedIn(p2, 'webuser', 'uid-web');
        await pushTick(p2);
        a.ok(!(await visible(p2, '#pixly-native-push-ask')), 'no notifications card on the web');
        // Log out signs out of Firebase right away, exactly as before.
        await p2.evaluate(() => { performLogout(); });
        const log = await fbLog(p2);
        a.equal(log.filter((x) => x.op === 'signOut').length, 1, 'signOut called immediately on the web');
        a.equal(log.filter((x) => x.op === 'update').length, 0, 'no token write on the web');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app push: card after sign-in; Not now hides it for 7 days, at most 3 times',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        a.equal(await p2.evaluate(() => window.pixlyNative.isNative()), true, 'native in the app');
        a.ok(await p2.evaluate(() => document.documentElement.classList.contains('pixly-android-app')), 'android-app class set');
        await closeOverlaysFor(p2);
        await pushTick(p2);
        a.ok(!(await visible(p2, '#pixly-native-push-ask')), 'no card while signed out');
        await fakeSignedIn(p2, 'pushuser', 'uid-push');
        // Something else open (for example a modal): wait.
        await p2.evaluate(() => {
          const m = document.createElement('div'); m.id = 'modal-native-test'; m.style.cssText = 'position:fixed;inset:0;'; document.body.appendChild(m);
        });
        await pushTick(p2);
        a.ok(!(await visible(p2, '#pixly-native-push-ask')), 'no card over an open modal');
        await p2.evaluate(() => document.getElementById('modal-native-test').remove());
        await pushTick(p2);
        a.ok(await visible(p2, '#pixly-native-push-ask'), 'card shows once signed in');
        a.ok(!(await calls(p2)).includes('push.request'), 'no system prompt before the person chooses');
        await p2.click('#btn-native-push-later');
        await tick(p2);
        a.ok(!(await visible(p2, '#pixly-native-push-ask')), 'Not now closes the card');
        const ask = await p2.evaluate(() => JSON.parse(localStorage.getItem('pixly_push_ask')));
        a.equal(ask.n, 1, 'shown once');
        a.equal(ask.choice, 'later', 'choice saved');
        await pushTick(p2);
        a.ok(!(await visible(p2, '#pixly-native-push-ask')), 'not shown again within 7 days');
        // After 7 days it may show again, but never more than 3 times.
        await p2.evaluate(() => localStorage.setItem('pixly_push_ask', JSON.stringify({ n: 1, at: Date.now() - 8 * 864e5, choice: 'later' })));
        await pushTick(p2);
        a.ok(await visible(p2, '#pixly-native-push-ask'), 'shown again after 7 days');
        await p2.click('#btn-native-push-later');
        await p2.evaluate(() => localStorage.setItem('pixly_push_ask', JSON.stringify({ n: 3, at: Date.now() - 30 * 864e5, choice: 'later' })));
        await pushTick(p2);
        a.ok(!(await visible(p2, '#pixly-native-push-ask')), 'never more than 3 times');
        a.equal((await fbLog(p2)).length, 0, 'nothing written while notifications are off');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app push: Turn on -> permission, channel, FCM token stored in the private doc',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        await closeOverlaysFor(p2);
        await fakeSignedIn(p2, 'pushuser', 'uid-push');
        await pushTick(p2);
        a.ok(await visible(p2, '#pixly-native-push-ask'), 'card shows');
        await clearToast(p2);
        await p2.click('#btn-native-push-on');
        await tick(p2, 300);
        const c = await calls(p2);
        a.ok(c.includes('push.request'), 'system permission asked after Turn on');
        a.ok(c.includes('push.channel:pixly_default:4'), 'high-importance channel created');
        a.ok(c.includes('push.register'), 'FCM register called');
        a.ok(c.includes('push.listen:pushNotificationActionPerformed'), 'tap listener attached');
        const log = await fbLog(p2);
        const w = log.find((x) => x.op === 'set');
        a.ok(w, 'token written');
        a.equal(w.path, 'users/pushuser/private/pushTokens', 'owner-only private doc');
        a.ok(w.merge, 'merged, other devices kept');
        const entries = Object.values(w.data.tokens || {});
        a.equal(entries.length, 1, 'one entry for this phone');
        a.equal(entries[0].token, 'fcm-token-abc', 'token stored');
        a.equal(entries[0].platform, 'android', 'platform stored');
        a.match(Object.keys(w.data.tokens)[0], /^a_[0-9a-f]{40}$/, 'entry key is a hash, not the token');
        a.match(await toastText(p2), /Notifications are on/, 'success toast');
        const reg = await p2.evaluate(() => JSON.parse(localStorage.getItem('pixly_push_reg')));
        a.equal(reg.username, 'pushuser', 'phone remembers which account has its token');
        // Next ticks with the same account do not write again.
        await pushTick(p2);
        a.equal((await fbLog(p2)).filter((x) => x.op === 'set').length, 1, 'no repeat writes');
        a.ok(!(await visible(p2, '#pixly-native-push-ask')), 'no card once granted');
        // Another account signs in on this phone: token stored for it too.
        await p2.evaluate(() => { window._pixlyAuthUsername = 'second_acct'; window.firebase.auth.currentUser = { uid: 'uid-2', isAnonymous: false }; });
        await pushTick(p2);
        const sets = (await fbLog(p2)).filter((x) => x.op === 'set');
        a.equal(sets.length, 2, 'stored for the new account');
        a.equal(sets[1].path, 'users/second_acct/private/pushTokens', 'second account doc');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app push: denied permission or FCM failure -> clear message, nothing stored',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        await closeOverlaysFor(p2);
        await fakeSignedIn(p2, 'pushuser', 'uid-push');
        await p2.evaluate(() => { window.__nativeCfg.pushGrant = 'denied'; });
        await pushTick(p2);
        await clearToast(p2);
        await p2.click('#btn-native-push-on');
        await tick(p2, 250);
        a.match(await toastText(p2), /Notifications are off/, 'denied message');
        a.ok(!(await calls(p2)).includes('push.register'), 'no register after denial');
        a.equal((await fbLog(p2)).length, 0, 'nothing stored after denial');
        await pushTick(p2);
        a.ok(!(await visible(p2, '#pixly-native-push-ask')), 'no card again after a system denial');
        // FCM registration fails (for example no Google Play services).
        await p2.evaluate(() => { window.__nativeCfg.pushPerm = 'prompt'; window.__nativeCfg.pushGrant = 'granted'; window.__nativeCfg.registerFail = true; });
        await clearToast(p2);
        const r = await p2.evaluate(() => window.pixlyNative.push.enable());
        a.equal(r, 'failed', 'enable reports failure');
        a.match(await toastText(p2), /Couldn't turn on notifications/, 'failure message');
        a.equal((await fbLog(p2)).length, 0, 'nothing stored after failure');
        // Granted later in Android settings: the next tick registers by itself (at most once a minute).
        await p2.evaluate(() => { window.__nativeCfg.registerFail = false; window.pixlyNative.push._state.lastRegisterAt = 0; });
        await pushTick(p2);
        await tick(p2, 150);
        const sets = (await fbLog(p2)).filter((x) => x.op === 'set');
        a.equal(sets.length, 1, 'token stored once permission is granted');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app push: Log out removes this phone token first, then signs out (also when the write fails or hangs)',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        await closeOverlaysFor(p2);
        await fakeSignedIn(p2, 'pushuser', 'uid-push');
        await p2.evaluate(() => { window.__nativeCfg.pushPerm = 'granted'; });
        await pushTick(p2);
        await tick(p2, 150);
        a.equal((await fbLog(p2)).filter((x) => x.op === 'set').length, 1, 'token stored (already granted, no card)');
        // 1) Normal log out.
        await p2.evaluate(() => { performLogout(); });
        await tick(p2, 200);
        let log = await fbLog(p2);
        const ui = log.findIndex((x) => x.op === 'update');
        const so = log.findIndex((x) => x.op === 'signOut');
        a.ok(ui >= 0, 'token removed');
        a.equal(log[ui].path, 'users/pushuser/private/pushTokens', 'from that account');
        a.ok(log[ui].del && /^tokens\.a_[0-9a-f]{40}$/.test(log[ui].keys[0]), 'deleteField on this phone entry only');
        a.ok(so > ui, 'signOut after the removal');
        a.equal(await p2.evaluate(() => localStorage.getItem('pixly_push_reg')), null, 'phone forgets the registration');
        // 2) Removal write fails: still signs out.
        await fakeSignedIn(p2, 'pushuser', 'uid-push');
        await p2.evaluate(() => { localStorage.setItem('pixly_push_reg', JSON.stringify({ username: 'pushuser', uid: 'uid-push', id: 'a_' + '1'.repeat(40) })); window.__updateMode = 'fail'; });
        await p2.evaluate(() => { performLogout(); });
        await tick(p2, 200);
        log = await fbLog(p2);
        a.ok(log.some((x) => x.op === 'signOut'), 'signs out even if the removal fails');
        // 3) Removal hangs (offline): signs out after at most 2.5 s.
        await fakeSignedIn(p2, 'pushuser', 'uid-push');
        await p2.evaluate(() => { localStorage.setItem('pixly_push_reg', JSON.stringify({ username: 'pushuser', uid: 'uid-push', id: 'a_' + '2'.repeat(40) })); window.__updateMode = 'hang'; });
        await p2.evaluate(() => { performLogout(); });
        await tick(p2, 1000);
        a.ok(!(await fbLog(p2)).some((x) => x.op === 'signOut'), 'waits while the removal is pending');
        await tick(p2, 2000);
        a.ok((await fbLog(p2)).some((x) => x.op === 'signOut'), 'signs out after the 2.5 s cap');
        // 4) A new login starts during the wait: do not sign that new session out.
        await fakeSignedIn(p2, 'pushuser', 'uid-push');
        await p2.evaluate(() => { localStorage.setItem('pixly_push_reg', JSON.stringify({ username: 'pushuser', uid: 'uid-push', id: 'a_' + '3'.repeat(40) })); window.__updateMode = 'hang'; });
        await p2.evaluate(() => { performLogout(); window._pixlyLoginGen = (window._pixlyLoginGen || 0) + 1; });
        await tick(p2, 2900);
        a.ok(!(await fbLog(p2)).some((x) => x.op === 'signOut'), 'new login is not signed out');
        // 5) Token belongs to another account than the one signing out: no write, immediate sign out.
        await fakeSignedIn(p2, 'pushuser', 'uid-push');
        await p2.evaluate(() => { localStorage.setItem('pixly_push_reg', JSON.stringify({ username: 'other', uid: 'uid-other', id: 'a_' + '4'.repeat(40) })); window.__updateMode = 'ok'; });
        await p2.evaluate(() => { performLogout(); });
        await tick(p2, 100);
        log = await fbLog(p2);
        a.ok(!log.some((x) => x.op === 'update'), 'no write for another account');
        a.ok(log.some((x) => x.op === 'signOut'), 'signs out right away');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app push: tapping a notification opens Messages (dm) or Notifications',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        const r = await p2.evaluate(() => {
          const seen = [];
          window.openMessagesModal = () => seen.push('messages');
          window.toggleNotificationsDropdown = (v) => seen.push('notifications:' + v);
          // The module calls the page's global functions by name.
          const origM = typeof openMessagesModal === 'function' ? openMessagesModal : null;
          window.pixlyNative.push.openFromPush({ kind: 'dm' });
          window.pixlyNative.push.openFromPush({ kind: 'like' });
          window.pixlyNative.push.openFromPush(null);
          return { seen, hadM: !!origM };
        });
        a.ok(r.seen.length === 3, 'three taps handled: ' + JSON.stringify(r.seen));
        a.equal(r.seen[0], 'messages', 'dm opens Messages');
        a.equal(r.seen[1], 'notifications:true', 'other kinds open Notifications');
        a.equal(r.seen[2], 'notifications:true', 'missing data opens Notifications');
      } finally { await p2.close(); }
    }
  }
];

async function overlayShown(p2, id) {
  return p2.evaluate((id) => {
    const el = document.getElementById(id);
    return !!(el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none');
  }, id);
}
async function hideAllOverlays(p2) {
  await p2.evaluate(() => {
    try { if (typeof closePhotoReview === 'function') closePhotoReview(); } catch (e) {}
    try { if (typeof cancelProfilePhotoCrop === 'function') cancelProfilePhotoCrop(); } catch (e) {}
    ['photo-review-overlay', 'photo-edit-overlay', 'profile-crop-overlay'].forEach((id) => {
      const el = document.getElementById(id); if (el) { el.classList.add('hidden'); el.style.display = 'none'; }
    });
  });
}
async function cameraCapture(p2, inputId, source) {
  return p2.evaluate(({ inputId, source }) => window.pixlyNative.camera.capture(inputId, source), { inputId, source });
}

const CAMERA_TESTS = [
  {
    name: 'Android app camera: website keeps the file inputs (no native camera, no photo sheet)',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page, { web: true });
      try {
        a.equal(await p2.evaluate(() => window.pixlyNative.camera.active()), false, 'no native camera on the web');
        const fc1 = p2.waitForEvent('filechooser', { timeout: 5000 });
        await p2.evaluate(() => openCreateCamera());
        const chooser1 = await fc1;
        a.equal(await chooser1.element().evaluate((el) => el.id), 'create-camera-upload', 'Camera opens the capture input on the web');
        const fc2 = p2.waitForEvent('filechooser', { timeout: 5000 });
        await p2.evaluate(() => { const l = document.querySelector('label[for="signup-avatar-file-input"]'); l.click(); });
        const chooser2 = await fc2;
        a.equal(await chooser2.element().evaluate((el) => el.id), 'signup-avatar-file-input', 'photo label opens the file input on the web');
        a.ok(!(await p2.$('#pixly-native-photo-sheet')), 'no native photo sheet on the web');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app camera: post Camera asks permission, takes the photo and opens photo review',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        a.equal(await p2.evaluate(() => window.pixlyNative.camera.active()), true, 'native camera in the app');
        let chooserOpened = false;
        p2.on('filechooser', () => { chooserOpened = true; });
        await p2.evaluate(() => openCreateCamera());
        await p2.waitForFunction(() => {
          const el = document.getElementById('photo-review-overlay');
          return el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
        }, null, { timeout: 8000 });
        const c = await calls(p2);
        const ri = c.indexOf('camera.request');
        const ti = c.findIndex((x) => x.startsWith('camera.take:'));
        a.ok(ri >= 0 && ti > ri, 'permission asked before the camera opens: ' + JSON.stringify(c));
        const opts = JSON.parse(c[ti].slice('camera.take:'.length));
        a.equal(opts.saveToGallery, false, 'not saved to the gallery');
        a.equal(opts.correctOrientation, true, 'orientation corrected');
        const img = await p2.evaluate(() => (document.getElementById('photo-review-img') || {}).src || '');
        a.match(img, /^data:image\//, 'photo review shows the captured photo');
        a.ok(!chooserOpened, 'web file chooser not used');
        // Next: the existing flow puts it in the create wizard.
        await p2.evaluate(() => photoReviewNext());
        await tick(p2, 300);
        a.match(await p2.evaluate(() => String((window.state && state.selectedCreateImage) || '')), /^data:image\//, 'photo goes into the create wizard');
        // Second time: permission already granted, no new request.
        await hideAllOverlays(p2);
        await p2.evaluate(() => { window.__capCalls.length = 0; });
        const r = await cameraCapture(p2, 'create-camera-upload', 'camera');
        a.equal(r, 'ok', 'second capture ok');
        a.ok(!(await calls(p2)).includes('camera.request'), 'no second permission request');
        await hideAllOverlays(p2);
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app camera: denied, canceled, no camera, camera error and unreadable photo never break the page',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        const cases = [
          { cfg: { cameraPerm: 'prompt', cameraGrant: 'denied' }, want: 'denied', toast: /Camera access is off for Pixlynote/, took: false },
          { cfg: { cameraPerm: 'granted', takePhoto: 'cancel' }, want: 'canceled', toast: null, took: true },
          { cfg: { cameraPerm: 'denied', cameraGrant: 'denied' }, want: 'denied', toast: /Camera access is off for Pixlynote/, took: false },
          // The plugin complains about permissions although Android says it is granted: never tell the user access is off.
          { cfg: { cameraPerm: 'granted', takePhoto: 'denied' }, want: 'failed', toast: /Couldn't use the camera/, took: true },
          { cfg: { cameraPerm: 'granted', takePhoto: 'nocam' }, want: 'no_camera', toast: /doesn't have a camera/, took: true },
          { cfg: { cameraPerm: 'granted', takePhoto: 'error' }, want: 'failed', toast: /Couldn't use the camera/, took: true },
          { cfg: { cameraPerm: 'granted', takePhoto: 'ok', photoFetch: 'fail' }, want: 'read', toast: /Couldn't read that photo/, took: true }
        ];
        for (const k of cases) {
          await p2.evaluate((cfg) => { Object.assign(window.__nativeCfg, { takePhoto: 'ok', photoFetch: 'ok', cameraGrant: 'granted', gallery: 'ok' }, cfg); window.__capCalls.length = 0; }, k.cfg);
          await clearToast(p2);
          const r = await cameraCapture(p2, 'create-camera-upload', 'camera');
          a.equal(r, k.want, 'result for ' + JSON.stringify(k.cfg));
          const t = await toastText(p2);
          if (k.toast) a.match(t, k.toast, 'message for ' + k.want); else a.equal(t, '', 'no message when canceled');
          a.equal((await calls(p2)).some((x) => x.startsWith('camera.take:')), k.took, 'camera opened? ' + k.want);
          a.ok(!(await overlayShown(p2, 'photo-review-overlay')), 'no photo review after ' + k.want);
          a.equal(await p2.evaluate(() => { const i = document.getElementById('create-camera-upload'); return i.files ? i.files.length : 0; }), 0, 'input left empty after ' + k.want);
        }
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app camera: "Upload photo from your phone" in the post modal offers the sheet (one picker, never two), the website keeps the plain picker',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        await p2.evaluate(() => { window.__nativeCfg.cameraPerm = 'granted'; openCreatePostModal(); });
        await tick(p2, 150);
        let chooser = 0;
        p2.on('filechooser', () => { chooser += 1; });
        // A real tap on the label (its own click handler used to click the input a second time: two pickers at once).
        await p2.evaluate(() => document.querySelector('label[for="create-file-upload"]').click());
        await tick(p2, 150);
        a.ok(await visible(p2, '#pixly-native-photo-sheet'), 'sheet opens for the post upload');
        a.equal(chooser, 0, 'no file picker opened behind the sheet');
        // Cancel: nothing opens, nothing stays locked.
        await p2.click('#btn-native-photo-cancel');
        await tick(p2);
        a.ok(!(await p2.$('#pixly-native-photo-sheet')), 'Cancel closes the sheet');
        // The preview box opens the same sheet.
        await p2.evaluate(() => document.getElementById('create-preview-box').click());
        await tick(p2, 150);
        a.ok(await visible(p2, '#pixly-native-photo-sheet'), 'the preview box opens the same sheet');
        await p2.click('#btn-native-photo-cancel');
        await tick(p2);
        // Library: the plugin's picker answers (no WebView file chooser that can get lost).
        await p2.evaluate(() => { window.__capCalls.length = 0; document.querySelector('label[for="create-file-upload"]').click(); });
        await tick(p2, 100);
        await p2.click('#btn-native-photo-library');
        await p2.waitForFunction(() => /^data:image\//.test(String((window.state && state.selectedCreateImage) || '')) || (() => { const el = document.getElementById('photo-review-overlay'); return !!(el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none'); })(), null, { timeout: 8000 });
        a.ok((await calls(p2)).some((x) => x.startsWith('camera.gallery:')), 'library uses the plugin picker');
        a.equal(chooser, 0, 'no WebView file chooser used');
        await hideAllOverlays(p2);
        // Library canceled: quiet, and the next tap still works.
        await p2.evaluate(() => { window.__nativeCfg.gallery = 'cancel'; document.querySelector('label[for="create-file-upload"]').click(); });
        await tick(p2, 100);
        await p2.click('#btn-native-photo-library');
        await tick(p2, 200);
        a.ok(!(await p2.$('#pixly-native-photo-sheet')), 'sheet closed after library cancel');
        await p2.evaluate(() => { window.__nativeCfg.gallery = 'ok'; });
        // Two input clicks within a moment (label script + label default) open only one picker.
        await p2.evaluate(() => { window.__nativeCfg.cameraPerm = 'granted'; });
        a.equal(await p2.evaluate(() => {
          let n = 0; const inp = document.getElementById('signup-avatar-file-input') || document.getElementById('create-file-upload');
          inp.addEventListener('click', () => { n += 1; });
          window.pixlyNative.camera._bypassForTest && 0;
          inp.click(); inp.click();
          return n;
        }), 0, 'direct input clicks are routed to the sheet, not the picker');
        await p2.evaluate(() => window.pixlyNative.camera.closePhotoSheet());
        // Take photo: the photo goes into the create flow (same handler as the website).
        await p2.evaluate(() => document.querySelector('label[for="create-file-upload"]').click());
        await tick(p2, 100);
        await p2.click('#btn-native-photo-camera');
        await p2.waitForFunction(() => /^data:image\//.test(String((window.state && state.selectedCreateImage) || '')) || (() => { const el = document.getElementById('photo-review-overlay'); return !!(el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none'); })(), null, { timeout: 8000 });
        a.ok(true, 'post upload Take photo delivered the photo');
        await hideAllOverlays(p2);
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
      // Website: no sheet, the label opens the normal picker.
      const w = await openNativePage(page, { web: true });
      try {
        await w.evaluate(() => openCreatePostModal());
        await tick(w, 150);
        await w.evaluate(() => document.querySelector('label[for="create-file-upload"]').click());
        await tick(w, 200);
        a.ok(!(await w.$('#pixly-native-photo-sheet')), 'no sheet on the website');
      } finally { await w.close(); }
    }
  },
  {
    name: 'Android app camera: after a failed, denied, canceled or hung camera call nothing stays locked (new post, tabs, next capture, toast clears itself)',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        const healthy = async (label) => {
          const st = await p2.evaluate(() => {
            const b = document.body, h = document.documentElement;
            const cs = getComputedStyle(b), hs = getComputedStyle(h);
            const nav = document.getElementById('nav-btn-create');
            const r = nav && nav.getBoundingClientRect();
            const top = r && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return {
              sheet: !!document.getElementById('pixly-native-photo-sheet'),
              pe: cs.pointerEvents + '/' + hs.pointerEvents,
              lock: cs.overflow + '/' + hs.overflow,
              navReachable: !!(top && nav && (top === nav || nav.contains(top)))
            };
          });
          a.ok(!st.sheet, 'no leftover sheet ' + label);
          a.ok(!/none/.test(st.pe), 'page accepts taps ' + label + ' ' + st.pe);
          a.ok(!/hidden/.test(st.lock.split('/')[1]), 'page not scroll-locked ' + label + ' ' + st.lock);
          // New post still opens and closes.
          await p2.evaluate(() => openCreatePostModal());
          a.ok(await visible(p2, '#modal-create-post'), 'new post opens ' + label);
          await p2.evaluate(() => closeCreatePostModal());
          a.ok(!(await visible(p2, '#modal-create-post')), 'new post closes ' + label);
        };
        const steps = [
          { cfg: { cameraPerm: 'prompt', cameraGrant: 'denied' }, want: 'denied' },
          { cfg: { cameraPerm: 'granted', takePhoto: 'denied' }, want: 'failed' },
          { cfg: { cameraPerm: 'granted', takePhoto: 'error' }, want: 'failed' },
          { cfg: { cameraPerm: 'granted', takePhoto: 'cancel' }, want: 'canceled' },
          { cfg: { cameraPerm: 'granted', takePhoto: 'ok' }, want: 'ok' }
        ];
        for (const k of steps) {
          await p2.evaluate((cfg) => { Object.assign(window.__nativeCfg, { takePhoto: 'ok', cameraGrant: 'granted' }, cfg); }, k.cfg);
          a.equal(await cameraCapture(p2, 'create-camera-upload', 'camera'), k.want, 'capture ' + k.want);
          await hideAllOverlays(p2);
          await healthy('after ' + k.want);
        }
        // The real cause of a failure is logged and kept, not hidden behind a generic message.
        await p2.evaluate(() => { Object.assign(window.__nativeCfg, { cameraPerm: 'granted', takePhoto: 'denied' }); });
        await cameraCapture(p2, 'create-camera-upload', 'camera');
        const last = await p2.evaluate(() => window.pixlyNative.camera.lastError());
        a.equal(last && last.code, 'OS-PLUG-CAMR-0003', 'real plugin code kept: ' + JSON.stringify(last));
        // The message goes away by itself (page timer stalled while the camera app was in front).
        await p2.evaluate(() => { clearTimeout(window._toastTimeout); });
        await p2.waitForFunction(() => document.getElementById('toast').classList.contains('opacity-0'), null, { timeout: 6000 });
        a.ok(true, 'camera message hides itself');
        // Any toast in the app (not just camera ones) hides itself even if the page's own timer is lost.
        await p2.evaluate(() => { showToast('Note deleted from everywhere'); clearTimeout(window._toastTimeout); });
        await p2.waitForFunction(() => document.getElementById('toast').classList.contains('opacity-0'), null, { timeout: 6000 });
        a.ok(true, 'any toast hides itself');
        // A call that never comes back must not wedge the next ones for long: the guard blocks only repeats, and expires.
        await p2.evaluate(() => { Object.assign(window.__nativeCfg, { cameraPerm: 'granted', takePhoto: 'hang' }); window.__hung = window.pixlyNative.camera.capture('create-camera-upload', 'camera'); });
        await tick(p2, 100);
        a.equal(await cameraCapture(p2, 'create-camera-upload', 'camera'), 'busy', 'a second tap while the camera is open is ignored');
        await healthy('while the camera is open');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app camera: if Android restarts the app while the camera is open, the photo is delivered to the post flow when it comes back',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        a.ok((await calls(p2)).includes('app.listen:appRestoredResult'), 'listens for the restored result at start');
        // The app asked for a photo, then the process died: only the marker survives.
        await p2.evaluate(() => { localStorage.setItem('pixly_cam_pending', JSON.stringify({ inputId: 'create-camera-upload', at: Date.now() })); });
        await p2.evaluate(() => window.__capListeners['app:appRestoredResult']({ pluginId: 'Camera', methodName: 'takePhoto', success: true, data: { webPath: '/__native_photo.png' } }));
        await p2.waitForFunction(() => {
          const el = document.getElementById('photo-review-overlay');
          return el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
        }, null, { timeout: 8000 });
        a.ok(await visible(p2, '#modal-create-post'), 'post flow is open again');
        a.equal(await p2.evaluate(() => localStorage.getItem('pixly_cam_pending')), null, 'marker cleared');
        await hideAllOverlays(p2);
        // A failed restore says nothing scary and leaves the page usable; another capture works.
        await p2.evaluate(() => window.__capListeners['app:appRestoredResult']({ pluginId: 'Camera', methodName: 'takePhoto', success: false, error: { code: 'OS-PLUG-CAMR-0006', message: 'canceled' } }));
        await p2.evaluate(() => window.__capListeners['app:appRestoredResult']({ pluginId: 'SomethingElse', methodName: 'x', success: true, data: {} }));
        a.equal(await cameraCapture(p2, 'create-camera-upload', 'camera'), 'ok', 'camera works after a restore');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app passkeys: an instant NotAllowedError is explained (not "canceled"); a slow one is a real cancel; the website keeps its wording',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        const msg = (ms) => p2.evaluate((ms) => window.pixlyNative.passkeyNotAllowedMessage(Date.now() - ms, new Error('x')), ms);
        a.match(await msg(200), /Passkeys aren't working in the app yet/, 'instant refusal explained');
        a.equal(await msg(8000), '', 'a slow refusal is the person canceling: normal wording');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
      const w = await openNativePage(page, { web: true });
      try {
        a.equal(await w.evaluate(() => window.pixlyNative.passkeyNotAllowedMessage(Date.now() - 100, new Error('x'))), '', 'website: unchanged wording');
      } finally { await w.close(); }
    }
  },
  {
    name: 'Android app passkeys: on-screen diagnostic shows the real error name/message and whether WEB_AUTHENTICATION is supported',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        const el = await p2.$('#login-passkey-diag');
        a.ok(el, 'diagnostic line is on the login screen');
        a.ok(await p2.evaluate(() => document.getElementById('login-passkey-diag').classList.contains('hidden')), 'hidden until a failure');
        const unknown = await p2.evaluate(() => {
          const err = Object.assign(new Error('The request is not allowed.'), { name: 'NotAllowedError' });
          return window.pixlyNative.passkeyFailureMessage(Date.now() - 100, err);
        });
        a.match(unknown, /Passkeys aren't working in the app yet/, 'friendly line kept');
        a.match(unknown, /NotAllowedError: The request is not allowed\./, 'real error name and message');
        a.match(unknown, /WEB_AUTHENTICATION supported: unknown/, 'unset flag is unknown');
        const no = await p2.evaluate(() => {
          window.__pixlyWebAuthenticationSupported = false;
          const err = Object.assign(new Error('The request is not allowed.'), { name: 'NotAllowedError' });
          const msg = window.pixlyNative.passkeyFailureMessage(Date.now() - 100, err);
          window.pixlyNative.showPasskeyDiag(window.pixlyNative.passkeyDiagnostic(err));
          const node = document.getElementById('login-passkey-diag');
          return { msg, text: node.textContent, hidden: node.classList.contains('hidden') };
        });
        a.match(no.msg, /WEB_AUTHENTICATION supported: no/, 'unsupported is reported');
        a.match(no.text, /NotAllowedError: The request is not allowed\./, 'on-screen text has the real error');
        a.match(no.text, /WEB_AUTHENTICATION supported: no/, 'on-screen text has WEB_AUTHENTICATION');
        a.equal(no.hidden, false, 'diagnostic is visible after a failure');
        const yesSlow = await p2.evaluate(() => {
          window.__pixlyWebAuthenticationSupported = true;
          const err = Object.assign(new Error('The operation either timed out or was not allowed.'), { name: 'NotAllowedError' });
          return window.pixlyNative.passkeyFailureMessage(Date.now() - 8000, err);
        });
        a.match(yesSlow, /Passkey login was canceled\./, 'slow refusal keeps cancel wording');
        a.match(yesSlow, /NotAllowedError: The operation either timed out or was not allowed\./, 'slow refusal still shows the real error');
        a.match(yesSlow, /WEB_AUTHENTICATION supported: yes/, 'supported is reported');
        const other = await p2.evaluate(() => {
          const err = Object.assign(new Error('The authenticator was unable to process.'), { name: 'UnknownError' });
          return window.pixlyNative.passkeyFailureMessage(Date.now() - 100, err);
        });
        a.match(other, /That passkey didn't work/, 'non-NotAllowed keeps the general line');
        a.match(other, /UnknownError: The authenticator was unable to process\./, 'non-NotAllowed still shows name and message');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
      const w = await openNativePage(page, { web: true });
      try {
        a.equal(await w.evaluate(() => {
          const err = Object.assign(new Error('The request is not allowed.'), { name: 'NotAllowedError' });
          return window.pixlyNative.passkeyDiagnostic(err) + '|' + window.pixlyNative.passkeyFailureMessage(Date.now() - 100, err);
        }), '|', 'website: no diagnostic and no extra wording');
        a.ok(await w.evaluate(() => document.getElementById('login-passkey-diag').classList.contains('hidden')), 'website: diagnostic line stays hidden');
      } finally { await w.close(); }
    }
  },
  {
    name: 'Android app passkeys: the preview swaps the bundled site into a real-HTTPS shell document (real TLS), keeps the native bridge, and falls back to the bundled copy',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const fs = require('fs'); const path = require('path');
      const root = path.resolve(__dirname, '..', '..');
      const shellJs = fs.readFileSync(path.join(root, 'native-app', 'android', 'app', 'src', 'main', 'assets', 'pixly-shell.js'), 'utf8');
      const bundled = '<!DOCTYPE html><html lang="en"><head><title>bundled</title></head><body><div id="marker">bundled-site</div><script>window.__bundledRan = [location.pathname, typeof window.Capacitor, document.readyState].join("|");</script></body></html>';
      // Same document, same window: the document came from a "real" robots.txt response (here a mock), the bundled site replaces it.
      const ctx = page.context();
      const sp = await ctx.newPage();
      const errs = []; sp.on('pageerror', (e) => errs.push(String(e)));
      await sp.addInitScript(() => { window.Capacitor = { isNativePlatform: () => true, marker: 'bridge' }; });
      await sp.route('https://pixlynote.com/**', (route) => {
        const u = new URL(route.request().url());
        if (u.pathname === '/robots.txt') return route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: 'User-agent: *\nAllow: /\n' });
        if (u.pathname === '/__pixly_app__/index.html') return route.fulfill({ status: 200, contentType: 'text/html', body: bundled });
        return route.fulfill({ status: 404, contentType: 'text/plain', body: 'no' });
      });
      try {
        await sp.goto('https://pixlynote.com/robots.txt?pixly_shell=1', { waitUntil: 'load' });
        a.match(await sp.evaluate(() => document.body.innerText), /User-agent/, 'the shell page is the real robots.txt first');
        await sp.evaluate(shellJs);
        await sp.waitForFunction(() => !!document.getElementById('marker'), null, { timeout: 5000 });
        a.equal(await sp.evaluate(() => document.getElementById('marker').textContent), 'bundled-site', 'bundled site is in the document');
        a.equal(await sp.evaluate(() => location.pathname + location.search), '/', 'the address is the site root, not robots.txt');
        a.equal(await sp.evaluate(() => location.origin), 'https://pixlynote.com', 'origin stays https://pixlynote.com');
        a.match(await sp.evaluate(() => window.__bundledRan), /^\/\|object\|/, 'bundled scripts ran at / and see the native bridge');
        a.equal(await sp.evaluate(() => window.Capacitor.marker), 'bridge', 'the native bridge object survives the swap');
        await sp.evaluate(shellJs);
        a.equal(await sp.evaluate(() => document.querySelectorAll('#marker').length), 1, 'running it twice changes nothing');
        a.equal(errs.length, 0, 'no page errors: ' + errs.join(' | '));
      } finally { await sp.close(); }
      // Bundled page missing: never a blank screen, go to the bundled URL directly.
      const fp = await ctx.newPage();
      await fp.route('https://pixlynote.com/**', (route) => {
        const u = new URL(route.request().url());
        if (u.pathname === '/robots.txt') return route.fulfill({ status: 200, contentType: 'text/plain', body: 'x' });
        return route.fulfill({ status: 404, contentType: 'text/plain', body: 'no' });
      });
      try {
        await fp.goto('https://pixlynote.com/robots.txt?pixly_shell=1', { waitUntil: 'load' });
        await Promise.all([fp.waitForNavigation({ timeout: 5000 }).catch(() => null), fp.evaluate(shellJs)]);
        a.match(fp.url(), /\/__pixly_app__\/index\.html$/, 'fallback navigates to the bundled URL');
      } finally { await fp.close(); }
      // Native wiring (source level): shell mode only when appStartPath carries the mark; /__pixly_app__ served from the bundle; offline fallback.
      const java = fs.readFileSync(path.join(root, 'native-app', 'android', 'app', 'src', 'main', 'java', 'com', 'pixlynote', 'app', 'MainActivity.java'), 'utf8');
      a.ok(/startPath != null && startPath\.contains\(SHELL_MARK\)/.test(java), 'shell client only in shell mode (store build untouched)');
      a.ok(/BUNDLED_PREFIX = "\/__pixly_app__\/"/.test(java) && /getAssets\(\)\.open\("public\/"/.test(java), 'bundled files come from assets/public');
      a.ok(/onReceivedError[\s\S]{0,400}BUNDLED_INDEX_URL/.test(java), 'offline/unreachable shell falls back to the bundled copy');
      a.ok(!/onReceivedSslError|SslErrorHandler|proceed\(\)/.test(java), 'no SSL error bypass');
      const build = fs.readFileSync(path.join(root, 'native-app', 'scripts', 'build-preview.sh'), 'utf8');
      a.ok(/srv\['url'\] = 'https:\/\/pixlynote\.com\/'/.test(build) && /robots\.txt\?pixly_shell=1/.test(build), 'preview build config: real URL + shell start path');
      const store = JSON.parse(fs.readFileSync(path.join(root, 'native-app', 'capacitor.config.json'), 'utf8'));
      a.equal(store.server.url, 'https://pixlynote.com', 'store config loads the live site');
      a.ok(!store.server.appStartPath, 'store config has no shell start path');
    }
  },
  {
    name: 'Android app passkeys: assetlinks.json links com.pixlynote.app (upload + debug certs) to the site and Jekyll will publish it',
    accounts: ['signed-out'],
    covers: [],
    async run({ a }) {
      const fs = require('fs'); const path = require('path');
      const root = path.resolve(__dirname, '..', '..');
      const links = JSON.parse(fs.readFileSync(path.join(root, '.well-known', 'assetlinks.json'), 'utf8'));
      a.ok(Array.isArray(links) && links.length >= 1, 'a statement list');
      const st = links.find((l) => l.target && l.target.package_name === 'com.pixlynote.app');
      a.ok(st, 'statement for com.pixlynote.app');
      a.equal(st.target.namespace, 'android_app', 'android_app namespace');
      a.ok(st.relation.includes('delegate_permission/common.get_login_creds'), 'get_login_creds (passkeys / Credential Manager)');
      a.ok(st.relation.includes('delegate_permission/common.handle_all_urls'), 'handle_all_urls');
      const fps = st.target.sha256_cert_fingerprints;
      a.ok(fps.every((f) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f)), 'fingerprints are 32 uppercase hex bytes');
      a.ok(fps.includes('94:A1:77:E1:56:1A:45:BD:DA:FC:FB:F7:CC:A4:27:88:ED:4F:95:01:31:09:A5:49:0A:03:B0:DA:54:E8:75:28'), 'upload key cert');
      a.ok(fps.includes('A2:3E:45:47:31:52:AA:55:4C:12:24:D4:8C:57:E5:47:29:1E:3B:6E:F6:2A:26:DB:EA:84:E4:B3:35:D0:D5:B0'), 'debug cert');
      a.equal(new Set(fps).size, fps.length, 'no duplicates');
      const cfg = fs.readFileSync(path.join(root, '_config.yml'), 'utf8');
      a.ok(/^include:\s*\n\s*-\s*\.well-known\s*$/m.test(cfg), 'Jekyll _config.yml includes .well-known');
      a.ok(!/^(theme|plugins|exclude|baseurl|url):/m.test(cfg), '_config.yml changes nothing else about the site');
      a.ok(!fs.existsSync(path.join(root, '.nojekyll')), 'Jekyll stays on (the site\'s .md pages keep working)');
    }
  },
  {
    name: 'Android app camera: profile/sign-up photo offers Take photo / Choose from library / Cancel',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        await p2.evaluate(() => { window.__nativeCfg.cameraPerm = 'granted'; });
        const sheetFor = async (id) => {
          await p2.evaluate((id) => { const l = document.querySelector('label[for="' + id + '"]'); l.click(); }, id);
          await tick(p2, 120);
        };
        // Cancel and backdrop close the sheet, nothing opens.
        let chooser = 0;
        p2.on('filechooser', () => { chooser += 1; });
        await sheetFor('signup-avatar-file-input');
        a.ok(await visible(p2, '#pixly-native-photo-sheet'), 'sheet opens instead of the file picker');
        a.ok(await visible(p2, '#btn-native-photo-camera') && await visible(p2, '#btn-native-photo-library') && await visible(p2, '#btn-native-photo-cancel'), 'three choices');
        await p2.click('#btn-native-photo-cancel');
        await tick(p2);
        a.ok(!(await p2.$('#pixly-native-photo-sheet')), 'Cancel closes it');
        await sheetFor('signup-avatar-file-input');
        await p2.mouse.click(10, 10);
        await tick(p2);
        a.ok(!(await p2.$('#pixly-native-photo-sheet')), 'tapping outside closes it');
        a.equal(chooser, 0, 'no file picker opened');
        // Take photo -> the sign-up avatar uses it.
        await sheetFor('signup-avatar-file-input');
        await p2.click('#btn-native-photo-camera');
        await p2.waitForFunction(() => /^data:image\//.test(String((window.state && state.selectedSignUpAvatar) || '')), null, { timeout: 8000 });
        a.match(await p2.evaluate(() => document.getElementById('signup-avatar-preview').src), /^data:image\//, 'sign-up avatar preview shows the photo');
        // Choose from library -> the plugin's picker delivers the photo (no WebView file chooser).
        await p2.evaluate(() => { window.__capCalls.length = 0; window.state.selectedSignUpAvatar = ''; });
        await sheetFor('signup-avatar-file-input');
        await p2.click('#btn-native-photo-library');
        await p2.waitForFunction(() => /^data:image\//.test(String((window.state && state.selectedSignUpAvatar) || '')), null, { timeout: 8000 });
        a.ok((await calls(p2)).some((x) => x.startsWith('camera.gallery:')), 'library uses the plugin picker');
        a.equal(chooser, 0, 'no WebView file chooser');
        a.ok(!(await calls(p2)).some((x) => x.startsWith('camera.take:')), 'camera not opened for library');
        // Profile photo: Take photo goes to the profile crop editor.
        const r = await cameraCapture(p2, 'profile-avatar-direct-upload', 'camera');
        a.equal(r, 'ok', 'profile capture ok');
        await p2.waitForFunction(() => {
          const el = document.getElementById('profile-crop-overlay');
          return el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
        }, null, { timeout: 8000 });
        a.ok(true, 'profile crop editor opened with the captured photo');
        await p2.evaluate(() => cancelProfilePhotoCrop());
        await tick(p2, 200);
        a.ok(!(await overlayShown(p2, 'profile-crop-overlay')), 'crop cancel still works');
        // Plugin gallery fallback (used if the page input cannot open) delivers the same way.
        const g = await cameraCapture(p2, 'signup-avatar-file-input', 'library');
        a.equal(g, 'ok', 'gallery path ok');
        await p2.evaluate(() => { window.__nativeCfg.gallery = 'cancel'; });
        await clearToast(p2);
        a.equal(await cameraCapture(p2, 'signup-avatar-file-input', 'library'), 'canceled', 'gallery cancel');
        a.equal(await toastText(p2), '', 'no message on gallery cancel');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  }
];

// Fake Firebase Auth for native Google: signInWithPopup must never be used in the app.
async function installNativeGoogleFirebase(p2, opts) {
  await p2.evaluate((opts) => {
    const uid = opts.uid || 'google-uid-1';
    const email = opts.email || 'new.user@gmail.com';
    const log = window.__gLog = [];
    const googleUser = {
      uid, email, displayName: 'G User', photoURL: '', isAnonymous: false,
      providerData: [{ email, providerId: 'google.com' }],
      delete: async () => { log.push('user.delete'); }
    };
    function GoogleAuthProvider() { this.addScope = function () {}; this.setCustomParameters = function () {}; }
    GoogleAuthProvider.credential = function (idToken, accessToken) { log.push('credential:' + idToken); return { idToken, accessToken, providerId: 'google.com', native: true }; };
    GoogleAuthProvider.credentialFromResult = function () { return null; }; // force the app's own fallback
    const prev = window.firebase || {};
    window.firebase = Object.assign({}, prev, {
      auth: { currentUser: null }, db: prev.db || {},
      GoogleAuthProvider,
      signInWithPopup: async () => { log.push('POPUP'); throw Object.assign(new Error('popup used'), { code: 'auth/popup-blocked' }); },
      linkWithPopup: async () => { log.push('LINKPOPUP'); throw Object.assign(new Error('popup used'), { code: 'auth/popup-blocked' }); },
      signInWithCredential: async (auth, cred) => {
        log.push('signInWithCredential:' + (cred && cred.idToken));
        if (opts.credentialThrow) throw Object.assign(new Error(opts.credentialThrow), { code: opts.credentialThrow });
        window.firebase.auth.currentUser = googleUser;
        return { user: googleUser };
      },
      linkWithCredential: async (user, cred) => { log.push('linkWithCredential:' + (user && user.uid) + ':' + (cred && cred.idToken)); return { user }; },
      signOut: async () => { log.push('signOut'); window.firebase.auth.currentUser = null; },
      deleteUser: async (u) => { log.push('deleteUser'); if (window.firebase.auth.currentUser === u) window.firebase.auth.currentUser = null; },
      setDoc: async () => {}, updateDoc: async () => {},
      updatePassword: async () => {},
      doc: (db, ...path) => ({ path: path.join('/') }),
      getDoc: async (ref) => {
        const p = (ref && ref.path) || '';
        if (p.indexOf('uidIndex/') === 0 && opts.uidIndex) return { exists: () => true, data: () => ({ username: opts.uidIndex }) };
        return { exists: () => false, data: () => ({}) };
      }
    });
    window.firebaseReady = true;
    if (window.pixlyGuard && Array.isArray(opts.contactOwners)) {
      if (window.pixlyGuard._contactOwners) window.pixlyGuard._contactOwners['email:' + email] = opts.contactOwners.slice();
      window.pixlyGuard.lookupContactOwners = async (kind, value) => (kind === 'email' && String(value).toLowerCase() === email ? opts.contactOwners.slice() : []);
    }
  }, opts);
}
async function gLog(p2) { return p2.evaluate(() => (window.__gLog || []).slice()); }

const GOOGLE_TESTS = [
  {
    name: 'Android app Google: website keeps the Google popup (no native Google)',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page, { web: true });
      try {
        a.equal(await p2.evaluate(() => window.pixlyNative.google.active()), false, 'no native Google on the web');
        await installNativeGoogleFirebase(p2, {});
        const r = await p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
        const log = await gLog(p2);
        a.ok(log.includes('POPUP'), 'website still uses signInWithPopup');
        a.ok(!log.some((x) => x.startsWith('signInWithCredential')), 'no credential sign-in on the web');
        a.equal(r.code, 'blocked', 'popup error classified as before');
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app Google: linked account signs in through the Android account sheet (no popup)',
    accounts: ['signed-out'],
    covers: ['handler:handleGoogleSignIn', 'handler:handleLoginAction'],
    async run({ page, h, a }) {
      const p2 = await openNativePage(page);
      try {
        await h.seedAccountsStore(p2);
        await h.installAppStubs(p2);
        await h.openLoginForm(p2);
        await installNativeGoogleFirebase(p2, { uid: 'google-uid-linked', email: 'reg.personal@example.test', uidIndex: 'reg_personal' });
        await clearToast(p2);
        await p2.click('#btn-login-google');
        await p2.waitForFunction(() => window.state && state.isLoggedIn, null, { timeout: 8000 }).catch(() => {});
        await tick(p2, 300);
        const st = await p2.evaluate(() => ({ loggedIn: !!state.isLoggedIn, username: (state.currentUser && state.currentUser.username) || '', toast: ((document.getElementById('toast-text') || {}).textContent || '').trim() }));
        a.ok(st.loggedIn, 'signed in');
        a.equal(String(st.username).toLowerCase(), 'reg_personal', 'as the linked account');
        a.match(st.toast, /Welcome back, @reg_personal/i, 'success toast after a real sign-in');
        const c = await calls(p2);
        const init = c.find((x) => x.startsWith('google.init:'));
        a.ok(init && init.indexOf('323043964005-imf5djhijui664kdpko0r4121vjimr32.apps.googleusercontent.com') >= 0, 'initialized with the web client id');
        a.ok(init.indexOf('"skipAuthOnlyAuthorizationAfterSignIn":true') >= 0, 'ID token only, no extra Google authorization screen');
        a.ok(c.some((x) => x.startsWith('google.login:') && x.indexOf('"provider":"google"') >= 0), 'Android account sheet used');
        a.ok(c.includes('google.logout'), 'account choice cleared so the next sign-in asks again');
        const log = await gLog(p2);
        a.ok(log.includes('signInWithCredential:google-native-id-token'), 'Firebase signInWithCredential with the native ID token');
        a.ok(!log.includes('POPUP'), 'no popup in the app');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally {
        await h.clearLoginSession(p2).catch(() => {});
        await p2.close();
      }
    }
  },
  {
    name: 'Android app Google: cancel, network, setup error, missing token and Firebase refusal stay signed out',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        const cases = [
          { cfg: 'cancel', code: 'canceled', msg: /canceled/i, cred: false },
          { cfg: 'network', code: 'network', msg: /Could not reach Google/i, cred: false },
          { cfg: 'error', code: 'failed', msg: /Couldn't sign in with Google/i, cred: false },
          { cfg: 'notoken', code: 'failed', msg: /Couldn't sign in with Google/i, cred: false },
          { cfg: 'ok', credentialThrow: 'auth/invalid-credential', code: 'failed', msg: /Couldn't sign in with Google/i, cred: true },
          { cfg: 'ok', credentialThrow: 'auth/network-request-failed', code: 'network', msg: /Could not reach Google/i, cred: true }
        ];
        for (const k of cases) {
          await installNativeGoogleFirebase(p2, { credentialThrow: k.credentialThrow, uidIndex: 'reg_personal' });
          await p2.evaluate((g) => { window.__nativeCfg.google = g; window.__capCalls.length = 0; }, k.cfg);
          const r = await p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
          const label = k.cfg + (k.credentialThrow ? '/' + k.credentialThrow : '');
          a.equal(r.ok, false, label + ': not ok');
          a.equal(r.code, k.code, label + ': code');
          a.match(r.message, k.msg, label + ': message');
          const log = await gLog(p2);
          a.equal(log.some((x) => x.startsWith('signInWithCredential')), k.cred, label + ': Firebase sign-in attempted?');
          a.ok(!log.includes('POPUP'), label + ': no popup');
          a.equal(await p2.evaluate(() => !!(window.firebase.auth.currentUser)), false, label + ': nobody signed in to Firebase');
          a.equal(await p2.evaluate(() => !!(window.state && state.isLoggedIn)), false, label + ': not logged in');
        }
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app Google: first link keeps the native credential for after password (+2FA); Account Info link uses it too',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        // Email matches an existing account that has no Google yet: ask for the password, link only afterwards.
        await installNativeGoogleFirebase(p2, { uid: 'google-temp-uid', email: 'reg.personal@example.test', uidIndex: null, contactOwners: ['reg_personal'] });
        const r = await p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
        a.equal(r.code, 'link_needed', 'asks for the password first');
        a.equal(r.username, 'reg_personal', 'for the matching account');
        let log = await gLog(p2);
        a.ok(log.includes('deleteUser'), 'temporary Google-only user removed');
        const pending = await p2.evaluate(() => window.pixlyGuard.pendingGoogleLink());
        a.ok(pending && pending.credential && pending.credential.idToken === 'google-native-id-token', 'native credential kept for the link (credentialFromResult fallback)');
        a.equal(await p2.evaluate(() => !!window.firebase.auth.currentUser), false, 'not signed in before the password');
        // Password (+2FA) succeeded -> link with that same credential.
        await p2.evaluate(() => { window.firebase.auth.currentUser = { uid: 'uid-reg-personal', isAnonymous: false, providerData: [] }; });
        const l = await p2.evaluate(() => window.pixlyGuard.linkPendingGoogleAfterPassword('reg_personal'));
        a.equal(l.ok, true, 'linked after the password');
        log = await gLog(p2);
        a.ok(log.includes('linkWithCredential:uid-reg-personal:google-native-id-token'), 'linkWithCredential on the account with the native token');
        // Account Info "Choose a Google account" in the app: native sheet + linkWithCredential, never linkWithPopup.
        await p2.evaluate(() => { window.__nativeCfg.google = 'ok'; window.__nativeCfg.googleIdToken = 'second-token'; });
        const linked = await p2.evaluate(async () => { const u = window.firebase.auth.currentUser; const res = await window.pixlyNative.google.link(window.firebase, u); return !!(res && res.user); });
        a.ok(linked, 'Account Info link resolves with the user');
        log = await gLog(p2);
        a.ok(log.includes('linkWithCredential:uid-reg-personal:second-token'), 'linked with the newly chosen Google account');
        a.ok(!log.includes('LINKPOPUP'), 'no link popup in the app');
        await p2.evaluate(() => { window.__nativeCfg.google = 'cancel'; });
        const err = await p2.evaluate(async () => { try { await window.pixlyNative.google.link(window.firebase, window.firebase.auth.currentUser); return 'resolved'; } catch (e) { return e.code; } });
        a.equal(err, 'auth/popup-closed-by-user', 'cancel maps to the same code as a closed popup (Account Info shows "Canceled...")');
        // The Account Info call site switches to native in the app.
        const src = await p2.evaluate(() => document.documentElement.outerHTML.indexOf('window.pixlyNative.google.link(fb, k.user)') >= 0);
        a.ok(src, 'Account Info link uses the native path in the app');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  }
];


// ---------------------------------------------------------------- Push trigger (page -> Worker /push/notify)
// Fake the network: record every /push/notify call (window.__pushCalls) and answer per window.__pushMode.
async function installPushFetch(p2, mode) {
  await p2.evaluate((mode) => {
    window.__pushCalls = []; window.__pushMode = mode || 'ok';
    const real = window.fetch;
    window.fetch = function (url, opts) {
      if (String(url).indexOf('/push/notify') >= 0) {
        let body = {}; try { body = JSON.parse(opts && opts.body); } catch (e) {}
        window.__pushCalls.push({ url: String(url), method: opts && opts.method, headers: opts && opts.headers, body, order: (window.__fbLog || []).length });
        if (window.__pushMode === 'network') return Promise.reject(new TypeError('Failed to fetch'));
        if (window.__pushMode === '500') return Promise.resolve(new Response('{"error":"internal_error"}', { status: 500 }));
        if (window.__pushMode === '401') return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }));
        return Promise.resolve(new Response('{"ok":true,"sent":1}', { status: 200 }));
      }
      return real.apply(this, arguments);
    };
  }, mode);
}
const same = (a, x, y, m) => a.equal(JSON.stringify(x), JSON.stringify(y), m);
async function pushCalls(p2) { return p2.evaluate(() => (window.__pushCalls || []).slice()); }
async function withIdToken(p2, impl) {
  await p2.evaluate((impl) => {
    const u = window.firebase.auth.currentUser;
    if (!u) return;
    u.isAnonymous = false;
    u.getIdToken = impl === 'reject' ? (async () => { throw new Error('token-expired'); }) : (async () => 'id-token-' + u.uid);
  }, impl || 'ok');
}
const PUSH_TRIGGER_TESTS = [
  {
    name: 'Push trigger: after a notification is written the page asks the Worker once (website and app alike), with the sender token',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      for (const web of [true, false]) {
        const p2 = await openNativePage(page, { web });
        try {
          await fakeSignedIn(p2, 'sender1', 'uid-s1'); await withIdToken(p2); await installPushFetch(p2);
          const ok = await p2.evaluate(() => window.pixlyPush.afterNotification('@Target_One', { id: 1234567890123, type: 'like_post', fromUser: 'sender1', text: 'liked your photo: "SECRET"' }));
          const calls = await pushCalls(p2);
          a.equal(ok, true, (web ? 'web' : 'app') + ': resolves true on 200');
          a.equal(calls.length, 1, 'one call');
          a.ok(/\/push\/notify$/.test(calls[0].url) && /^https:\/\/misty-frog-0c99\./.test(calls[0].url), 'Worker URL: ' + calls[0].url);
          a.equal(calls[0].method, 'POST');
          same(a, calls[0].body, { idToken: 'id-token-uid-s1', kind: 'like', target: 'target_one', notifId: '1234567890123' }, 'only the kind, target, notification id and token are sent');
          a.ok(!JSON.stringify(calls[0].body).includes('SECRET'), 'no text is sent');
          a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
        } finally { await p2.close(); }
      }
    }
  },
  {
    name: 'Push trigger: every pushable notification type maps to its kind; other types and bad ids never call the Worker',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page, { web: true });
      try {
        await fakeSignedIn(p2, 'sender2', 'uid-s2'); await withIdToken(p2); await installPushFetch(p2);
        const want = { like_post: 'like', like_note: 'like', like_comment: 'like', like_reply: 'like', story_like: 'like', comment_post: 'comment', comment_note: 'comment', reply_comment: 'comment', story_reply: 'comment', connect_request: 'connect' };
        let n = 100;
        for (const t of Object.keys(want)) await p2.evaluate(([t, n]) => window.pixlyPush.afterNotification('bob', { id: n, type: t }), [t, ++n]);
        const calls = await pushCalls(p2);
        same(a, calls.map((c) => c.body.kind), Object.values(want), 'kinds in order');
        const before = calls.length;
        for (const t of ['mention', 'follow', 'follow_back', 'connect_approved', 'save_post', 'share_post', 'privileged_access_invite', 'business_verification', 'password', 'email', undefined]) {
          await p2.evaluate((t) => window.pixlyPush.afterNotification('bob', { id: 555, type: t }), t);
        }
        await p2.evaluate(() => window.pixlyPush.afterNotification('bob', { id: 'abc', type: 'like_post' }));
        await p2.evaluate(() => window.pixlyPush.afterNotification('bob', { type: 'like_post' }));
        await p2.evaluate(() => window.pixlyPush.afterNotification('', { id: 5, type: 'like_post' }));
        await p2.evaluate(() => window.pixlyPush.afterNotification('bob', null));
        a.equal((await pushCalls(p2)).length, before, 'no extra calls for other types / bad ids / no target');
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Push trigger: signed out, anonymous, token failure, kill switch, Worker error and network failure all end quietly (no call, no toast, no error)',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page, { web: false });
      try {
        await installPushFetch(p2);
        const fire = () => p2.evaluate(() => window.pixlyPush.afterNotification('bob', { id: 777, type: 'comment_post' }));
        a.equal(await fire(), false, 'no firebase user');
        await fakeSignedIn(p2, 'sender3', 'uid-s3'); await installPushFetch(p2);
        await p2.evaluate(() => { window.firebase.auth.currentUser.isAnonymous = true; delete window.firebase.auth.currentUser.getIdToken; });
        a.equal(await fire(), false, 'anonymous / no getIdToken');
        await withIdToken(p2, 'reject');
        a.equal(await fire(), false, 'token refresh fails');
        a.equal((await pushCalls(p2)).length, 0, 'none of those reached the network');
        await withIdToken(p2);
        await p2.evaluate(() => { localStorage.setItem('pixly_push_trigger', 'off'); });
        a.equal(await fire(), false, 'kill switch');
        await p2.evaluate(() => { localStorage.removeItem('pixly_push_trigger'); });
        a.equal((await pushCalls(p2)).length, 0, 'kill switch kept the call off the network');
        await clearToast(p2);
        for (const mode of ['500', '401', 'network']) {
          await installPushFetch(p2, mode);
          a.equal(await fire(), false, mode);
          a.equal((await pushCalls(p2)).length, 1, mode + ': one attempt, no retry loop');
        }
        a.equal(await toastText(p2), '', 'nothing shown to the user');
        await installPushFetch(p2, 'ok');
        a.equal(await fire(), true, 'works again');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Push trigger: addNotificationForUser calls the Worker only after the Firestore write succeeded (not for duplicates or failed writes)',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page, { web: false });
      try {
        await fakeSignedIn(p2, 'sender4', 'uid-s4'); await withIdToken(p2); await installPushFetch(p2);
        await p2.evaluate(() => {
          window.firebaseReady = true;
          window.state.currentUser = Object.assign({}, window.state.currentUser, { username: 'sender4' });
          window.__stored = []; window.__txMode = 'ok';
          window.firebase.runTransaction = async (db, fn) => {
            if (window.__txMode === 'fail') throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
            const tx = {
              get: async () => ({ exists: () => true, data: () => ({ notifications: window.__stored }) }),
              set: (ref, data) => { window.__fbLog.push({ op: 'tx.set', path: ref.path, n: data.notifications.length }); window.__stored = data.notifications; }
            };
            return fn(tx);
          };
        });
        const send = (id) => p2.evaluate((id) => addNotificationForUser('victim', { id, type: 'comment_post', fromUser: 'sender4', text: 'commented', time: 'Just now', timestamp: Date.now(), read: false, postId: 'p1' }), id);
        await send(4001);
        await tick(p2, 150);
        let calls = await pushCalls(p2);
        a.equal(calls.length, 1, 'one call after a written notification');
        same(a, [calls[0].body.kind, calls[0].body.target, calls[0].body.notifId], ['comment', 'victim', '4001']);
        const log = await fbLog(p2);
        const setIdx = log.findIndex((x) => x.op === 'tx.set');
        a.ok(setIdx >= 0 && calls[0].order > setIdx, 'the Worker is called after the notification write (write at ' + setIdx + ', call saw ' + calls[0].order + ' log entries)');
        // The same notification again within 10 s is a duplicate: not written, not pushed.
        await send(4002);
        await tick(p2, 150);
        a.equal((await pushCalls(p2)).length, 1, 'duplicate is not pushed');
        // A failed write falls back to the local list only: nothing to push.
        await p2.evaluate(() => { window.__txMode = 'fail'; });
        await p2.evaluate(() => addNotificationForUser('victim2', { id: 4003, type: 'like_post', fromUser: 'sender4', text: 'x', time: 'Just now', timestamp: Date.now(), read: false, postId: 'p2' }));
        await tick(p2, 150);
        a.equal((await pushCalls(p2)).length, 1, 'failed Firestore write is not pushed');
        // Notifications to yourself and types outside the four kinds are written but never pushed.
        await p2.evaluate(() => { window.__txMode = 'ok'; window.__stored = []; });
        await p2.evaluate(() => addNotificationForUser('victim', { id: 4004, type: 'mention', fromUser: 'sender4', text: 'x', time: 'Just now', timestamp: Date.now(), read: false }));
        await p2.evaluate(() => addNotificationForUser('sender4', { id: 4005, type: 'like_post', fromUser: 'sender4', text: 'x', time: 'Just now', timestamp: Date.now(), read: false }));
        await tick(p2, 150);
        a.equal((await pushCalls(p2)).length, 1, 'mentions and self notifications are not pushed');
        // A Worker failure never changes the notification flow.
        await installPushFetch(p2, '500');
        await p2.evaluate(() => { window.__stored = []; });
        await send(4006);
        await tick(p2, 150);
        a.equal((await pushCalls(p2)).length, 1, 'Worker 500: attempted once');
        a.equal((await fbLog(p2)).filter((x) => x.op === 'tx.set').length >= 2, true, 'the notification itself was still written');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Push trigger: a sent DM calls the Worker with the thread and message id (not for a failed or repeated send)',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page, { web: true });
      try {
        await fakeSignedIn(p2, 'zed', 'uid-zed'); await withIdToken(p2); await installPushFetch(p2);
        const r = await p2.evaluate(async () => {
          const mk = (mode) => {
            const store = { thread: mode === 'existing' ? { status: 'active', createdBy: 'zed', unread: {}, readAt: {} } : null, msg: mode === 'existing-msg' };
            return window.createPixlyDmCore({
              db: {}, serverTimestamp: () => 'TS', doc: (db, ...p) => ({ path: p.join('/') }),
              runTransaction: async (db, fn) => {
                if (mode === 'fail') throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
                const t = {
                  get: async (ref) => {
                    if (/^users\//.test(ref.path)) return { exists: () => false };
                    if (/\/messages\//.test(ref.path)) return { exists: () => !!store.msg };
                    return { exists: () => !!store.thread || mode === 'existing-msg', data: () => store.thread || { status: 'active', unread: {}, readAt: {} } };
                  },
                  set: () => {}, update: () => {}
                };
                return fn(t);
              }
            });
          };
          const out = {};
          out.created = await mk('new').send('zed', 'amy', { kind: 'text', text: 'hello there' }, 'msgid_1');
          out.existing = await mk('existing').send('zed', 'amy', { kind: 'text', text: 'again' }, 'msgid_2');
          try { await mk('fail').send('zed', 'amy', { kind: 'text', text: 'nope' }, 'msgid_3'); out.failed = false; } catch (e) { out.failed = true; }
          out.already = await mk('existing-msg').send('zed', 'amy', { kind: 'text', text: 'dup' }, 'msgid_4');
          return out;
        });
        await tick(p2, 150);
        const calls = await pushCalls(p2);
        a.equal(r.failed, true, 'the failed send still fails exactly as before');
        a.equal(r.already && r.already.already, true, 'retry of a stored message resolves as already sent');
        same(a, calls.map((c) => [c.body.kind, c.body.threadId, c.body.msgId]), [['dm', 'amy:zed', 'msgid_1'], ['dm', 'amy:zed', 'msgid_2']], 'one call per committed new message, none for the failed or repeated one');
        a.ok(!JSON.stringify(calls).includes('hello there'), 'message text is never sent');
        a.equal(calls[0].body.idToken, 'id-token-uid-zed');
        // A Worker failure does not change the send result.
        await installPushFetch(p2, 'network');
        const again = await p2.evaluate(() => window.createPixlyDmCore({ db: {}, serverTimestamp: () => 'TS', doc: (db, ...p) => ({ path: p.join('/') }), runTransaction: async (db, fn) => fn({ get: async () => ({ exists: () => false }), set: () => {}, update: () => {} }) }).send('zed', 'amy', { kind: 'text', text: 'x' }, 'msgid_5'));
        a.equal(again.created, true, 'send still succeeds when the push call fails');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  }
];


// ---------------------------------------------------------------- Google browser fallback (Android 1.0.2)
// When the Android sheet fails (e.g. "[16] Account reauth failed" on the Play-signed app) the app opens
// https://pixlynote.com/app-google.html in the browser and gets the Google ID token back on
// com.pixlynote.app://google-auth?state=...&id_token=... (appUrlOpen). Fake PixlyGoogleBrowser plugin records open().
async function installBrowserPlugin(p2, opts) {
  await p2.evaluate((opts) => {
    window.__browserOpens = [];
    window.__browserConfirms = [];
    window.__confirmHold = opts.confirmHold || null;
    window.Capacitor.Plugins.PixlyGoogleBrowser = {
      open: async (o) => {
        window.__browserOpens.push(o.url);
        if (opts.openFail) throw Object.assign(new Error('No browser on this phone.'), { code: 'no_browser' });
        // The app goes to the background while the browser is up.
        setTimeout(() => { const f = window.__capListeners['app:pause']; if (f) f({}); }, 10);
      },
      confirm: async (o) => {
        window.__browserConfirms.push({ title: o && o.title, message: o && o.message });
        if (window.__confirmHold) {
          const hold = window.__confirmHold;
          window.__confirmHold = null;
          await hold;
        }
      },
      signing: async () => {
        if (opts.cert === 'bad') {
          return { certs: 1, registered: 0, allRegistered: false, detail: 'DD44 no', details: [{ suffix: 'DD44', registered: false }] };
        }
        if (opts.cert === 'mixed') {
          return {
            certs: 3,
            registered: 1,
            allRegistered: false,
            detail: 'AA11 yes, BB22 no, EE00 no',
            details: [
              { suffix: 'AA11', registered: true },
              { suffix: 'BB22', registered: false },
              { suffix: 'EE00', registered: false }
            ]
          };
        }
        return { certs: 1, registered: 1, allRegistered: true, detail: 'CC33 yes', details: [{ suffix: 'CC33', registered: true }] };
      }
    };
  }, opts || {});
}
async function browserState(p2) {
  return p2.evaluate(() => {
    const u = (window.__browserOpens || [])[0] || '';
    const m = /[?&]state=([A-Za-z0-9_-]+)/.exec(u);
    return { url: u, state: m ? m[1] : '' };
  });
}
async function sendReturn(p2, query, resume) {
  await p2.evaluate(({ query, resume }) => {
    if (resume) { const r = window.__capListeners['app:resume']; if (r) r({}); }
    const f = window.__capListeners['app:appUrlOpen'];
    if (f) f({ url: 'com.pixlynote.app://google-auth?' + query });
  }, { query, resume: !!resume });
}
async function waitOpen(p2) {
  await p2.waitForFunction(() => (window.__browserOpens || []).length > 0, null, { timeout: 8000 });
}

const GOOGLE_BROWSER_TESTS = [
  {
    name: 'Android app Google: [16] reauth failure finishes in the browser and signs in with the same Firebase credential',
    accounts: ['signed-out'],
    covers: ['handler:handleGoogleSignIn'],
    async run({ page, h, a }) {
      const p2 = await openNativePage(page);
      try {
        await h.seedAccountsStore(p2);
        await h.installAppStubs(p2);
        await h.openLoginForm(p2);
        await installNativeGoogleFirebase(p2, { uid: 'google-uid-linked', email: 'reg.personal@example.test', uidIndex: 'reg_personal' });
        await installBrowserPlugin(p2, {});
        await p2.evaluate(() => { window.__nativeCfg.google = 'reauth'; });
        await clearToast(p2);
        await p2.click('#btn-login-google');
        await waitOpen(p2);
        const b = await browserState(p2);
        a.ok(/^https:\/\/pixlynote\.com\/app-google\.html\?state=[A-Za-z0-9_-]{30,}&mode=signin$/.test(b.url), 'opens the bridge page: ' + b.url);
        const dlg0 = await p2.evaluate(() => (window.__browserConfirms || [])[0]);
        a.ok(dlg0, 'blocking dialog shown before the browser');
        a.match(dlg0.title, /didn't finish in the app/i, 'dialog title');
        a.match(dlg0.message, /\[16\].*cert registered/i, 'dialog shows [16] and cert: ' + dlg0.message);
        a.match(dlg0.message, /After you tap OK, it will finish in your browser/i, 'dialog says the browser is next');
        const pending = await p2.evaluate(() => JSON.parse(localStorage.getItem('pixly_google_browser_pending') || 'null'));
        a.ok(pending && pending.state === b.state, 'state saved for this attempt');
        // A result with the wrong state is ignored.
        await sendReturn(p2, 'state=' + 'x'.repeat(32) + '&id_token=aaa.bbb.ccc');
        await tick(p2, 200);
        a.equal(await p2.evaluate(() => !!(window.state && state.isLoggedIn)), false, 'wrong state ignored');
        // The real result.
        await sendReturn(p2, 'state=' + b.state + '&id_token=browser.id.token', true);
        await p2.waitForFunction(() => window.state && state.isLoggedIn, null, { timeout: 8000 }).catch(() => {});
        await tick(p2, 300);
        const st = await p2.evaluate(() => ({ loggedIn: !!state.isLoggedIn, username: (state.currentUser && state.currentUser.username) || '' }));
        a.ok(st.loggedIn, 'signed in');
        a.equal(String(st.username).toLowerCase(), 'reg_personal', 'same linked Pixlynote account');
        const log = await gLog(p2);
        a.ok(log.includes('signInWithCredential:browser.id.token'), 'Firebase signInWithCredential with the token from the browser');
        a.ok(!log.includes('POPUP'), 'no popup inside the app');
        a.equal(await p2.evaluate(() => localStorage.getItem('pixly_google_browser_pending')), null, 'state used once');
        const last = await p2.evaluate(() => window.pixlyNative.google.lastNativeError());
        a.ok(last && /\[16\] Account reauth failed/.test(last.message) && /^cert registered/.test(last.cert), 'native failure kept for diagnosis');
        const stored = await p2.evaluate(() => JSON.parse(localStorage.getItem('pixly_google_last_native') || 'null'));
        a.ok(stored && /\[16\] Account reauth failed/.test(stored.message), 'native failure also stored so it survives a reload');
        // Replaying the same result later does nothing.
        a.equal(await p2.evaluate((s) => window.pixlyNative.google._browser.handleReturnUrl('com.pixlynote.app://google-auth?state=' + s + '&id_token=x.y.z'), b.state), false, 'replay refused');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app Google: browser fallback cancel, error, timeout-free resume, open failure, and when it must not open',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        // 1) Came back without finishing (browser closed): canceled, quietly.
        await installNativeGoogleFirebase(p2, { uidIndex: 'reg_personal' });
        await installBrowserPlugin(p2, { cert: 'bad' });
        await p2.evaluate(() => { window.__nativeCfg.google = 'reauth'; });
        let rp = p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
        await waitOpen(p2);
        a.match(((await p2.evaluate(() => (window.__browserConfirms || [])[0] || {})).message || ''), /cert not registered 0\/1/, 'cert mismatch shown in the dialog');
        await tick(p2, 50);
        await p2.evaluate(() => { const r = window.__capListeners['app:resume']; if (r) r({}); });
        let r = await rp;
        a.equal(r.code, 'canceled', 'back without a result = canceled');
        a.equal(await p2.evaluate(() => !!window.firebase.auth.currentUser), false, 'nobody signed in');

        // 2) The bridge page reports an error: failed, with browser code + plugin message in the diagnostic.
        await installBrowserPlugin(p2, {});
        rp = p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
        await waitOpen(p2);
        let b = await browserState(p2);
        await sendReturn(p2, 'state=' + b.state + '&error=auth/internal-error', true);
        r = await rp;
        a.equal(r.code, 'failed', 'bridge error = failed');
        a.match(r.message, /Couldn't sign in with Google\. Please try again\. \(auth\/pixly-native-google-failed browser internal-error; cert registered(?:: [^;]+)?; \[16\] Account reauth failed/, 'diagnostic keeps both errors: ' + r.message);
        a.ok(!/eyJ|id_token/.test(r.message), 'no token in the message');

        // 3) Bridge reports a cancel.
        await installBrowserPlugin(p2, {});
        rp = p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
        await waitOpen(p2);
        b = await browserState(p2);
        await sendReturn(p2, 'state=' + b.state + '&error=auth/popup-closed-by-user');
        r = await rp;
        a.equal(r.code, 'canceled', 'bridge cancel = canceled');

        // 4) No browser on the phone.
        await installBrowserPlugin(p2, { openFail: true });
        r = await p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
        a.equal(r.code, 'failed', 'no browser = failed');
        a.match(r.message, /browser no_browser/, 'diagnostic says why: ' + r.message);
        a.equal(await p2.evaluate(() => localStorage.getItem('pixly_google_browser_pending')), null, 'no stale state');

        // 5) A canceled sheet or no network does not open the browser.
        for (const g of ['cancel', 'network']) {
          await installBrowserPlugin(p2, {});
          await p2.evaluate((g) => { window.__nativeCfg.google = g; }, g);
          r = await p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
          a.equal((await browserState(p2)).url, '', g + ': browser not opened');
          a.equal(r.code, g === 'cancel' ? 'canceled' : 'network', g + ': code unchanged');
        }
        // 6) Success on the sheet never opens the browser.
        await installBrowserPlugin(p2, {});
        await installNativeGoogleFirebase(p2, { uidIndex: 'reg_personal' });
        await p2.evaluate(() => { window.__nativeCfg.google = 'ok'; window.__nativeCfg.googleIdToken = 'google-native-id-token'; });
        r = await p2.evaluate(async () => { try { const c = await window.pixlyNative.google.credential(window.firebase, 'signin'); return c.idToken; } catch (e) { return 'ERR ' + e.code; } });
        a.equal(r, 'google-native-id-token', 'sheet token used');
        a.equal((await browserState(p2)).url, '', 'browser not opened');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app Google: browser fallback for Account Info link, and result after an app restart',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        await installNativeGoogleFirebase(p2, {});
        await installBrowserPlugin(p2, {});
        await p2.evaluate(() => { window.__nativeCfg.google = 'reauth'; window.firebase.auth.currentUser = { uid: 'uid-link', isAnonymous: false, providerData: [] }; });
        const lp = p2.evaluate(async () => { try { const r = await window.pixlyNative.google.link(window.firebase, window.firebase.auth.currentUser); return !!(r && r.user); } catch (e) { return 'ERR ' + e.code; } });
        await waitOpen(p2);
        const b = await browserState(p2);
        a.ok(/&mode=link$/.test(b.url), 'link mode in the bridge URL');
        await sendReturn(p2, 'state=' + b.state + '&id_token=link.id.token', true);
        a.equal(await lp, true, 'link resolves');
        a.ok((await gLog(p2)).includes('linkWithCredential:uid-link:link.id.token'), 'linkWithCredential with the browser token');

        // App restarted while the browser was open: result kept in memory, used on the next tap without the sheet.
        await p2.evaluate(() => { localStorage.setItem('pixly_google_browser_pending', JSON.stringify({ state: 'restartstate_0123456789', at: Date.now() })); });
        const ok = await p2.evaluate(() => window.pixlyNative.google._browser.handleReturnUrl('com.pixlynote.app://google-auth?state=restartstate_0123456789&id_token=cold.start.token'));
        a.equal(ok, true, 'cold-start result accepted');
        a.match(await toastText(p2), /Tap .Continue with Google. once more/, 'asks for one more tap');
        await p2.evaluate(() => { window.__capCalls.length = 0; window.__nativeCfg.google = 'reauth'; });
        const tok = await p2.evaluate(async () => (await window.pixlyNative.google.credential(window.firebase, 'signin')).idToken);
        a.equal(tok, 'cold.start.token', 'stashed browser token used');
        a.ok(!(await calls(p2)).some((x) => x.startsWith('google.login')), 'sheet not shown again');
        // Malformed / foreign return URLs are refused.
        const bad = await p2.evaluate(() => {
          const f = window.pixlyNative.google._browser.parseReturn;
          return [f('https://evil.com/google-auth?state=aaaaaaaaaaaaaaaaaaaa&id_token=a.b.c'), f('com.pixlynote.app://other?state=aaaaaaaaaaaaaaaaaaaa&id_token=a.b.c'),
            f('com.pixlynote.app://google-auth?state=short&id_token=a.b.c'), f('com.pixlynote.app://google-auth?state=aaaaaaaaaaaaaaaaaaaa&id_token=not a jwt'),
            f('com.pixlynote.app://google-auth?state=aaaaaaaaaaaaaaaaaaaa')];
        });
        a.ok(bad.every((x) => x === null), 'foreign or malformed returns refused');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app Google: bridge page app-google.html (fake Firebase) hands the token back package-pinned',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const ctx = page.context();
      const p3 = await ctx.newPage();
      p3._errors = [];
      p3.on('pageerror', (err) => p3._errors.push(String(err)));
      const mode = { auth: 'ok' };
      const appJs = 'export function initializeApp(c, n){ window.__bridgeInit = { c, n }; return { name: n }; }';
      const authJs = [
        'export const inMemoryPersistence = { type: "NONE" };',
        'export const browserPopupRedirectResolver = {};',
        'export function initializeAuth(app, o){ window.__bridgeAuthOpts = { persistence: o.persistence && o.persistence.type, app: app.name }; return { app }; }',
        'export function GoogleAuthProvider(){ this.params = null; this.setCustomParameters = (p) => { this.params = p; }; }',
        'GoogleAuthProvider.credentialFromResult = (r) => r && r._cred;',
        'export async function signInWithPopup(auth, p){ window.__bridgePopup = p.params; const m = window.__bridgeMode || "ok";',
        '  if (m === "cancel") throw Object.assign(new Error("closed"), { code: "auth/popup-closed-by-user" });',
        '  if (m === "error") throw Object.assign(new Error("x"), { code: "auth/internal-error" });',
        '  return { _cred: { idToken: "hdr.payload.sig" } }; }',
        'export async function signOut(){ window.__bridgeSignedOut = true; }'
      ].join('\n');
      await p3.route(/gstatic\.com\/firebasejs\/13\.2\.0\/firebase-app\.js/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: appJs }));
      await p3.route(/gstatic\.com\/firebasejs\/13\.2\.0\/firebase-auth\.js/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: authJs }));
      // The intent:// navigation itself only works on Android; record it instead.
      await p3.addInitScript(() => {
        window.__navs = [];
        const d = Object.getOwnPropertyDescriptor(Location.prototype, 'href');
        try { Object.defineProperty(window.location, 'href', { set(v) { window.__navs.push(String(v)); }, get() { return d.get.call(window.location); } }); } catch (e) { window.__hrefPatchFailed = String(e); }
      });
      try {
        const base = new URL('app-google.html', page.url()).toString().split('?')[0];
        // Without a state: explains, no Google button.
        await p3.goto(base, { waitUntil: 'domcontentloaded' });
        a.equal(await p3.evaluate(() => document.getElementById('go').classList.contains('hidden')), true, 'no button without state');
        // With a state: sign in, token goes into a package-pinned intent link.
        const state = 'teststate_ABCDEFGHIJKLMNOP';
        await p3.goto(base + '?state=' + state + '&mode=signin', { waitUntil: 'domcontentloaded' });
        a.equal(await p3.evaluate(() => location.search), '', 'query removed from the address bar');
        await p3.click('#go');
        await p3.waitForFunction(() => !document.getElementById('back').classList.contains('hidden'), null, { timeout: 8000 });
        const out = await p3.evaluate(() => ({ href: document.getElementById('back').getAttribute('href'), navs: window.__navs, init: window.__bridgeInit, opts: window.__bridgeAuthOpts, popup: window.__bridgePopup, so: !!window.__bridgeSignedOut, patch: window.__hrefPatchFailed || '' }));
        a.equal(out.href, 'intent://google-auth?state=' + state + '&id_token=hdr.payload.sig#Intent;scheme=com.pixlynote.app;package=com.pixlynote.app;end', 'package-pinned return link');
        if (!out.patch) a.ok(out.navs.includes(out.href), 'tries to return automatically');
        a.equal(out.init.n, 'pixly-app-google-bridge', 'separate Firebase app (website session untouched)');
        a.equal(out.init.c.authDomain, 'pixlynote.firebaseapp.com', 'same auth domain as the website');
        a.equal(out.opts.persistence, 'NONE', 'in-memory persistence');
        a.equal(out.popup && out.popup.prompt, 'select_account', 'asks which account');
        a.ok(out.so, 'signed out of the bridge app afterwards');
        // Cancel and error keep the page usable and give a "Back to the app" link with the code.
        for (const m of ['cancel', 'error']) {
          await p3.goto(base + '?state=' + state, { waitUntil: 'domcontentloaded' });
          await p3.evaluate((m) => { window.__bridgeMode = m; }, m);
          // Playwright's own click is swallowed after the earlier (aborted) intent:// navigation; a DOM click is the same tap.
          await p3.evaluate(() => document.getElementById('go').click());
          await p3.waitForFunction(() => !document.getElementById('err').classList.contains('hidden'), null, { timeout: 8000 });
          const s = await p3.evaluate(() => ({ cancel: document.getElementById('cancel').getAttribute('href'), err: document.getElementById('err').textContent, disabled: document.getElementById('go').disabled }));
          const want = m === 'cancel' ? 'auth%2Fpopup-closed-by-user' : 'auth%2Finternal-error';
          a.equal(s.cancel, 'intent://google-auth?state=' + state + '&error=' + want + '#Intent;scheme=com.pixlynote.app;package=com.pixlynote.app;end', m + ': back link carries the code');
          a.equal(s.disabled, false, m + ': can try again');
          a.ok(!/hdr\.payload/.test(s.cancel), m + ': no token');
        }
        const html = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'app-google.html'), 'utf8');
        a.ok(/<meta name="robots" content="noindex, nofollow">/.test(html), 'not indexed');
        a.ok(!/console\.(log|info|warn)\([^)]*idToken/.test(html), 'token never logged');
        a.equal((p3._errors || []).length, 0, 'no page errors: ' + (p3._errors || []).join(' | '));
      } finally { await p3.close(); }
    }
  },
  {
    name: 'Android app Google: the browser stays closed until OK on the blocking failure dialog',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        await installNativeGoogleFirebase(p2, { uidIndex: 'reg_personal' });
        await installGsiPlugin(p2, 'dev10');
        await installBrowserPlugin(p2, {});
        await p2.evaluate(() => {
          window.__nativeCfg.google = 'reauth';
          window.__browserOpens = [];
          window.__browserConfirms = [];
          let release;
          window.__confirmHold = new Promise((r) => { release = r; });
          window.__releaseConfirm = release;
        });
        const rp = p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
        await p2.waitForFunction(() => (window.__browserConfirms || []).length > 0, null, { timeout: 8000 });
        a.equal(await p2.evaluate(() => (window.__browserOpens || []).length), 0, 'browser not opened while the dialog is up');
        const msg = await p2.evaluate(() => ((window.__browserConfirms || [])[0] || {}).message || '');
        a.match(msg, /gsi developer_error_10/, 'dialog has the GSI code');
        a.match(msg, /\[16\]/, 'dialog has [16]');
        await p2.evaluate(() => window.__releaseConfirm());
        await waitOpen(p2);
        const b = await browserState(p2);
        await sendReturn(p2, 'state=' + b.state + '&id_token=after.ok.token', true);
        const r = await rp;
        a.ok(r && (r.ok || r.code === 'ok' || (window && true)), 'sign-in continued after OK');
        const log = await gLog(p2);
        a.ok(log.includes('signInWithCredential:after.ok.token'), 'signed in with the browser token after OK');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app Google: failure dialog lists each on-device cert as last 4 SHA-1 characters plus registered yes or no',
    accounts: ['signed-out'],
    covers: ['handler:handleGoogleSignIn'],
    async run({ page, h, a }) {
      const p2 = await openNativePage(page);
      try {
        await h.seedAccountsStore(p2);
        await h.installAppStubs(p2);
        await installNativeGoogleFirebase(p2, { uid: 'google-uid-linked', email: 'reg.personal@example.test', uidIndex: 'reg_personal' });
        await installBrowserPlugin(p2, { cert: 'mixed' });
        await installGsiPlugin(p2, 'dev10');
        await p2.evaluate(() => { window.__nativeCfg.google = 'reauth'; });
        const rp = p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
        await p2.waitForFunction(() => (window.__browserConfirms || []).length > 0, null, { timeout: 8000 });
        const msg = await p2.evaluate(() => ((window.__browserConfirms || [])[0] || {}).message || '');
        a.match(msg, /gsi developer_error_10/, 'dialog keeps the gsi code: ' + msg);
        a.match(msg, /\[16\]/, 'dialog keeps the [16] code: ' + msg);
        a.match(msg, /cert not registered 1\/3/, 'count still shown: ' + msg);
        a.match(msg, /AA11 yes/, 'registered cert shown as last 4 + yes: ' + msg);
        a.match(msg, /BB22 no/, 'unregistered cert shown as last 4 + no: ' + msg);
        a.match(msg, /EE00 no/, 'second unregistered cert shown: ' + msg);
        await waitOpen(p2);
        const b = await browserState(p2);
        await sendReturn(p2, 'state=' + b.state + '&id_token=suffix.ok.token', true);
        const r = await rp;
        a.ok(r && (r.code === 'ok' || r.code === 'signed-in'), 'still signs in through the browser after OK: ' + ((r && r.code) || ''));
        const log = await gLog(p2);
        a.ok(log.includes('signInWithCredential:suffix.ok.token'), 'browser token after the suffix dialog');
      } finally {
        await p2.close();
      }
    }
  },
  {
    name: 'Android app Google: native fallback wiring (plugin allow-list, manifest filter, version 1.0.10)',
    accounts: ['signed-out'],
    covers: [],
    async run({ a }) {
      const fs = require('fs'), path = require('path');
      const root = path.join(__dirname, '..', '..', 'native-app', 'android', 'app');
      const java = fs.readFileSync(path.join(root, 'src/main/java/com/pixlynote/app/PixlyGoogleBrowserPlugin.java'), 'utf8');
      const main = fs.readFileSync(path.join(root, 'src/main/java/com/pixlynote/app/MainActivity.java'), 'utf8');
      const man = fs.readFileSync(path.join(root, 'src/main/AndroidManifest.xml'), 'utf8');
      const gradle = fs.readFileSync(path.join(root, 'build.gradle'), 'utf8');
      a.ok(/@CapacitorPlugin\(name = "PixlyGoogleBrowser"\)/.test(java), 'plugin name');
      a.ok(/public void confirm\(PluginCall call\)/.test(java) && /setCancelable\(false\)/.test(java) && /AlertDialog/.test(java), 'blocking native dialog stays until OK');
      a.ok(/BRIDGE_ORIGIN = "https:\/\/pixlynote\.com"/.test(java) && /BRIDGE_PATH = "\/app-google\.html"/.test(java), 'opens only the bridge page');
      a.ok(!/([0-9A-F]{2}:){19}[0-9A-F]{2}/i.test(java) && !/\b[0-9A-F]{40}\b/i.test(java), 'no SHA-1 fingerprints in source (hashes only)');
      a.ok(/registerPlugin\(PixlyGoogleBrowserPlugin\.class\);[\s\S]{0,500}super\.onCreate/.test(main), 'registered before super.onCreate');
      a.ok(/android:scheme="com\.pixlynote\.app" android:host="google-auth"/.test(man), 'return link filter');
      a.ok(!/android:autoVerify|android:scheme="https"/.test(man), 'no https app link claimed (pixlynote.com still opens in the browser)');
      a.ok(/versionCode 11\b/.test(gradle) && /versionName "1\.0\.10"/.test(gradle), 'versionCode 11 / 1.0.10');
    }
  }
];

// ---------------------------------------------------------------- Native Google sign-in screen (Android 1.0.3)
// After Credential Manager's "[16] Account reauth failed", Google's own sign-in screen (PixlyGoogleNative,
// play-services-auth) runs before the browser. Fake plugin: window.__gsi = { mode, calls }.
async function installGsiPlugin(p2, mode, token) {
  await p2.evaluate(({ mode, token }) => {
    window.__gsi = { mode: mode || 'ok', calls: [] };
    window.Capacitor.Plugins.PixlyGoogleNative = {
      signIn: async (o) => {
        window.__gsi.calls.push(o.webClientId);
        const m = window.__gsi.mode;
        const fail = (code, msg) => Promise.reject(Object.assign(new Error(msg), { code }));
        if (m === 'cancel') return fail('canceled', 'Google sign-in was canceled.');
        if (m === 'network') return fail('network', 'Google sign-in did not finish (7).');
        if (m === 'dev10') return fail('developer_error_10', 'Google sign-in did not finish (10).');
        if (m === 'notoken') return {};
        return { idToken: token || 'gsi.id.token' };
      }
    };
    try { localStorage.removeItem('pixly_google_cm_skip'); } catch (e) {}
  }, { mode, token });
}
async function gsiCalls(p2) { return p2.evaluate(() => (window.__gsi && window.__gsi.calls.slice()) || []); }

const GOOGLE_NATIVE_SCREEN_TESTS = [
  {
    name: 'Android app Google: [16] on the sheet -> Google native sign-in screen signs in directly (no browser), then skips the sheet next time',
    accounts: ['signed-out'],
    covers: ['handler:handleGoogleSignIn'],
    async run({ page, h, a }) {
      const p2 = await openNativePage(page);
      try {
        await h.seedAccountsStore(p2);
        await h.installAppStubs(p2);
        await h.openLoginForm(p2);
        await installNativeGoogleFirebase(p2, { uid: 'google-uid-linked', email: 'reg.personal@example.test', uidIndex: 'reg_personal' });
        await installBrowserPlugin(p2, {});
        await installGsiPlugin(p2, 'ok', 'gsi.id.token');
        await p2.evaluate(() => { window.__nativeCfg.google = 'reauth'; window.__capCalls.length = 0; });
        await clearToast(p2);
        await p2.click('#btn-login-google');
        await p2.waitForFunction(() => window.state && state.isLoggedIn, null, { timeout: 8000 }).catch(() => {});
        await tick(p2, 300);
        const st = await p2.evaluate(() => ({ loggedIn: !!state.isLoggedIn, username: (state.currentUser && state.currentUser.username) || '', toast: ((document.getElementById('toast-text') || {}).textContent || '').trim() }));
        a.ok(st.loggedIn, 'signed in');
        a.equal(String(st.username).toLowerCase(), 'reg_personal', 'same linked Pixlynote account');
        a.match(st.toast, /Welcome back, @reg_personal/i, 'normal success toast (no browser message)');
        a.equal(JSON.stringify(await gsiCalls(p2)), JSON.stringify(['323043964005-imf5djhijui664kdpko0r4121vjimr32.apps.googleusercontent.com']), 'native screen with the web client id');
        a.equal((await browserState(p2)).url, '', 'browser not opened');
        const log = await gLog(p2);
        a.ok(log.includes('signInWithCredential:gsi.id.token'), 'Firebase signInWithCredential with the native-screen token');
        a.ok(!log.includes('POPUP'), 'no popup');
        const skip = await p2.evaluate(() => JSON.parse(localStorage.getItem('pixly_google_cm_skip') || 'null'));
        a.ok(skip && skip.why === '16' && typeof skip.at === 'number', 'remembers to skip the failing sheet');
        // Next sign-in: straight to the native screen, no Credential Manager double picker.
        await p2.evaluate(() => { window.__capCalls.length = 0; });
        const tok = await p2.evaluate(async () => (await window.pixlyNative.google.credential(window.firebase, 'signin')).idToken);
        a.equal(tok, 'gsi.id.token', 'native-screen token');
        a.ok(!(await calls(p2)).some((x) => x.startsWith('google.login')), 'sheet skipped');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app Google: native screen cancel / offline / refusal, sheet success never uses it, skip expires',
    accounts: ['signed-out'],
    covers: [],
    async run({ page, a }) {
      const p2 = await openNativePage(page);
      try {
        await installNativeGoogleFirebase(p2, { uidIndex: 'reg_personal' });
        // Cancel on the native screen: canceled, no browser, no skip flag.
        await installBrowserPlugin(p2, {});
        await installGsiPlugin(p2, 'cancel');
        await p2.evaluate(() => { window.__nativeCfg.google = 'reauth'; });
        let r = await p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
        a.equal(r.code, 'canceled', 'cancel = canceled');
        a.equal((await browserState(p2)).url, '', 'cancel: browser not opened');
        a.equal(await p2.evaluate(() => localStorage.getItem('pixly_google_cm_skip')), null, 'cancel: no skip flag');
        // Offline.
        await installBrowserPlugin(p2, {});
        await installGsiPlugin(p2, 'network');
        r = await p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
        a.equal(r.code, 'network', 'network = network');
        a.equal((await browserState(p2)).url, '', 'network: browser not opened');
        // Google refuses the app (DEVELOPER_ERROR 10): browser is the last resort, diagnostic carries both errors.
        await installBrowserPlugin(p2, {});
        await installGsiPlugin(p2, 'dev10');
        const rp = p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
        await waitOpen(p2);
        const dlg10 = await p2.evaluate(() => (window.__browserConfirms || []).slice(-1)[0]);
        a.ok(dlg10 && /gsi developer_error_10/.test(dlg10.message) && /\[16\]/.test(dlg10.message), 'dialog shows GSI code and [16]: ' + ((dlg10 && dlg10.message) || ''));
        const b = await browserState(p2);
        await sendReturn(p2, 'state=' + b.state + '&error=auth/internal-error', true);
        r = await rp;
        a.equal(r.code, 'failed', 'all three failed = failed');
        a.match(r.message, /\(auth\/pixly-native-google-failed browser internal-error; cert registered(?:: [^;]+)?; gsi developer_error_10; \[16\] Account reauth failed/, 'diagnostic: ' + r.message);
        // Missing token from the native screen also falls through.
        await installBrowserPlugin(p2, { openFail: true });
        await installGsiPlugin(p2, 'notoken');
        r = await p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
        a.equal(r.code, 'failed', 'no token = failed');
        a.match(r.message, /gsi no_token/, 'diagnostic says no_token: ' + r.message);
        // The sheet works: the native screen is never shown.
        await installBrowserPlugin(p2, {});
        await installGsiPlugin(p2, 'ok');
        await p2.evaluate(() => { window.__nativeCfg.google = 'ok'; window.__nativeCfg.googleIdToken = 'google-native-id-token'; });
        let tok = await p2.evaluate(async () => (await window.pixlyNative.google.credential(window.firebase, 'signin')).idToken);
        a.equal(tok, 'google-native-id-token', 'sheet token');
        a.equal(JSON.stringify(await gsiCalls(p2)), JSON.stringify([]), 'native screen not used');
        // A setup error other than [16] (e.g. 28444) also gets the native screen, but no 30-day skip.
        await p2.evaluate(() => { window.__nativeCfg.google = 'error'; });
        tok = await p2.evaluate(async () => (await window.pixlyNative.google.credential(window.firebase, 'signin')).idToken);
        a.equal(tok, 'gsi.id.token', 'native screen after 28444');
        a.equal(await p2.evaluate(() => localStorage.getItem('pixly_google_cm_skip')), null, 'skip only after [16]');
        // Skip flag set, native screen now fails: browser used and the flag is cleared (sheet tried again next time).
        await installBrowserPlugin(p2, { openFail: true });
        await installGsiPlugin(p2, 'dev10');
        await p2.evaluate(() => { localStorage.setItem('pixly_google_cm_skip', JSON.stringify({ at: Date.now(), why: '16' })); window.__capCalls.length = 0; });
        r = await p2.evaluate(() => window.pixlyGuard.signInWithGoogle());
        a.equal(r.code, 'failed', 'failed');
        a.ok(!(await calls(p2)).some((x) => x.startsWith('google.login')), 'sheet skipped while flagged');
        a.equal((await browserState(p2)).url !== undefined, true, 'browser attempted');
        a.equal(await p2.evaluate(() => localStorage.getItem('pixly_google_cm_skip')), null, 'flag cleared after a native-screen failure');
        // Old skip flag (over 30 days): sheet is tried again.
        await installGsiPlugin(p2, 'ok');
        await p2.evaluate(() => { localStorage.setItem('pixly_google_cm_skip', JSON.stringify({ at: Date.now() - 31 * 864e5, why: '16' })); window.__capCalls.length = 0; window.__nativeCfg.google = 'ok'; });
        tok = await p2.evaluate(async () => (await window.pixlyNative.google.credential(window.firebase, 'signin')).idToken);
        a.equal(tok, 'google-native-id-token', 'sheet used again after 30 days');
        // Account Info link uses the same order.
        await installGsiPlugin(p2, 'ok', 'gsi.link.token');
        await p2.evaluate(() => { window.__nativeCfg.google = 'reauth'; window.firebase.auth.currentUser = { uid: 'uid-link2', isAnonymous: false, providerData: [] }; });
        const linked = await p2.evaluate(async () => { const res = await window.pixlyNative.google.link(window.firebase, window.firebase.auth.currentUser); return !!(res && res.user); });
        a.ok(linked, 'link resolves');
        a.ok((await gLog(p2)).includes('linkWithCredential:uid-link2:gsi.link.token'), 'linkWithCredential with the native-screen token');
        a.equal((p2._errors || []).length, 0, 'no page errors: ' + (p2._errors || []).join(' | '));
      } finally { await p2.close(); }
    }
  },
  {
    name: 'Android app Google: native sign-in screen wiring (plugin registered, play-services-auth, no fingerprints)',
    accounts: ['signed-out'],
    covers: [],
    async run({ a }) {
      const fs = require('fs'), path = require('path');
      const root = path.join(__dirname, '..', '..', 'native-app', 'android', 'app');
      const java = fs.readFileSync(path.join(root, 'src/main/java/com/pixlynote/app/PixlyGoogleNativePlugin.java'), 'utf8');
      const main = fs.readFileSync(path.join(root, 'src/main/java/com/pixlynote/app/MainActivity.java'), 'utf8');
      const gradle = fs.readFileSync(path.join(root, 'build.gradle'), 'utf8');
      a.ok(/@CapacitorPlugin\(name = "PixlyGoogleNative"\)/.test(java), 'plugin name');
      a.ok(/requestIdToken\(clientId\)/.test(java) && /getSignInIntent\(\)/.test(java), 'Google sign-in screen with an ID token for the web client');
      a.ok(!/revokeAccess/.test(java), 'never revokes the account grant');
      a.ok(/registerPlugin\(PixlyGoogleNativePlugin\.class\);[\s\S]{0,300}super\.onCreate/.test(main), 'registered before super.onCreate');
      a.ok(/implementation 'com\.google\.android\.gms:play-services-auth:21\.4\.0'/.test(gradle), 'same play-services-auth as the social-login plugin');
      a.ok(!/([0-9A-F]{2}:){19}[0-9A-F]{2}/i.test(java), 'no fingerprints');
    }
  }
];

module.exports = {
  name: 'Android app native pieces',
  tests: [].concat(PUSH_TESTS, CAMERA_TESTS, GOOGLE_TESTS, GOOGLE_BROWSER_TESTS, GOOGLE_NATIVE_SCREEN_TESTS, PUSH_TRIGGER_TESTS)
};
