'use strict';

/**
 * Create-wizard photo preview must show the whole photo (portrait and landscape)
 * at the correct aspect, including photos with EXIF orientation. The posted
 * image is not pre-cropped; feed/grid may still use the intended square cover crop.
 */

const fs = require('fs');
const path = require('path');

const FIX = path.join(__dirname, '..', 'fixtures', 'photo-preview-render');
const AFTER_SHOTS = path.join(__dirname, '..', '..', '..', 'photo-preview-render-notes', 'shots', 'after');

const PHOTOS = {
  portrait: { file: 'portrait-3x4.jpg', aspect: 900 / 1200, kind: 'portrait' },
  landscape: { file: 'landscape-16x9.jpg', aspect: 1600 / 900, kind: 'landscape' },
  exif6: { file: 'portrait-exif6.jpg', aspect: 800 / 1200, kind: 'exif-portrait' }
};

const VIEWPORTS = [
  { width: 390, height: 844, label: '390' },
  { width: 1280, height: 800, label: '1280' }
];

const MODES = [
  { mode: 'post', label: 'grid-post' },
  { mode: 'story', label: 'story' },
  { mode: 'highlight', label: 'highlight' }
];

const ASPECT_TOL = 0.04;
const CYAN = { r: 0x22, g: 0xd3, b: 0xee };
const MAGENTA = { r: 0xe8, g: 0x79, b: 0xf9 };
const RED = { r: 0xe1, g: 0x1d, b: 0x48 };
const GREEN = { r: 0x16, g: 0xa3, b: 0x4a };
const BLUE = { r: 0x25, g: 0x63, b: 0xeb };
const YELLOW = { r: 0xfa, g: 0xcc, b: 0x15 };

function fileFor(name) {
  const p = path.join(FIX, name);
  return { name, mimeType: 'image/jpeg', buffer: fs.readFileSync(p) };
}

async function openCreate(page, mode) {
  await page.evaluate((m) => {
    try { if (typeof closePhotoReview === 'function') closePhotoReview(); } catch (e) {}
    if (typeof openCreatePostModal === 'function') openCreatePostModal(m || 'post');
    if (typeof clearCreateWizardImage === 'function') clearCreateWizardImage();
  }, mode || 'post');
  await page.waitForSelector('#modal-create-post:not(.hidden)', { timeout: 5000 });
}

async function pickIntoWizard(page, file) {
  await page.setInputFiles('#create-file-upload', file);
  await page.waitForSelector('#photo-review-overlay:not(.hidden)', { timeout: 8000 });
  await page.click('#btn-photo-review-next');
  await page.waitForFunction(() => {
    const el = document.getElementById('photo-review-overlay');
    return !el || el.classList.contains('hidden') || el.style.display === 'none';
  }, null, { timeout: 5000 });
  await page.waitForFunction(() => {
    const img = document.getElementById('create-preview-img');
    return !!(img && img.complete && img.naturalWidth > 1 && img.src && img.src.startsWith('data:image/') && !img.src.startsWith('data:image/svg+xml'));
  }, null, { timeout: 5000 });
}

async function closeCreate(page) {
  await page.evaluate(() => {
    try { if (typeof closePhotoReview === 'function') closePhotoReview(); } catch (e) {}
    try { if (typeof closeCreatePostModal === 'function') closeCreatePostModal(); } catch (e) {}
  });
}

async function measure(page) {
  return page.evaluate(() => {
    const img = document.getElementById('create-preview-img');
    const box = document.getElementById('create-preview-box');
    if (!img || !box) return null;
    const ir = img.getBoundingClientRect();
    const br = box.getBoundingClientRect();
    const cs = window.getComputedStyle(img);
    const clipped = ir.left < br.left - 1.5 || ir.right > br.right + 1.5 || ir.top < br.top - 1.5 || ir.bottom > br.bottom + 1.5;
    return {
      naturalW: img.naturalWidth,
      naturalH: img.naturalHeight,
      naturalAspect: img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0,
      imgW: ir.width,
      imgH: ir.height,
      imgAspect: ir.height ? ir.width / ir.height : 0,
      boxW: br.width,
      boxH: br.height,
      boxAspect: br.height ? br.width / br.height : 0,
      objectFit: cs.objectFit,
      objectPosition: cs.objectPosition,
      clipped,
      selected: !!(window.state && state.selectedCreateImage)
    };
  });
}

async function analyzeImgScreenshot(page) {
  const buf = await page.locator('#create-preview-img').screenshot();
  return page.evaluate((b64) => new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => {
      const c = document.createElement('canvas');
      c.width = im.naturalWidth;
      c.height = im.naturalHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(im, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      function near(i, col, tol) {
        return Math.abs(data[i] - col.r) <= tol && Math.abs(data[i + 1] - col.g) <= tol && Math.abs(data[i + 2] - col.b) <= tol;
      }
      function sampleBand(y0, y1, col) {
        let hits = 0, n = 0;
        const x0 = Math.round(c.width * 0.2);
        const x1 = Math.round(c.width * 0.8);
        const ya = Math.max(0, y0);
        const yb = Math.min(c.height, y1);
        for (let y = ya; y < yb; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * c.width + x) * 4;
            n++;
            if (near(i, col, 48)) hits++;
          }
        }
        return n ? hits / n : 0;
      }
      const topPad = Math.max(2, Math.round(c.height * 0.1));
      const botPad = Math.max(2, Math.round(c.height * 0.1));
      resolve({
        shotW: c.width,
        shotH: c.height,
        contentAspect: c.height ? c.width / c.height : 0,
        cyanTop: sampleBand(0, topPad, { r: 0x22, g: 0xd3, b: 0xee }),
        magentaBottom: sampleBand(c.height - botPad, c.height, { r: 0xe8, g: 0x79, b: 0xf9 })
      });
    };
    im.onerror = () => reject(new Error('preview screenshot decode failed'));
    im.src = 'data:image/png;base64,' + b64;
  }), buf.toString('base64'));
}

async function sampleDataUrlCorners(page, src) {
  return page.evaluate((src) => new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => {
      const c = document.createElement('canvas');
      c.width = im.naturalWidth;
      c.height = im.naturalHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(im, 0, 0);
      const s = Math.max(4, Math.round(Math.min(c.width, c.height) / 16));
      function avg(x, y) {
        const d = ctx.getImageData(x, y, s, s).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
        return { r: r / n, g: g / n, b: b / n };
      }
      resolve({
        w: c.width,
        h: c.height,
        tl: avg(0, 0),
        tr: avg(c.width - s, 0),
        bl: avg(0, c.height - s),
        br: avg(c.width - s, c.height - s)
      });
    };
    im.onerror = () => reject(new Error('data url decode failed'));
    im.src = src;
  }), src);
}

function colorNear(sample, col, tol, label) {
  const ok = Math.abs(sample.r - col.r) <= tol && Math.abs(sample.g - col.g) <= tol && Math.abs(sample.b - col.b) <= tol;
  return { ok, label, sample, col };
}

function assertAspect(a, got, expected, label) {
  a.ok(Math.abs(got - expected) < ASPECT_TOL, label + ': aspect ' + got + ' expected ' + expected);
}

module.exports = {
  name: 'Create wizard photo preview render',
  tests: [
    {
      name: 'Create preview shows the whole portrait and landscape photo (object-fit contain, bounding-box ratios) at 390 and 1280 for Grid Post, Story and Highlight',
      accounts: ['personal'],
      covers: ['el:#create-preview-box', 'el:#create-preview-img', 'el:#create-file-upload', 'el:#create-mode-tab-post', 'el:#create-mode-tab-story', 'el:#create-mode-tab-highlight', 'el:#choose-photo-label', 'handler:setCreateWizardMode', 'listener:#create-file-upload:change'],
      async run({ page, h, a }) {
        fs.mkdirSync(AFTER_SHOTS, { recursive: true });
        await h.gotoMainTab(page, 'feed');
        try { await h.hideToasts(page); } catch (e) {}

        for (const vp of VIEWPORTS) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          for (const { mode, label: modeLabel } of MODES) {
            for (const key of ['portrait', 'landscape']) {
              const photo = PHOTOS[key];
              const tag = modeLabel + '-' + photo.kind + '-' + vp.label;
              await openCreate(page, mode);
              await pickIntoWizard(page, fileFor(photo.file));
              await page.waitForTimeout(80);

              const m = await measure(page);
              a.ok(m && m.imgW > 8 && m.imgH > 8, tag + ': preview is visible: ' + JSON.stringify(m));
              a.equal(m.objectFit, 'contain', tag + ': object-fit is contain (fails without the fix, which used cover): ' + JSON.stringify(m));
              a.ok(!m.clipped, tag + ': preview image is not clipped by the box: ' + JSON.stringify(m));
              assertAspect(a, m.imgAspect, photo.aspect, tag + ' img bounding box');
              assertAspect(a, m.naturalAspect, photo.aspect, tag + ' natural (uploaded) image');
              // Failing-without-fix: cover made the img box match the short wide preview box, not the photo.
              a.ok(Math.abs(m.imgAspect - m.boxAspect) > 0.08 || Math.abs(photo.aspect - m.boxAspect) < ASPECT_TOL,
                tag + ': preview is not stretched/cropped to the box: ' + JSON.stringify(m));

              const painted = await analyzeImgScreenshot(page);
              a.ok(painted.shotW > 8 && painted.shotH > 8, tag + ': painted photo is visible: ' + JSON.stringify(painted));
              assertAspect(a, painted.contentAspect, photo.aspect, tag + ' painted preview');
              if (key === 'portrait') {
                a.ok(painted.cyanTop > 0.15, tag + ': portrait top cyan bar is visible (fails when cover crops the ends): ' + JSON.stringify(painted));
                a.ok(painted.magentaBottom > 0.15, tag + ': portrait bottom magenta bar is visible (fails when cover crops the ends): ' + JSON.stringify(painted));
              }

              const modalShot = path.join(AFTER_SHOTS, tag + '.png');
              const boxShot = path.join(AFTER_SHOTS, tag + '-box.png');
              await page.locator('#modal-create-post > div').first().screenshot({ path: modalShot });
              await page.locator('#create-preview-box').screenshot({ path: boxShot });
              a.ok(fs.existsSync(modalShot) && fs.statSync(modalShot).size > 1000, tag + ': website modal screenshot saved');
              a.ok(fs.existsSync(boxShot) && fs.statSync(boxShot).size > 1000, tag + ': website preview-box screenshot saved');

              await closeCreate(page);
            }
          }
        }
      }
    },
    {
      name: 'Create preview and compressImage honor EXIF orientation 6 (portrait camera photo is upright, not mirrored or sideways)',
      accounts: ['personal'],
      covers: ['el:#create-preview-img', 'el:#create-file-upload', 'el:#create-camera-upload', 'handler:openCreateCamera', 'listener:#create-camera-upload:change'],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        try { await h.hideToasts(page); } catch (e) {}

        const exifDiag = await page.evaluate(async (b64) => {
          const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const file = new File([bin], 'portrait-exif6.jpg', { type: 'image/jpeg' });
          const load = (src) => new Promise((resolve, reject) => {
            const im = new Image();
            im.onload = () => resolve({ w: im.naturalWidth, h: im.naturalHeight });
            im.onerror = reject;
            im.src = src;
          });
          let bitmap = null;
          try {
            const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
            bitmap = { w: bmp.width, h: bmp.height };
            bmp.close();
          } catch (e) { bitmap = { error: String(e) }; }
          const compressed = await new Promise((resolve) => {
            compressImage(file, (dataUrl) => resolve(dataUrl), 800);
          });
          const dims = await load(compressed);
          return { bitmap, compressed, dims };
        }, fileFor(PHOTOS.exif6.file).buffer.toString('base64'));

        a.ok(exifDiag.bitmap && exifDiag.bitmap.h > exifDiag.bitmap.w, 'createImageBitmap honors EXIF 6 as portrait: ' + JSON.stringify(exifDiag.bitmap));
        a.ok(exifDiag.dims.h > exifDiag.dims.w, 'compressImage output is portrait (not sideways): ' + JSON.stringify(exifDiag.dims));
        assertAspect(a, exifDiag.dims.w / exifDiag.dims.h, 800 / 1200, 'compressImage aspect');

        // After rotate 90 CW: displayed TL=stored BL=blue, TR=stored TL=red, BL=stored BR=yellow, BR=stored TR=green
        const corners = await sampleDataUrlCorners(page, exifDiag.compressed);
        const checks = [
          colorNear(corners.tl, BLUE, 45, 'TL blue'),
          colorNear(corners.tr, RED, 45, 'TR red'),
          colorNear(corners.bl, YELLOW, 45, 'BL yellow'),
          colorNear(corners.br, GREEN, 45, 'BR green')
        ];
        a.ok(checks.every((c) => c.ok), 'EXIF 6 corners are rotated correctly (not mirrored): ' + JSON.stringify({ corners, checks }));

        await openCreate(page, 'post');
        await pickIntoWizard(page, fileFor(PHOTOS.exif6.file));
        const m = await measure(page);
        a.equal(m.objectFit, 'contain', 'EXIF preview uses object-fit contain');
        a.ok(m.naturalH > m.naturalW, 'wizard preview source is portrait after EXIF: ' + JSON.stringify(m));
        assertAspect(a, m.imgAspect, 800 / 1200, 'EXIF preview bounding box');
        assertAspect(a, m.naturalAspect, 800 / 1200, 'EXIF preview natural aspect');
        a.ok(!m.clipped, 'EXIF preview is not clipped: ' + JSON.stringify(m));

        fs.mkdirSync(AFTER_SHOTS, { recursive: true });
        await page.locator('#modal-create-post > div').first().screenshot({ path: path.join(AFTER_SHOTS, 'grid-post-exif6-390.png') });
        await page.locator('#create-preview-box').screenshot({ path: path.join(AFTER_SHOTS, 'grid-post-exif6-390-box.png') });
        await closeCreate(page);
      }
    },
    {
      name: 'Posted photo stays full-frame and undistorted; feed/grid keep the intended square object-fit cover crop; community presets still look correct in the preview',
      accounts: ['personal'],
      covers: ['el:#btn-submit-post', 'el:#preset-thumbs', 'listener:.select-preset-img:click'],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        try { await h.hideToasts(page); } catch (e) {}

        await openCreate(page, 'post');
        // Community presets: pick the first thumb and confirm the preview is contained, not stretched.
        const preset = await page.evaluate(() => {
          const thumb = document.querySelector('#preset-thumbs .select-preset-img img, #preset-thumbs .select-preset-img');
          const clickable = document.querySelector('#preset-thumbs .select-preset-img');
          if (clickable) clickable.click();
          const img = document.getElementById('create-preview-img');
          return {
            src: img ? img.src : '',
            path: clickable ? (clickable.getAttribute('data-img-path') || '') : '',
            thumbPresent: !!clickable
          };
        });
        a.ok(preset.thumbPresent && preset.src, 'clicking a community preset updates the preview: ' + JSON.stringify(preset));
        await page.waitForFunction(() => {
          const img = document.getElementById('create-preview-img');
          return img && img.complete && img.naturalWidth > 1;
        }, null, { timeout: 4000 });
        const presetMeas = await measure(page);
        a.equal(presetMeas.objectFit, 'contain', 'preset preview uses object-fit contain');
        a.ok(!presetMeas.clipped, 'preset preview is not clipped: ' + JSON.stringify(presetMeas));
        assertAspect(a, presetMeas.imgAspect, presetMeas.naturalAspect, 'preset preview bounding box matches the preset image');

        // Now upload a portrait and post it.
        await pickIntoWizard(page, fileFor(PHOTOS.portrait.file));
        const beforePost = await page.evaluate(() => ({
          selected: (state && state.selectedCreateImage) || '',
          count: (state.posts || []).length
        }));
        a.ok(beforePost.selected.startsWith('data:image/jpeg'), 'wizard holds a JPEG ready to post');

        const postedDims = await page.evaluate((src) => new Promise((resolve) => {
          const im = new Image();
          im.onload = () => resolve({ w: im.naturalWidth, h: im.naturalHeight });
          im.onerror = () => resolve({ w: 0, h: 0 });
          im.src = src;
        }), beforePost.selected);
        a.ok(postedDims.h > postedDims.w, 'photo that will be posted is still portrait: ' + JSON.stringify(postedDims));
        assertAspect(a, postedDims.w / postedDims.h, 900 / 1200, 'posted JPEG aspect (not squashed or pre-cropped)');

        await page.click('#btn-submit-post');
        await page.waitForFunction((prev) => (state.posts || []).length > prev, beforePost.count, { timeout: 5000 });

        const postedSrc = await page.evaluate(() => ((state.posts || [])[0] || {}).image || '');
        a.ok(postedSrc && postedSrc === beforePost.selected, 'the posted image is the full compressed photo, not a cropped preview');

        await page.waitForSelector('#profile-grid .profile-post-tile img', { timeout: 5000 });
        const gridInfo = await page.evaluate(() => {
          const tile = document.querySelector('#profile-grid .profile-post-tile');
          const img = tile ? tile.querySelector('img') : null;
          const tr = tile ? tile.getBoundingClientRect() : null;
          const ics = img ? window.getComputedStyle(img) : null;
          return {
            tileAspect: tr && tr.height ? tr.width / tr.height : 0,
            objectFit: ics ? ics.objectFit : '',
            srcMatches: !!(img && img.src && img.src.slice(0, 32) === (((state.posts || [])[0] || {}).image || '').slice(0, 32))
          };
        });
        a.ok(Math.abs(gridInfo.tileAspect - 1) < 0.08, 'profile grid keeps the intended square crop: ' + JSON.stringify(gridInfo));
        a.equal(gridInfo.objectFit, 'cover', 'profile grid uses object-fit cover for the intended square crop');

        await h.gotoMainTab(page, 'feed');
        await page.waitForSelector('.post-image-wrapper img', { timeout: 5000 });
        const feedInfo = await page.evaluate(() => {
          const wrap = document.querySelector('.post-image-wrapper');
          const img = wrap ? wrap.querySelector('img') : null;
          const wr = wrap ? wrap.getBoundingClientRect() : null;
          const ics = img ? window.getComputedStyle(img) : null;
          return {
            wrapAspect: wr && wr.height ? wr.width / wr.height : 0,
            objectFit: ics ? ics.objectFit : ''
          };
        });
        a.ok(Math.abs(feedInfo.wrapAspect - 1) < 0.08, 'feed media stays the intended square crop: ' + JSON.stringify(feedInfo));
        a.equal(feedInfo.objectFit, 'cover', 'feed uses object-fit cover for the intended square crop');
        await closeCreate(page);
      }
    },
    {
      name: 'Camera capture uses the same whole-photo preview path as the library upload',
      accounts: ['personal'],
      covers: ['el:#btn-create-camera', 'el:#create-camera-upload', 'handler:openCreateCamera'],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        try { await h.hideToasts(page); } catch (e) {}
        await openCreate(page, 'post');
        await page.setInputFiles('#create-camera-upload', fileFor(PHOTOS.portrait.file));
        await page.waitForSelector('#photo-review-overlay:not(.hidden)', { timeout: 8000 });
        const reviewFit = await page.evaluate(() => {
          const img = document.getElementById('photo-review-img');
          if (!img) return null;
          const cs = window.getComputedStyle(img);
          const r = img.getBoundingClientRect();
          return { objectFit: cs.objectFit, w: r.width, h: r.height, aspect: r.height ? r.width / r.height : 0, naturalW: img.naturalWidth, naturalH: img.naturalHeight };
        });
        a.ok(reviewFit && reviewFit.w > 8, 'camera review shows the photo: ' + JSON.stringify(reviewFit));
        a.equal(reviewFit.objectFit, 'contain', 'camera review uses object-fit contain');
        await page.click('#btn-photo-review-next');
        await page.waitForFunction(() => {
          const img = document.getElementById('create-preview-img');
          return !!(img && img.naturalWidth > 1 && img.src && img.src.startsWith('data:image/') && !img.src.startsWith('data:image/svg+xml'));
        }, null, { timeout: 5000 });
        const m = await measure(page);
        a.equal(m.objectFit, 'contain', 'camera path wizard preview uses contain');
        assertAspect(a, m.imgAspect, 900 / 1200, 'camera path portrait bounding box');
        a.ok(!m.clipped, 'camera path preview is not clipped');
        await closeCreate(page);
      }
    }
  ]
};
