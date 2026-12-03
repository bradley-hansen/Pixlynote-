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
          calls.push('camera.take:' + JSON.stringify(o));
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
      SocialLogin: {
        initialize: async (o) => { calls.push('google.init:' + JSON.stringify(o)); },
        login: async (o) => {
          calls.push('google.login:' + JSON.stringify(o));
          if (cfg.google === 'cancel') return fail('USER_CANCELLED', 'Google Sign-In cancelled by user');
          if (cfg.google === 'network') return fail('', 'Google Sign-In failed: 7: NETWORK_ERROR');
          if (cfg.google === 'error') return fail('', 'Google Sign-In failed: [28444] Developer console is not set up correctly.');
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
          { cfg: { cameraPerm: 'granted', takePhoto: 'denied' }, want: 'denied', toast: /Camera access is off/, took: true },
          { cfg: { cameraPerm: 'granted', takePhoto: 'nocam' }, want: 'no_camera', toast: /doesn't have a camera/, took: true },
          { cfg: { cameraPerm: 'granted', takePhoto: 'error' }, want: 'failed', toast: /Couldn't use the camera/, took: true },
          { cfg: { cameraPerm: 'granted', takePhoto: 'ok', photoFetch: 'fail' }, want: 'read', toast: /Couldn't read that photo/, took: true }
        ];
        for (const k of cases) {
          await p2.evaluate((cfg) => { Object.assign(window.__nativeCfg, { takePhoto: 'ok', photoFetch: 'ok' }, cfg); window.__capCalls.length = 0; }, k.cfg);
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
        // Choose from library -> the page's own file input (Android photo picker), not the camera.
        await p2.evaluate(() => { window.__capCalls.length = 0; });
        const fc = p2.waitForEvent('filechooser', { timeout: 5000 });
        await sheetFor('signup-avatar-file-input');
        await p2.click('#btn-native-photo-library');
        const ch = await fc;
        a.equal(await ch.element().evaluate((el) => el.id), 'signup-avatar-file-input', 'library opens the existing input');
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

module.exports = {
  name: 'Android app native pieces',
  tests: [].concat(PUSH_TESTS, CAMERA_TESTS)
};
