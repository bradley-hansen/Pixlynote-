'use strict';

/**
 * COS-72: more filters, a working Crop tool, and a Date & time lock-screen
 * stamp that is baked into the posted JPEG (with crop and filters).
 */

async function makePhoto(page, w, h) {
  const b64 = await page.evaluate(({ w, h }) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#ff3b30'); g.addColorStop(0.5, '#34c759'); g.addColorStop(1, '#007aff');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#ffcc00'; ctx.beginPath(); ctx.arc(w / 2, h / 2, Math.min(w, h) / 4, 0, Math.PI * 2); ctx.fill();
    return c.toDataURL('image/png').split(',')[1];
  }, { w, h });
  return { name: 'sample-photo.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') };
}

function jpegWithExif(dateStr) {
  // Minimal SOI + APP1 Exif with IFD0 DateTime (0x0132) = "YYYY:MM:DD HH:MM:SS"
  const ascii = Buffer.from(dateStr + '\0', 'ascii');
  const tiff = Buffer.alloc(8 + 2 + 12 + 4 + ascii.length);
  tiff.write('II'); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0132, 10);
  tiff.writeUInt16LE(2, 12);
  tiff.writeUInt32LE(ascii.length, 14);
  const dataOff = 8 + 2 + 12 + 4;
  tiff.writeUInt32LE(dataOff, 18);
  tiff.writeUInt32LE(0, 22);
  ascii.copy(tiff, dataOff);
  const app = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff]);
  const size = app.length + 2;
  const head = Buffer.from([0xFF, 0xD8, 0xFF, 0xE1, (size >> 8) & 0xFF, size & 0xFF]);
  return Buffer.concat([head, app, Buffer.from([0xFF, 0xD9])]);
}

async function openCreate(page, mode) {
  await page.evaluate((m) => { if (typeof openCreatePostModal === 'function') openCreatePostModal(m); }, mode || 'post');
  await page.waitForSelector('#modal-create-post:not(.hidden)', { timeout: 4000 });
  await page.evaluate(() => { if (typeof clearCreateWizardImage === 'function') clearCreateWizardImage(); });
}

async function pickToReview(page, selector, file) {
  await page.setInputFiles(selector, file);
  await page.waitForSelector('#photo-review-overlay:not(.hidden)', { timeout: 5000 });
  await page.waitForFunction(() => !!(window.pixlyPhotoEdit && window.pixlyPhotoEdit.original), null, { timeout: 5000 });
}

async function openEditor(page) {
  await page.click('#btn-photo-review-edit');
  await page.waitForSelector('#photo-edit-overlay:not(.hidden)', { timeout: 4000 });
  await page.waitForFunction(() => {
    const c = document.getElementById('photo-edit-canvas');
    return c && c.width > 1 && c.dataset.filter;
  }, null, { timeout: 5000 });
}

async function waitCanvas(page) {
  await page.waitForFunction(() => {
    const c = document.getElementById('photo-edit-canvas');
    return c && c.width > 1;
  }, null, { timeout: 5000 });
}

function imgMeta(page, src) {
  return page.evaluate((s) => new Promise((res) => {
    const i = new Image();
    i.onload = () => {
      const c = document.createElement('canvas');
      c.width = i.naturalWidth; c.height = i.naturalHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(i, 0, 0);
      const bandH = Math.max(4, Math.round(c.height * 0.28));
      const band = ctx.getImageData(0, 0, c.width, bandH).data;
      let white = 0, maxChroma = 0, n = 0;
      for (let p = 0; p < band.length; p += 4) {
        const r = band[p], g = band[p + 1], b = band[p + 2];
        if (r > 230 && g > 230 && b > 230) white++;
        n++;
      }
      const all = ctx.getImageData(0, 0, c.width, c.height).data;
      let sumR = 0, sumB = 0, m = 0;
      for (let p = 0; p < all.length; p += 4 * 17) {
        const r = all[p], g = all[p + 1], b = all[p + 2];
        maxChroma = Math.max(maxChroma, Math.max(r, g, b) - Math.min(r, g, b));
        sumR += r; sumB += b; m++;
      }
      res({ w: c.width, h: c.height, topWhite: white, topN: n, maxChroma, avgR: sumR / m, avgB: sumB / m });
    };
    i.onerror = () => res({ w: 0, h: 0, topWhite: 0, topN: 1, maxChroma: 0 });
    i.src = s;
  }), src);
}

const STAMP_MS = new Date(2026, 10, 25, 8, 39, 0).getTime();

const CROP_COVERS = [
  'el:#btn-photo-tool-crop', 'el:#photo-edit-panel-crop', 'el:#photo-crop-ratios',
  'el:#btn-photo-crop-ratio-free', 'el:#btn-photo-crop-ratio-1-1', 'el:#btn-photo-crop-ratio-4-5', 'el:#btn-photo-crop-ratio-16-9',
  'el:#btn-photo-crop-apply', 'el:#btn-photo-crop-cancel', 'el:#photo-crop-note', 'el:#photo-crop-overlay', 'el:#photo-crop-box',
  'el:#photo-edit-stage', 'el:#btn-photo-stamp',
  'handler:setPhotoEditTool', 'handler:setPhotoCropRatio', 'handler:applyPhotoCrop', 'handler:cancelPhotoCrop',
  'handler:togglePhotoDateStamp', 'handler:donePhotoEdit', 'handler:cancelPhotoEdit', 'handler:photoReviewNext',
  'handler:renderPhotoEdit', 'handler:openPhotoEditor'
];

module.exports = {
  name: 'Photo editor crop and date stamp',
  tests: [
    {
      name: 'Photo editor: new filters and a Date & time tile (off by default) sit in the filter row',
      accounts: ['personal'],
      covers: CROP_COVERS,
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        await openCreate(page, 'post');
        await pickToReview(page, '#create-file-upload', await makePhoto(page, 640, 480));
        await openEditor(page);
        const ui = await page.evaluate(() => {
          const names = Array.from(document.querySelectorAll('#photo-filter-row .photo-filter-thumb .photo-filter-name')).map((el) => el.textContent.trim());
          const stamp = document.getElementById('btn-photo-stamp');
          return {
            names,
            dots: document.querySelectorAll('#photo-filter-dots [data-dot]').length,
            stampLabel: stamp ? stamp.textContent.replace(/\s+/g, ' ').trim() : '',
            stampPressed: stamp ? stamp.getAttribute('aria-pressed') : null,
            tools: ['filter', 'crop', 'ai'].map((k) => !!(document.getElementById('btn-photo-tool-' + k))),
            stampDraft: !!(pixlyPhotoEdit.draft && pixlyPhotoEdit.draft.stamp)
          };
        });
        a.equal(ui.names[0], 'Original', 'Original is still first');
        a.ok(ui.names.includes('Citrus') && ui.names.includes('Ember') && ui.names.includes('Mist') && ui.names.includes('Forest') && ui.names.includes('Porcelain'), 'new finished filters are in the row: ' + ui.names.join(', '));
        a.ok(ui.names.includes('Pixly Bloom') && ui.names.includes('Puppy ears'), 'existing filters are still present');
        a.equal(ui.dots, ui.names.length, 'one dot per color/ears filter, not including the stamp tile');
        a.ok(/Date & time/.test(ui.stampLabel), 'Date & time tile is in the filter row: ' + JSON.stringify(ui.stampLabel));
        a.equal(ui.stampPressed, 'false', 'Date & time is off by default');
        a.equal(ui.stampDraft, false, 'draft.stamp is off by default');
        a.ok(ui.tools.every(Boolean), 'Filter, Crop and AI tools are present');
      }
    },
    {
      name: 'Photo editor: Crop apply/cancel, ratios, drag handles, and a tiny crop is rejected; Cancel discards the crop',
      accounts: ['personal'],
      covers: CROP_COVERS,
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        await openCreate(page, 'post');
        const photo = await makePhoto(page, 800, 600);
        await pickToReview(page, '#create-file-upload', photo);
        const original = await page.evaluate(() => pixlyPhotoEdit.original);
        await openEditor(page);

        await page.click('#btn-photo-tool-crop');
        await page.waitForSelector('#photo-edit-panel-crop:not(.hidden)', { timeout: 3000 });
        a.ok(await page.evaluate(() => !document.getElementById('photo-crop-overlay').classList.contains('hidden')), 'crop overlay is shown');

        await page.click('#btn-photo-crop-ratio-1-1');
        const pixelAspect = () => page.evaluate(() => {
          const c = pixlyPhotoEdit.cropWork;
          const can = document.getElementById('photo-edit-canvas');
          if (!c || !can) return { ratio: c && c.ratio, aspect: 0 };
          return { ratio: c.ratio, aspect: (c.w * can.width) / (c.h * can.height), w: c.w, h: c.h, cw: can.width, ch: can.height };
        });
        const square = await pixelAspect();
        const squareOk = await page.evaluate(() => applyPhotoCrop());
        a.equal(square.ratio, '1:1', '1:1 ratio is selected');
        a.ok(Math.abs(square.aspect - 1) < 0.02, '1:1 work rect is square in pixels: ' + JSON.stringify(square));
        square.ok = squareOk;
        a.ok(square.ok, 'Apply accepts a 1:1 crop');
        await page.waitForFunction(() => document.getElementById('photo-edit-canvas') && document.getElementById('photo-edit-canvas').dataset.crop === '1', null, { timeout: 4000 });
        const afterSquare = await page.evaluate(() => ({ w: document.getElementById('photo-edit-canvas').width, h: document.getElementById('photo-edit-canvas').height, crop: pixlyPhotoEdit.draft.crop }));
        a.ok(Math.abs(afterSquare.w / afterSquare.h - 1) < 0.03, 'preview after Apply is square: ' + JSON.stringify(afterSquare));

        await page.click('#btn-photo-tool-crop');
        await page.click('#btn-photo-crop-ratio-4-5');
        const r45 = await pixelAspect();
        const r45ok = await page.evaluate(() => applyPhotoCrop());
        a.equal(r45.ratio, '4:5', '4:5 ratio is selected');
        a.ok(Math.abs(r45.aspect - 0.8) < 0.03, '4:5 work rect matches 4:5 in pixels: ' + JSON.stringify(r45));
        a.ok(r45ok, 'Apply accepts 4:5');
        await waitCanvas(page);
        // The preview re-renders asynchronously (the crop tool showed the uncropped photo a moment ago), so wait for
        // the cropped render to land. The assertion below is unchanged: a preview that never becomes 4:5 still fails.
        await page.waitForFunction(() => {
          const c = document.getElementById('photo-edit-canvas');
          return !!c && c.height > 0 && Math.abs(c.width / c.height - 0.8) < 0.04;
        }, null, { timeout: 5000 }).catch(() => {});
        const after45 = await page.evaluate(() => ({ w: document.getElementById('photo-edit-canvas').width, h: document.getElementById('photo-edit-canvas').height }));
        a.ok(Math.abs(after45.w / after45.h - 0.8) < 0.04, 'preview after 4:5 is 4:5: ' + JSON.stringify(after45));

        await page.click('#btn-photo-tool-crop');
        await page.click('#btn-photo-crop-ratio-16-9');
        const r169 = await pixelAspect();
        const r169ok = await page.evaluate(() => applyPhotoCrop());
        a.ok(Math.abs(r169.aspect - 16 / 9) < 0.04, '16:9 work rect matches 16:9 in pixels: ' + JSON.stringify(r169));
        a.ok(r169ok, 'Apply accepts 16:9');

        await page.click('#btn-photo-tool-crop');
        await page.click('#btn-photo-crop-ratio-free');
        // Drag the SE handle inward with a mouse pointer, then a touch pointer.
        const beforeDrag = await page.evaluate(() => pixlyPhotoEdit.cropWork && { w: pixlyPhotoEdit.cropWork.w, h: pixlyPhotoEdit.cropWork.h });
        const se = page.locator('#photo-crop-box [data-handle="se"]');
        const box = page.locator('#photo-crop-box');
        const seBox = await se.boundingBox();
        const boxBox = await box.boundingBox();
        a.ok(seBox && boxBox, 'crop handles have a hit target');
        await page.mouse.move(seBox.x + seBox.width / 2, seBox.y + seBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(boxBox.x + boxBox.width * 0.6, boxBox.y + boxBox.height * 0.6, { steps: 6 });
        await page.mouse.up();
        const afterMouse = await page.evaluate(() => pixlyPhotoEdit.cropWork && { w: pixlyPhotoEdit.cropWork.w, h: pixlyPhotoEdit.cropWork.h });
        a.ok(afterMouse.w < beforeDrag.w - 0.02 && afterMouse.h < beforeDrag.h - 0.02, 'mouse drag on a handle shrinks the crop: ' + JSON.stringify({ beforeDrag, afterMouse }));

        // Touch uses the same pointer-event handlers as the mouse (the test harness
        // context does not enable Playwright's touchscreen).
        const wrap = await page.evaluate(() => {
          const b = document.querySelector('#photo-crop-box [data-handle="se"]').getBoundingClientRect();
          return { cx: b.x + b.width / 2, cy: b.y + b.height / 2 };
        });
        await page.evaluate(({ cx, cy }) => {
          const el = document.querySelector('#photo-crop-box [data-handle="se"]');
          el.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true, pointerId: 2, clientX: cx, clientY: cy, buttons: 1 }));
          el.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'touch', bubbles: true, pointerId: 2, clientX: cx - 30, clientY: cy - 20, buttons: 1 }));
          el.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', bubbles: true, pointerId: 2, clientX: cx - 30, clientY: cy - 20 }));
        }, wrap);
        const afterTouch = await page.evaluate(() => pixlyPhotoEdit.cropWork && { w: +pixlyPhotoEdit.cropWork.w.toFixed(4), h: +pixlyPhotoEdit.cropWork.h.toFixed(4) });
        a.ok(afterTouch.w !== afterMouse.w || afterTouch.h !== afterMouse.h, 'touch drag also moves a crop handle: ' + JSON.stringify({ afterMouse, afterTouch }));

        const mid = await page.evaluate(() => pixlyCopyCrop ? pixlyCopyCrop(pixlyPhotoEdit.cropWork) : { ...pixlyPhotoEdit.cropWork });
        await page.evaluate((c) => {
          pixlyPhotoEdit.cropWork = { x: 0.4, y: 0.4, w: 0.8, h: 0.8, ratio: 'free' };
          cancelPhotoCrop();
        }, mid);
        const afterCancelCrop = await page.evaluate(() => pixlyPhotoEdit.cropWork);
        // cancel restores the last *applied* draft crop (16:9 from earlier), not the in-progress free drag
        a.ok(afterCancelCrop, 'Cancel crop restores a rectangle');
        const cancelAspect = await page.evaluate((c) => {
          const can = document.getElementById('photo-edit-canvas');
          return (c.w * can.width) / (c.h * can.height);
        }, afterCancelCrop);
        a.ok(Math.abs(cancelAspect - 16 / 9) < 0.05, 'Cancel crop restores the last applied 16:9 ratio: ' + JSON.stringify({ afterCancelCrop, cancelAspect }));

        // Tiny crop is rejected and the previous crop is kept.
        const kept = await page.evaluate(() => {
          const before = pixlyPhotoEdit.draft.crop ? { ...pixlyPhotoEdit.draft.crop } : null;
          pixlyPhotoEdit.cropWork = { x: 0.5, y: 0.5, w: 0.01, h: 0.01, ratio: 'free' };
          const ok = applyPhotoCrop();
          const note = (document.getElementById('photo-crop-note') || {}).textContent || '';
          return { ok, note, before, after: pixlyPhotoEdit.draft.crop };
        });
        a.equal(kept.ok, false, 'tiny crop is rejected');
        a.ok(/too small/i.test(kept.note), 'tiny crop explains itself: ' + JSON.stringify(kept.note));
        a.ok(kept.after && Math.abs(kept.after.w - kept.before.w) < 0.001, 'tiny crop leaves the previous crop in place');

        // Editor Cancel discards an uncommitted editor session? We'll Apply a 1:1, then Cancel the editor without Done.
        await page.click('#btn-photo-tool-crop');
        await page.click('#btn-photo-crop-ratio-1-1');
        await page.evaluate(() => applyPhotoCrop());
        await waitCanvas(page);
        await page.click('#btn-photo-edit-cancel');
        await page.waitForSelector('#photo-edit-overlay', { state: 'hidden', timeout: 3000 }).catch(() => {});
        const afterEditorCancel = await page.evaluate(() => ({
          applied: pixlyPhotoEdit.applied.crop,
          current: pixlyPhotoEdit.current
        }));
        a.equal(afterEditorCancel.applied, null, 'Cancel on Edit photo discards the crop');
        a.equal(afterEditorCancel.current, original, 'Cancel leaves the review photo uncropped');
      }
    },
    {
      name: 'Photo editor: Date & time stamp uses the taken moment, is baked with crop and filters, and Next posts that JPEG',
      accounts: ['personal'],
      covers: CROP_COVERS,
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 1280, height: 800 });
        await h.gotoMainTab(page, 'feed');
        await openCreate(page, 'post');
        await pickToReview(page, '#create-file-upload', await makePhoto(page, 900, 600));
        const original = await page.evaluate(() => pixlyPhotoEdit.original);
        const fmt = await page.evaluate((ms) => pixlyFormatPhotoStamp(ms), STAMP_MS);
        a.equal(fmt.dateLine, 'Wednesday, 25 November', 'stamp date matches the lock-screen style');
        a.equal(fmt.timeLine, '8:39', 'stamp time matches the lock-screen style');

        await openEditor(page);
        await page.evaluate((ms) => { pixlyPhotoEdit.takenAt = ms; pixlyPhotoEdit.draft.takenAt = ms; }, STAMP_MS);
        a.equal(await page.evaluate(() => document.getElementById('btn-photo-stamp').getAttribute('aria-pressed')), 'false', 'stamp starts off');
        await page.click('#btn-photo-stamp');
        await page.waitForFunction(() => document.getElementById('photo-edit-canvas') && document.getElementById('photo-edit-canvas').dataset.stamp === '1', null, { timeout: 4000 });
        a.equal(await page.evaluate(() => pixlyPhotoEdit.draft.stamp), true, 'tapping the tile turns the stamp on');

        await page.evaluate(() => selectPhotoFilter('ink'));
        await page.waitForFunction(() => document.getElementById('photo-edit-canvas').dataset.filter === 'ink', null, { timeout: 4000 });

        await page.click('#btn-photo-tool-crop');
        await page.click('#btn-photo-crop-ratio-1-1');
        a.ok(await page.evaluate(() => applyPhotoCrop()), 'crop apply works with the stamp on');
        await page.waitForFunction(() => document.getElementById('photo-edit-canvas').dataset.crop === '1' && document.getElementById('photo-edit-canvas').dataset.stamp === '1', null, { timeout: 4000 });

        const preview = await page.evaluate(() => document.getElementById('photo-edit-canvas').toDataURL('image/png'));
        const previewMeta = await imgMeta(page, preview);
        a.ok(Math.abs(previewMeta.w / previewMeta.h - 1) < 0.03, 'preview is square after crop+stamp');
        a.ok(previewMeta.topWhite > 80, 'preview has a white lock-screen stamp near the top: ' + previewMeta.topWhite);
        a.ok(previewMeta.maxChroma <= 8, 'Ink is still applied under the stamp');

        await page.click('#btn-photo-edit-done');
        await page.waitForFunction(() => pixlyPhotoEdit.applied && pixlyPhotoEdit.applied.stamp === true && pixlyPhotoEdit.applied.filter === 'ink', null, { timeout: 5000 });
        const current = await page.evaluate(() => pixlyPhotoEdit.current);
        a.ok(current !== original, 'Done writes a new image, not the original');
        a.ok(current.startsWith('data:image/jpeg'), 'Done exports a JPEG');
        const doneMeta = await imgMeta(page, current);
        a.ok(Math.abs(doneMeta.w / doneMeta.h - 1) < 0.03, 'exported JPEG is square');
        a.ok(doneMeta.topWhite > 80, 'exported JPEG contains the stamp pixels: ' + doneMeta.topWhite);
        a.ok(doneMeta.maxChroma <= 8, 'exported JPEG contains the Ink filter');

        await page.click('#btn-photo-review-next');
        await page.waitForFunction(() => ((state && state.selectedCreateImage) || '').startsWith('data:image'), null, { timeout: 5000 });
        const posted = await page.evaluate(() => ({
          selected: state.selectedCreateImage,
          preview: document.getElementById('create-preview-img').src
        }));
        a.equal(posted.selected, current, 'wizard photo is the exported edited JPEG, not just the on-screen canvas');
        a.equal(posted.preview, current, 'create preview shows the exported edited JPEG');
        const postedMeta = await imgMeta(page, posted.selected);
        a.ok(postedMeta.topWhite > 80 && Math.abs(postedMeta.w / postedMeta.h - 1) < 0.03 && postedMeta.maxChroma <= 8, 'the posted photo really has crop, Ink and the stamp: ' + JSON.stringify(postedMeta));
      }
    },
    {
      name: 'Photo editor failure path: bad image, missing crop, stamp fallback, and lastModified / EXIF taken-at',
      accounts: ['personal'],
      covers: CROP_COVERS,
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');

        const fmtNow = await page.evaluate(() => pixlyFormatPhotoStamp('nope'));
        a.ok(fmtNow.dateLine && fmtNow.timeLine, 'invalid timestamp falls back to a formatted now: ' + JSON.stringify(fmtNow));

        const exifBuf = jpegWithExif('2026:11:25 08:39:00');
        const parsed = await page.evaluate((b64) => {
          const bin = atob(b64);
          const buf = new ArrayBuffer(bin.length);
          const v = new Uint8Array(buf);
          for (let i = 0; i < bin.length; i++) v[i] = bin.charCodeAt(i);
          return pixlyParseJpegTakenAt(buf);
        }, exifBuf.toString('base64'));
        a.equal(parsed, STAMP_MS, 'EXIF DateTime is read as the taken moment: ' + parsed);

        const fallback = await page.evaluate(async () => {
          const f = new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png', lastModified: 1700000000000 });
          return pixlyReadPhotoTakenAt(f);
        });
        a.equal(fallback, 1700000000000, 'non-JPEG files fall back to lastModified');

        const bad = await page.evaluate(async () => renderPhotoEdit('data:image/jpeg;base64,not-a-real-image', { stamp: true, filter: 'ink' }));
        a.equal(bad, null, 'a bad image returns null instead of a fake success');

        await openCreate(page, 'post');
        await pickToReview(page, '#create-file-upload', await makePhoto(page, 400, 400));
        const original = await page.evaluate(() => pixlyPhotoEdit.original);
        await openEditor(page);
        await page.evaluate(() => { pixlyPhotoEdit.original = 'data:image/jpeg;base64,aaaa'; });
        await page.evaluate(() => togglePhotoDateStamp(true));
        await page.click('#btn-photo-edit-done');
        await page.waitForTimeout(400);
        const failDone = await page.evaluate(() => ({
          note: (document.getElementById('photo-review-note') || {}).textContent || '',
          current: pixlyPhotoEdit.current,
          stamp: pixlyPhotoEdit.applied.stamp,
          reviewOpen: !document.getElementById('photo-review-overlay').classList.contains('hidden')
        }));
        a.ok(/could not be applied|unchanged/i.test(failDone.note), 'Done on a bad image explains the failure: ' + JSON.stringify(failDone.note));
        a.equal(failDone.current, original, 'a failed Done leaves the review photo unchanged');
        a.equal(failDone.stamp, false, 'a failed Done does not mark the stamp as applied');

        // applyPhotoCrop with no work rectangle
        const noWork = await page.evaluate(() => {
          pixlyPhotoEdit.cropWork = null;
          return applyPhotoCrop();
        });
        a.equal(noWork, false, 'Apply with no crop area fails safely');
      }
    },
    {
      name: 'Photo editor: crop maths uses the ORIGINAL photo, so a slow preview re-render cannot give a wrong ratio (1:1 Apply, then 4:5 right away, slow render)',
      accounts: ['personal'],
      covers: CROP_COVERS,
      async run({ page, h, a }) {
        try {
          await page.setViewportSize({ width: 390, height: 844 });
          await h.gotoMainTab(page, 'feed');
          await openCreate(page, 'post');
          const photo = await makePhoto(page, 800, 600);
          await pickToReview(page, '#create-file-upload', photo);
          await openEditor(page);
          const hooked = await page.evaluate(() => {
            const o = window.pixlyRenderPhotoToCanvas;
            if (typeof o !== 'function') return false;
            window.__pixlyRealRender = o;
            window.pixlyRenderPhotoToCanvas = async function () {
              await new Promise((r) => setTimeout(r, 1500));
              return o.apply(this, arguments);
            };
            return true;
          });
          a.ok(hooked, 'the slow-render hook is installed on the real render function');
          const px = () => page.evaluate(() => {
            const c = pixlyPhotoEdit.draft.crop;
            const can = document.getElementById('photo-edit-canvas');
            return { crop: c && { x: c.x, y: c.y, w: c.w, h: c.h }, cw: can.width, ch: can.height };
          });
          // 1:1 Apply, then wait until the (slow) cropped preview is on screen: now the canvas is the square crop.
          await page.click('#btn-photo-tool-crop');
          await page.click('#btn-photo-crop-ratio-1-1');
          a.ok(await page.evaluate(() => applyPhotoCrop()), 'Apply accepts 1:1');
          await page.waitForFunction(() => {
            const c = document.getElementById('photo-edit-canvas');
            return !!c && c.height > 0 && Math.abs(c.width / c.height - 1) < 0.03 && c.dataset.crop === '1';
          }, null, { timeout: 6000 });
          // Re-enter Crop, pick 4:5 and Apply in ONE synchronous page step (no test-runner latency in between), while the
          // uncropped re-render is still pending behind the 1500 ms delay: the canvas still shows the old square crop.
          const stale = await page.evaluate(() => {
            document.getElementById('btn-photo-tool-crop').click();
            document.getElementById('btn-photo-crop-ratio-4-5').click();
            const c = document.getElementById('photo-edit-canvas');
            const size = { w: c.width, h: c.height };
            return { size, ok: applyPhotoCrop() };
          });
          a.ok(Math.abs(stale.size.w / stale.size.h - 1) < 0.03, 'precondition: the preview is still the old square crop when 4:5 is picked: ' + JSON.stringify(stale.size));
          a.ok(stale.ok, 'Apply accepts 4:5');
          await page.waitForFunction(() => {
            const c = document.getElementById('photo-edit-canvas');
            return !!c && c.height > 0 && Math.abs(c.width / c.height - 0.8) < 0.04;
          }, null, { timeout: 6000 }).catch(() => {});
          const r = await px();
          a.ok(r.crop, 'a crop is saved');
          // In ORIGINAL photo pixels (800x600) the saved rectangle must be 4:5.
          const origAspect = (r.crop.w * 800) / (r.crop.h * 600);
          a.ok(Math.abs(origAspect - 0.8) < 0.02, '4:5 crop is 4:5 in the original photo (got ' + origAspect.toFixed(3) + ' from ' + JSON.stringify(r.crop) + ')');
          a.ok(Math.abs(r.cw / r.ch - 0.8) < 0.04, 'the preview ends up 4:5: ' + JSON.stringify({ cw: r.cw, ch: r.ch }));
          // The posted JPEG is 4:5 too.
          const out = await page.evaluate(async () => {
            window.pixlyRenderPhotoToCanvas = window.__pixlyRealRender;
            const url = await renderPhotoEdit(pixlyPhotoEdit.original, pixlyCloneEdits(pixlyPhotoEdit.draft));
            if (!url) return null;
            return await new Promise((res) => { const i = new Image(); i.onload = () => res({ w: i.naturalWidth, h: i.naturalHeight }); i.onerror = () => res(null); i.src = url; });
          });
          a.ok(out && Math.abs(out.w / out.h - 0.8) < 0.03, 'the final photo is 4:5: ' + JSON.stringify(out));
        } finally {
          await page.evaluate(() => { if (window.__pixlyRealRender) { window.pixlyRenderPhotoToCanvas = window.__pixlyRealRender; delete window.__pixlyRealRender; } }).catch(() => {});
        }
      }
    }
  ]
};
