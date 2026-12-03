'use strict';

/**
 * COS-74: crop a new profile photo before it is saved (circle guide, Apply / Cancel,
 * drag / pinch / zoom). The cropped 512x512 JPEG is what is uploaded. Failure
 * paths keep the previous photo.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const COVERS = [
  'el:#edit-profile-avatar-file',
  'el:#edit-profile-avatar-preview',
  'el:#profile-avatar-direct-upload',
  'el:#btn-profile-avatar-edit',
  'el:#profile-crop-overlay',
  'el:#btn-profile-crop-apply',
  'el:#btn-profile-crop-cancel',
  'handler:handleProfileAvatarFile',
  'handler:openProfilePhotoCrop',
  'handler:applyProfilePhotoCrop',
  'handler:cancelProfilePhotoCrop',
  'handler:persistAvatarToFirebase'
];

async function makeBannerPhoto(page, w, h) {
  // Wide banner: left red, center green with a magenta bullseye, right blue.
  // A default 1:1 crop is the centered square, so the saved photo should be
  // green (not the red or blue edges).
  const b64 = await page.evaluate(({ w, h }) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    const third = Math.round(w / 4);
    ctx.fillStyle = '#e11d48';
    ctx.fillRect(0, 0, third, h);
    ctx.fillStyle = '#16a34a';
    ctx.fillRect(third, 0, w - 2 * third, h);
    ctx.fillStyle = '#2563eb';
    ctx.fillRect(w - third, 0, third, h);
    ctx.fillStyle = '#d946ef';
    const r = Math.max(8, Math.round(Math.min(w, h) / 10));
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
    ctx.fill();
    return c.toDataURL('image/png').split(',')[1];
  }, { w, h });
  return { name: 'profile-banner.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') };
}

async function makeSolidAvatar(page, color) {
  return page.evaluate((color) => {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 64, 64);
    return c.toDataURL('image/jpeg', 0.92);
  }, color);
}

async function seedOldAvatar(page, color) {
  const src = await makeSolidAvatar(page, color || '#f97316');
  await page.evaluate((src) => {
    if (state.currentUser) state.currentUser.avatar = src;
    const prev = document.getElementById('edit-profile-avatar-preview');
    if (prev) prev.src = src;
    const pAv = document.getElementById('profile-page-avatar');
    if (pAv) pAv.src = src;
    try { if (typeof saveUserProfile === 'function') saveUserProfile(); } catch (e) {}
  }, src);
  return src;
}

async function waitCropOpen(page) {
  await page.waitForSelector('#profile-crop-overlay:not(.hidden)', { timeout: 5000 });
  await page.waitForFunction(() => {
    const c = document.getElementById('profile-crop-canvas');
    const box = document.getElementById('profile-crop-box');
    return !!(c && c.width > 1 && box && box.getBoundingClientRect().width > 8);
  }, null, { timeout: 5000 });
}

async function waitCropClosed(page) {
  await page.waitForFunction(() => {
    const el = document.getElementById('profile-crop-overlay');
    return !el || el.classList.contains('hidden') || el.style.display === 'none';
  }, null, { timeout: 5000 });
}

function captureToasts(page) {
  return page.evaluate(() => {
    window.__profileCropToasts = [];
    if (!window.__origProfileCropToast) window.__origProfileCropToast = window.showToast;
    window.showToast = function (m) {
      window.__profileCropToasts.push(String(m || ''));
      try { return window.__origProfileCropToast.apply(this, arguments); } catch (e) {}
    };
  });
}

function readToasts(page) {
  return page.evaluate(() => (window.__profileCropToasts || []).slice());
}

function readAvatar(page) {
  return page.evaluate(() => {
    const u = (state && state.currentUser) || {};
    const prev = document.getElementById('edit-profile-avatar-preview');
    const pAv = document.getElementById('profile-page-avatar');
    return {
      state: String(u.avatar || ''),
      preview: prev ? String(prev.src || '') : '',
      page: pAv ? String(pAv.src || '') : ''
    };
  });
}

function decodeAvatar(page, src) {
  return page.evaluate((s) => new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => {
      const c = document.createElement('canvas');
      c.width = i.naturalWidth;
      c.height = i.naturalHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(i, 0, 0);
      const px = (x, y) => {
        const d = ctx.getImageData(Math.max(0, Math.min(c.width - 1, x)), Math.max(0, Math.min(c.height - 1, y)), 1, 1).data;
        return [d[0], d[1], d[2]];
      };
      const w = c.width, h = c.height;
      res({
        w: w,
        h: h,
        isJpeg: String(s).indexOf('data:image/jpeg') === 0,
        tl: px(4, 4),
        tr: px(w - 5, 4),
        bl: px(4, h - 5),
        br: px(w - 5, h - 5),
        center: px(Math.floor(w / 2), Math.floor(h / 2)),
        midLeft: px(Math.floor(w * 0.15), Math.floor(h / 2)),
        midRight: px(Math.floor(w * 0.85), Math.floor(h / 2))
      });
    };
    i.onerror = () => rej(new Error('could not decode avatar'));
    i.src = s;
  }), src);
}

function isGreenish(p) {
  return p[1] > 120 && p[1] > p[0] + 30 && p[1] > p[2] + 30;
}
function isReddish(p) {
  return p[0] > 140 && p[0] > p[1] + 30 && p[0] > p[2] + 30;
}
function isBluish(p) {
  return p[2] > 140 && p[2] > p[0] + 30 && p[2] > p[1] + 30;
}
function isMagenta(p) {
  return p[0] > 140 && p[2] > 140 && p[1] < 120;
}
function isOrange(p) {
  return p[0] > 180 && p[1] > 80 && p[1] < 180 && p[2] < 80;
}

function guideInfo(page) {
  return page.evaluate(() => {
    const overlay = document.getElementById('profile-crop-overlay');
    const box = document.getElementById('profile-crop-box');
    if (!overlay || !box) return null;
    const cs = getComputedStyle(box);
    const r = box.getBoundingClientRect();
    const work = window.pixlyProfileCrop && pixlyProfileCrop.cropWork;
    return {
      open: !overlay.classList.contains('hidden') && overlay.style.display !== 'none',
      radius: cs.borderRadius,
      w: r.width,
      h: r.height,
      square: Math.abs(r.width - r.height) < 2,
      work: work ? { x: work.x, y: work.y, w: work.w, h: work.h, ratio: work.ratio } : null
    };
  });
}

module.exports = {
  name: 'Profile photo crop',
  tests: [
    {
      name: 'Success: Edit Profile photo opens a circular crop; Apply saves a 512x512 JPEG of the cropped center, not the uncropped edges',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        const oldAv = await seedOldAvatar(page, '#f97316');
        await h.openEditProfile(page);
        await captureToasts(page);
        const photo = await makeBannerPhoto(page, 800, 400);
        await page.setInputFiles('#edit-profile-avatar-file', photo);
        await waitCropOpen(page);

        const guide = await guideInfo(page);
        a.ok(guide && guide.open, 'crop overlay opens after picking a photo');
        a.ok(guide.square, 'crop guide is square: ' + JSON.stringify(guide));
        a.ok(/50%|9999px|50% 50%/.test(String(guide.radius)), 'crop guide is a circle: ' + guide.radius);
        a.equal(guide.work && guide.work.ratio, '1:1', 'profile crop is locked to 1:1');

        const before = await readAvatar(page);
        a.equal(before.state, oldAv, 'picking a photo does not save it before Apply');

        const applied = await page.evaluate(() => applyProfilePhotoCrop());
        a.ok(applied, 'Apply succeeds');
        await waitCropClosed(page);

        const after = await readAvatar(page);
        a.ok(after.state !== oldAv, 'saved avatar changed');
        a.ok(after.state.indexOf('data:image/jpeg') === 0, 'saved photo is a JPEG data URL');
        a.ok(after.preview === after.state || after.preview.indexOf('data:image/jpeg') === 0, 'Edit Profile preview shows the new photo');
        a.ok(after.page === after.state || after.page.indexOf('data:image/jpeg') === 0, 'profile page avatar shows the new photo');

        const meta = await decodeAvatar(page, after.state);
        a.equal(meta.w, 512, 'saved photo width is 512');
        a.equal(meta.h, 512, 'saved photo height is 512');
        a.ok(meta.isJpeg, 'saved photo is a JPEG');
        a.ok(isGreenish(meta.tl) && isGreenish(meta.tr) && isGreenish(meta.bl) && isGreenish(meta.br),
          'corners are the cropped green center, not the red/blue edges: ' + JSON.stringify(meta));
        a.ok(isMagenta(meta.center), 'center still has the magenta bullseye from the cropped region: ' + JSON.stringify(meta.center));
        a.ok(!isReddish(meta.midLeft) && !isBluish(meta.midRight),
          'saved pixels are not the uncropped left/right edges: ' + JSON.stringify(meta));

        const toasts = await readToasts(page);
        a.ok(toasts.some((t) => /updated/i.test(t)), 'success toast: ' + JSON.stringify(toasts));
      }
    },
    {
      name: 'Success: the profile-header picker uses the same crop flow on a business account',
      accounts: ['business'],
      covers: ['el:#profile-avatar-direct-upload', 'el:#btn-profile-avatar-edit', 'handler:handleProfileAvatarFile'],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 1280, height: 800 });
        await h.gotoMainTab(page, 'profile');
        const oldAv = await seedOldAvatar(page, '#f97316');
        const photo = await makeBannerPhoto(page, 800, 400);
        await page.setInputFiles('#profile-avatar-direct-upload', photo);
        await waitCropOpen(page);
        const guide = await guideInfo(page);
        a.ok(guide && guide.open && guide.square, 'header upload opens the circular crop on a business account');
        a.ok(await page.evaluate(() => applyProfilePhotoCrop()), 'Apply succeeds from the header picker');
        await waitCropClosed(page);
        const after = await readAvatar(page);
        a.ok(after.state !== oldAv && after.state.indexOf('data:image/jpeg') === 0, 'business profile photo was cropped and saved');
        const meta = await decodeAvatar(page, after.state);
        a.equal(meta.w, 512, 'saved business photo is 512 wide');
        a.ok(isGreenish(meta.tl) && isMagenta(meta.center), 'saved business photo is the cropped center: ' + JSON.stringify(meta));
      }
    },
    {
      name: 'Success: drag and zoom reposition the crop, and Apply saves that region (not the on-screen original)',
      accounts: ['personal'],
      covers: ['el:#profile-crop-box', 'handler:applyProfilePhotoCrop'],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        const oldAv = await seedOldAvatar(page, '#f97316');
        await h.openEditProfile(page);
        await page.setInputFiles('#edit-profile-avatar-file', await makeBannerPhoto(page, 800, 400));
        await waitCropOpen(page);

        const beforeWork = await page.evaluate(() => pixlyCopyCrop(pixlyProfileCrop.cropWork));
        const box = await page.locator('#profile-crop-box').boundingBox();
        a.ok(box, 'crop box is hittable');
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 - 80, box.y + box.height / 2, { steps: 8 });
        await page.mouse.up();
        const afterDrag = await page.evaluate(() => pixlyCopyCrop(pixlyProfileCrop.cropWork));
        a.ok(afterDrag.x < beforeWork.x - 0.02, 'dragging the circle moves the crop left: ' + JSON.stringify({ beforeWork, afterDrag }));

        const beforeZoom = afterDrag;
        await page.evaluate(() => pixlyScaleProfileCrop(0.7));
        const afterZoom = await page.evaluate(() => pixlyCopyCrop(pixlyProfileCrop.cropWork));
        a.ok(afterZoom.w < beforeZoom.w - 0.02 && afterZoom.h < beforeZoom.h - 0.02, 'zoom-in tightens the crop: ' + JSON.stringify({ beforeZoom, afterZoom }));

        // Wheel zoom-out (deltaY > 0) should enlarge the crop again.
        const wrapBox = await page.locator('#profile-crop-canvas-wrap').boundingBox();
        await page.mouse.move(wrapBox.x + wrapBox.width / 2, wrapBox.y + wrapBox.height / 2);
        await page.mouse.wheel(0, 400);
        const afterWheel = await page.evaluate(() => pixlyCopyCrop(pixlyProfileCrop.cropWork));
        a.ok(afterWheel.w > afterZoom.w + 0.005, 'mouse wheel zooms the crop: ' + JSON.stringify({ afterZoom, afterWheel }));

        // Leave the crop on the left half so the saved JPEG must include red, not the right-edge blue.
        await page.evaluate(() => {
          const size = { w: document.getElementById('profile-crop-canvas').width, h: document.getElementById('profile-crop-canvas').height };
          const next = pixlyNormalizeCrop({ x: 0, y: 0, w: 0.5, h: 1 }, '1:1', size.w, size.h);
          pixlyProfileCrop.cropWork = { x: next.x, y: next.y, w: next.w, h: next.h, ratio: '1:1' };
          pixlyLayoutProfileCropOverlay();
        });

        a.ok(await page.evaluate(() => applyProfilePhotoCrop()), 'Apply saves the dragged crop');
        await waitCropClosed(page);
        const after = await readAvatar(page);
        a.ok(after.state !== oldAv, 'avatar changed after a dragged crop');
        const meta = await decodeAvatar(page, after.state);
        a.equal(meta.w, 512, 'dragged crop still exports 512x512');
        a.ok(isReddish(meta.midLeft) || isReddish(meta.tl), 'left side of the saved photo is the red left of the original: ' + JSON.stringify(meta));
        a.ok(!isBluish(meta.midRight) && !isBluish(meta.tr) && !isBluish(meta.br),
          'right-edge blue was cropped away: ' + JSON.stringify(meta));
      }
    },
    {
      name: 'Failure: Cancel keeps the old profile photo and does not upload the picked image',
      accounts: ['personal'],
      covers: ['el:#btn-profile-crop-cancel', 'handler:cancelProfilePhotoCrop'],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        const oldAv = await seedOldAvatar(page, '#f97316');
        await h.openEditProfile(page);
        await page.setInputFiles('#edit-profile-avatar-file', await makeBannerPhoto(page, 800, 400));
        await waitCropOpen(page);
        await page.click('#btn-profile-crop-cancel');
        await waitCropClosed(page);
        const after = await readAvatar(page);
        a.equal(after.state, oldAv, 'Cancel keeps the previous profile photo');
        const meta = await decodeAvatar(page, after.state);
        a.ok(isOrange(meta.center) || isOrange(meta.tl), 'kept photo is still the orange original: ' + JSON.stringify(meta));
      }
    },
    {
      name: 'Failure: a bad file or a tiny image shows an error and keeps the old photo',
      accounts: ['personal'],
      covers: ['handler:handleProfileAvatarFile'],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        const oldAv = await seedOldAvatar(page, '#f97316');
        await h.openEditProfile(page);
        await captureToasts(page);

        await page.setInputFiles('#edit-profile-avatar-file', {
          name: 'not-a-photo.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('this is not an image')
        });
        await page.waitForTimeout(400);
        const afterBad = await readAvatar(page);
        const overlayAfterBad = await page.evaluate(() => {
          const el = document.getElementById('profile-crop-overlay');
          return !!(el && !el.classList.contains('hidden') && el.style.display !== 'none');
        });
        a.equal(afterBad.state, oldAv, 'a bad file does not replace the profile photo');
        a.ok(!overlayAfterBad, 'crop overlay does not open for a bad file');
        const toastsBad = await readToasts(page);
        a.ok(toastsBad.some((t) => /could not be opened|kept/i.test(t)), 'bad file shows a real error: ' + JSON.stringify(toastsBad));

        // 1x1 PNG (too small to crop)
        const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
        await page.setInputFiles('#edit-profile-avatar-file', { name: 'tiny.png', mimeType: 'image/png', buffer: tinyPng });
        await page.waitForTimeout(400);
        const afterTiny = await readAvatar(page);
        a.equal(afterTiny.state, oldAv, 'a tiny image does not replace the profile photo');
        const toastsTiny = await readToasts(page);
        a.ok(toastsTiny.some((t) => /too small|kept/i.test(t)), 'tiny image shows a real error: ' + JSON.stringify(toastsTiny));
      }
    },
    {
      name: 'Failure: a cloud upload error shows a real message and keeps the old photo',
      accounts: ['personal'],
      covers: ['handler:persistAvatarToFirebase', 'handler:applyProfilePhotoCrop'],
      async run({ page, h, a, account }) {
        await page.setViewportSize({ width: 390, height: 844 });
        const oldAv = await seedOldAvatar(page, '#f97316');
        await h.openEditProfile(page);
        await captureToasts(page);
        await page.evaluate(installPixlyMockFirestore, { ['users/' + account.username]: { username: account.username, avatar: oldAv } });
        await page.evaluate(() => { window.__pfs.failWrites = true; });
        try {
          await page.setInputFiles('#edit-profile-avatar-file', await makeBannerPhoto(page, 800, 400));
          await waitCropOpen(page);
          const ok = await page.evaluate(() => applyProfilePhotoCrop());
          a.equal(ok, false, 'Apply reports the upload failure');
          await waitCropClosed(page);
          const after = await readAvatar(page);
          a.equal(after.state, oldAv, 'failed upload keeps the old profile photo');
          const toasts = await readToasts(page);
          a.ok(toasts.some((t) => /could not save|kept/i.test(t)), 'upload failure shows a real error: ' + JSON.stringify(toasts));
          const meta = await decodeAvatar(page, after.state);
          a.ok(isOrange(meta.center) || isOrange(meta.tl), 'kept photo is still the orange original');
        } finally {
          await page.evaluate(() => { if (window.__pfs) window.__pfs.failWrites = false; });
          await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
        }
      }
    },
    {
      name: 'Failure: a tiny crop is rejected, the overlay stays open, and the old photo is kept',
      accounts: ['personal'],
      covers: ['el:#btn-profile-crop-apply', 'handler:applyProfilePhotoCrop'],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        const oldAv = await seedOldAvatar(page, '#f97316');
        await h.openEditProfile(page);
        await page.setInputFiles('#edit-profile-avatar-file', await makeBannerPhoto(page, 800, 400));
        await waitCropOpen(page);
        const result = await page.evaluate(() => {
          pixlyProfileCrop.cropWork = { x: 0.5, y: 0.5, w: 0.01, h: 0.01, ratio: '1:1' };
          return Promise.resolve(applyProfilePhotoCrop()).then((ok) => ({
            ok: ok,
            note: (document.getElementById('profile-crop-note') || {}).textContent || '',
            open: !document.getElementById('profile-crop-overlay').classList.contains('hidden')
          }));
        });
        a.equal(result.ok, false, 'tiny crop is rejected');
        a.ok(/too small/i.test(result.note), 'tiny crop explains itself: ' + JSON.stringify(result));
        a.ok(result.open, 'crop overlay stays open after a rejected tiny crop');
        const after = await readAvatar(page);
        a.equal(after.state, oldAv, 'rejected tiny crop does not change the profile photo');
        await page.click('#btn-profile-crop-cancel');
        await waitCropClosed(page);
      }
    },
    {
      name: 'Profile crop does not share the photo-editor race: a slow photo decode after a different-shaped photo still gives a square crop of the NEW photo, and nothing can be applied before it lands',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        try {
          await page.setViewportSize({ width: 390, height: 844 });
          await seedOldAvatar(page, '#f97316');
          await h.openEditProfile(page);
          await captureToasts(page);
          // First a tall photo, then Cancel (the crop canvas now holds the tall photo, 400x800).
          const tall = await makeBannerPhoto(page, 400, 800);
          await page.setInputFiles('#edit-profile-avatar-file', tall);
          await waitCropOpen(page);
          await page.click('#btn-profile-crop-cancel');
          await waitCropClosed(page);
          const hooked = await page.evaluate(() => {
            const o = window.pixlyDrawProfileCropSource;
            if (typeof o !== 'function') return false;
            window.__pixlyRealProfileDraw = o;
            window.pixlyDrawProfileCropSource = async function () {
              await new Promise((r) => setTimeout(r, 700));
              return o.apply(this, arguments);
            };
            return true;
          });
          a.ok(hooked, 'the slow-decode hook is installed on the real draw function');
          const wide = await makeBannerPhoto(page, 800, 400);
          await page.setInputFiles('#edit-profile-avatar-file', wide);
          await page.waitForTimeout(250);
          const early = await page.evaluate(() => {
            const el = document.getElementById('profile-crop-overlay');
            const open = !!el && !el.classList.contains('hidden') && el.style.display !== 'none';
            const c = document.getElementById('profile-crop-canvas');
            return { open, w: c.width, h: c.height };
          });
          a.ok(!early.open, 'while the new photo is still loading the crop screen is not open, so nothing stale can be applied: ' + JSON.stringify(early));
          await waitCropOpen(page);
          const info = await page.evaluate(() => {
            const c = document.getElementById('profile-crop-canvas');
            const w = pixlyProfileCrop.cropWork;
            return { cw: c.width, ch: c.height, work: w && { x: w.x, y: w.y, w: w.w, h: w.h, ratio: w.ratio } };
          });
          a.equal(info.cw, 800, 'the crop canvas holds the NEW photo (800 wide)');
          a.equal(info.ch, 400, 'the crop canvas holds the NEW photo (400 high)');
          const pxAspect = (info.work.w * info.cw) / (info.work.h * info.ch);
          a.ok(Math.abs(pxAspect - 1) < 0.02, 'the crop is square in the new photo pixels (got ' + pxAspect.toFixed(3) + ' from ' + JSON.stringify(info.work) + ')');
          await page.evaluate(() => { window.pixlyDrawProfileCropSource = window.__pixlyRealProfileDraw; });
          a.ok(await page.evaluate(() => applyProfilePhotoCrop()), 'Apply succeeds');
          await waitCropClosed(page);
          const after = await readAvatar(page);
          const meta = await decodeAvatar(page, after.state);
          a.equal(meta.w, 512, 'saved photo width is 512');
          a.equal(meta.h, 512, 'saved photo height is 512');
          a.ok(isGreenish(meta.tl) && isGreenish(meta.br), 'the saved square is the green center of the wide photo: ' + JSON.stringify(meta));
        } finally {
          await page.evaluate(() => { if (window.__pixlyRealProfileDraw) { window.pixlyDrawProfileCropSource = window.__pixlyRealProfileDraw; delete window.__pixlyRealProfileDraw; } }).catch(() => {});
        }
      }
    },
    {
      name: 'Profile crop: preview keeps the photo aspect at 390, 768 and 1280 widths for portrait, landscape and square, and the saved JPEG matches the selected circle',
      accounts: ['personal'],
      covers: ['el:#profile-crop-canvas', 'el:#profile-crop-canvas-wrap', 'el:#profile-crop-box', 'el:#profile-crop-stage'],
      async run({ page, h, a }) {
        const viewports = [
          { width: 390, height: 844 },
          { width: 768, height: 1024 },
          { width: 1280, height: 800 }
        ];
        const photos = [
          { kind: 'portrait', w: 600, h: 800, aspect: 600 / 800 },
          { kind: 'landscape', w: 800, h: 450, aspect: 800 / 450 },
          { kind: 'square', w: 800, h: 800, aspect: 1 }
        ];
        const TOL = 0.02;

        async function makeAspectPhoto(w, h) {
          const b64 = await page.evaluate(({ w, h }) => {
            const c = document.createElement('canvas');
            c.width = w; c.height = h;
            const ctx = c.getContext('2d');
            const side = Math.min(w, h);
            const x0 = Math.round((w - side) / 2);
            const y0 = Math.round((h - side) / 2);
            ctx.fillStyle = '#e11d48';
            ctx.fillRect(0, 0, w, h);
            if (h >= w) {
              ctx.fillStyle = '#2563eb';
              ctx.fillRect(0, y0 + side, w, h - (y0 + side));
            } else {
              ctx.fillStyle = '#2563eb';
              ctx.fillRect(x0 + side, 0, w - (x0 + side), h);
            }
            ctx.fillStyle = '#16a34a';
            ctx.fillRect(x0, y0, side, side);
            ctx.fillStyle = '#d946ef';
            const r = Math.max(8, Math.round(side / 10));
            ctx.beginPath();
            ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
            ctx.fill();
            return c.toDataURL('image/png').split(',')[1];
          }, { w, h });
          return { name: 'profile-aspect.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') };
        }

        async function measure() {
          return page.evaluate(() => {
            const c = document.getElementById('profile-crop-canvas');
            const stage = document.getElementById('profile-crop-stage');
            const wrap = document.getElementById('profile-crop-canvas-wrap');
            const box = document.getElementById('profile-crop-box');
            if (!c || !stage || !box) return null;
            const cr = c.getBoundingClientRect();
            const sr = stage.getBoundingClientRect();
            const wr = wrap ? wrap.getBoundingClientRect() : cr;
            const br = box.getBoundingClientRect();
            const visL = Math.max(cr.left, wr.left, sr.left);
            const visT = Math.max(cr.top, wr.top, sr.top);
            const visR = Math.min(cr.right, wr.right, sr.right);
            const visB = Math.min(cr.bottom, wr.bottom, sr.bottom);
            const visW = Math.max(0, visR - visL);
            const visH = Math.max(0, visB - visT);
            const cs = window.getComputedStyle(stage);
            const availW = Math.max(1, stage.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0));
            const availH = Math.max(1, stage.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0));
            const ar = c.width / c.height;
            let expW = Math.min(availW, c.width);
            let expH = expW / ar;
            if (expH > availH) { expH = availH; expW = expH * ar; }
            const overflow = cr.left < sr.left - 1 || cr.right > sr.right + 1 || cr.top < sr.top - 1 || cr.bottom > sr.bottom + 1
              || wr.left < sr.left - 1 || wr.right > sr.right + 1 || wr.top < sr.top - 1 || wr.bottom > sr.bottom + 1
              || Math.abs(cr.width - visW) > 1.5 || Math.abs(cr.height - visH) > 1.5;
            const work = window.pixlyProfileCrop && pixlyProfileCrop.cropWork;
            const dispW = visW || cr.width;
            const dispH = visH || cr.height;
            const norm = {
              x: (br.left - visL) / dispW,
              y: (br.top - visT) / dispH,
              w: br.width / dispW,
              h: br.height / dispH
            };
            return {
              bitmapW: c.width, bitmapH: c.height,
              visW, visH, visAspect: visH ? visW / visH : 0,
              bitmapAspect: c.width / c.height,
              expW, expH,
              overflow,
              boxW: br.width, boxH: br.height,
              boxInside: br.left >= visL - 2 && br.right <= visR + 2 && br.top >= visT - 2 && br.bottom <= visB + 2,
              boxSquare: Math.abs(br.width - br.height) < 2,
              work: work ? { x: work.x, y: work.y, w: work.w, h: work.h } : null,
              norm
            };
          });
        }

        function closeColor(p, q, tol) {
          return Math.abs(p[0] - q[0]) <= tol && Math.abs(p[1] - q[1]) <= tol && Math.abs(p[2] - q[2]) <= tol;
        }

        function assertFit(m, expectAspect, label) {
          a.ok(m && m.visW > 8 && m.visH > 8, label + ': preview is visible: ' + JSON.stringify(m));
          a.ok(Math.abs(m.visAspect - expectAspect) < TOL, label + ': displayed aspect matches the photo: ' + JSON.stringify(m) + ' expected ' + expectAspect);
          a.ok(Math.abs(m.bitmapAspect - expectAspect) < TOL, label + ': bitmap aspect matches the photo: ' + JSON.stringify(m));
          a.ok(!m.overflow, label + ': preview does not overflow or clip the stage: ' + JSON.stringify(m));
          a.ok(Math.abs(m.visW - m.expW) < 3 && Math.abs(m.visH - m.expH) < 3, label + ': preview fills the stage at the true aspect: ' + JSON.stringify(m));
          a.ok(m.boxSquare, label + ': crop guide is square: ' + JSON.stringify(m));
          a.ok(m.boxInside, label + ': crop circle stays on the displayed photo: ' + JSON.stringify(m));
          a.ok(m.work, label + ': crop work is present');
          a.ok(Math.abs(m.norm.x - m.work.x) < 0.03 && Math.abs(m.norm.y - m.work.y) < 0.03 && Math.abs(m.norm.w - m.work.w) < 0.03 && Math.abs(m.norm.h - m.work.h) < 0.03,
            label + ': circle on screen matches the crop maths: ' + JSON.stringify(m));
        }

        async function assertExportMatches(label) {
          const sample = await page.evaluate(() => {
            const exported = pixlyExportProfileCropJpeg();
            const c = document.getElementById('profile-crop-canvas');
            const work = pixlyProfileCrop.cropWork;
            if (!exported || !exported.dataUrl || !c || !work) return { ok: false };
            const ctx = c.getContext('2d');
            const sx = (x, y) => {
              const d = ctx.getImageData(Math.max(0, Math.min(c.width - 1, Math.round(x))), Math.max(0, Math.min(c.height - 1, Math.round(y))), 1, 1).data;
              return [d[0], d[1], d[2]];
            };
            const x0 = work.x * c.width, y0 = work.y * c.height, w = work.w * c.width, h = work.h * c.height;
            return {
              ok: true,
              dataUrl: exported.dataUrl,
              center: sx(x0 + w / 2, y0 + h / 2),
              tl: sx(x0 + w * 0.15, y0 + h * 0.15),
              tr: sx(x0 + w * 0.85, y0 + h * 0.15),
              bl: sx(x0 + w * 0.15, y0 + h * 0.85),
              br: sx(x0 + w * 0.85, y0 + h * 0.85)
            };
          });
          a.ok(sample.ok && sample.dataUrl, label + ': export produced a JPEG');
          const meta = await decodeAvatar(page, sample.dataUrl);
          a.equal(meta.w, 512, label + ': saved photo width is 512');
          a.equal(meta.h, 512, label + ': saved photo height is 512');
          a.ok(meta.isJpeg, label + ': saved photo is a JPEG');
          a.ok(closeColor(meta.center, sample.center, 45), label + ': saved center matches the selected circle: ' + JSON.stringify({ saved: meta.center, source: sample.center }));
          a.ok(closeColor(meta.tl, sample.tl, 45) && closeColor(meta.tr, sample.tr, 45) && closeColor(meta.bl, sample.bl, 45) && closeColor(meta.br, sample.br, 45),
            label + ': saved corners match the selected circle: ' + JSON.stringify({ saved: { tl: meta.tl, tr: meta.tr, bl: meta.bl, br: meta.br }, source: sample }));
        }

        async function openWith(photo, vp) {
          await page.setViewportSize(vp);
          await h.openEditProfile(page);
          const file = await makeAspectPhoto(photo.w, photo.h);
          await page.setInputFiles('#edit-profile-avatar-file', file);
          await waitCropOpen(page);
          await page.waitForTimeout(80);
        }

        async function closeCrop() {
          await page.evaluate(() => { if (typeof cancelProfilePhotoCrop === 'function') cancelProfilePhotoCrop(); });
          await waitCropClosed(page);
        }

        await h.gotoMainTab(page, 'feed');
        for (const vp of viewports) {
          for (const photo of photos) {
            const label = vp.width + 'x' + vp.height + ' ' + photo.kind;
            await openWith(photo, vp);
            assertFit(await measure(), photo.aspect, label);
            await assertExportMatches(label + ' default crop');
            await closeCrop();
          }
        }

        // Drag + zoom at desktop, then shrink the window: the circle must stay lined up
        // and the saved JPEG must still be the selected region.
        await openWith(photos[0], viewports[2]);
        assertFit(await measure(), photos[0].aspect, '1280 portrait before drag');
        const beforeWork = await page.evaluate(() => pixlyProfileCrop.cropWork && { x: pixlyProfileCrop.cropWork.x, y: pixlyProfileCrop.cropWork.y, w: pixlyProfileCrop.cropWork.w, h: pixlyProfileCrop.cropWork.h });
        const box = await page.locator('#profile-crop-box').boundingBox();
        a.ok(box, 'crop circle has a hit target');
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 70, { steps: 8 });
        await page.mouse.up();
        const afterDrag = await page.evaluate(() => pixlyProfileCrop.cropWork && { x: pixlyProfileCrop.cropWork.x, y: pixlyProfileCrop.cropWork.y, w: pixlyProfileCrop.cropWork.w, h: pixlyProfileCrop.cropWork.h });
        a.ok(afterDrag.y < beforeWork.y - 0.02, 'dragging the circle moves the crop up: ' + JSON.stringify({ beforeWork, afterDrag }));
        const wrapBox = await page.locator('#profile-crop-canvas-wrap').boundingBox();
        await page.mouse.move(wrapBox.x + wrapBox.width / 2, wrapBox.y + wrapBox.height / 2);
        await page.mouse.wheel(0, -400);
        const afterZoom = await page.evaluate(() => pixlyProfileCrop.cropWork && { x: pixlyProfileCrop.cropWork.x, y: pixlyProfileCrop.cropWork.y, w: pixlyProfileCrop.cropWork.w, h: pixlyProfileCrop.cropWork.h });
        a.ok(afterZoom.w < afterDrag.w - 0.005, 'mouse wheel zooms the crop in: ' + JSON.stringify({ afterDrag, afterZoom }));
        assertFit(await measure(), photos[0].aspect, '1280 portrait after drag/zoom');
        await assertExportMatches('1280 dragged crop');

        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(150);
        assertFit(await measure(), photos[0].aspect, 'resized 1280 -> 390 portrait');
        await assertExportMatches('resized 390 dragged crop');
        await closeCrop();
      }
    }
  ]
};
