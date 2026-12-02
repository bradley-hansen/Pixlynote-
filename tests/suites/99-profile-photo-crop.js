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
    }
  ]
};
