'use strict';

/**
 * Photo editor "Paint" filter: an in-browser oil-paint look (Kuwahara smoothing, brush-stroke relief, posterize,
 * teal / cyan shadows and highlights, warm orange skin). Nothing is written to Firestore.
 */

// 640x480 test photo with a neutral dark band and a neutral bright band (both clear of the vignette), a mid-grey
// background with a skin-tone ellipse between them, and deterministic per-pixel noise on top.
async function makePaintPhoto(page) {
  const b64 = await page.evaluate(() => {
    const w = 640, h = 480;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgb(120,120,120)'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgb(28,28,28)'; ctx.fillRect(130, 0, 100, h);
    ctx.fillStyle = 'rgb(238,238,238)'; ctx.fillRect(410, 0, 100, h);
    ctx.fillStyle = 'rgb(222,170,140)';
    ctx.beginPath(); ctx.ellipse(320, 240, 62, 110, 0, 0, Math.PI * 2); ctx.fill();
    const im = ctx.getImageData(0, 0, w, h), d = im.data;
    let s = 99;
    for (let i = 0; i < d.length; i += 4) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const n = ((s / 4294967296) - 0.5) * 22;
      d[i] = Math.max(0, Math.min(255, d[i] + n)); d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n)); d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
    }
    ctx.putImageData(im, 0, 0);
    return c.toDataURL('image/png').split(',')[1];
  });
  return { name: 'paint-photo.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') };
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

// Mean colour and luminance spread over a box of an image (data URL), in that image's own pixels.
function region(page, src, box) {
  return page.evaluate(({ s, box }) => new Promise((res) => {
    const i = new Image();
    i.onload = () => {
      const c = document.createElement('canvas');
      c.width = i.naturalWidth; c.height = i.naturalHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(i, 0, 0);
      const d = ctx.getImageData(box.x, box.y, box.w, box.h).data;
      let r = 0, g = 0, b = 0, n = 0, sl = 0, sq = 0, ad = 0, an = 0;
      for (let p = 0; p < d.length; p += 4) {
        if ((p / 4) % box.w) { const pl = 0.2126 * d[p] + 0.7152 * d[p + 1] + 0.0722 * d[p + 2]; const ql = 0.2126 * d[p - 4] + 0.7152 * d[p - 3] + 0.0722 * d[p - 2]; ad += Math.abs(pl - ql); an++; }
        r += d[p]; g += d[p + 1]; b += d[p + 2]; n++;
        const l = 0.2126 * d[p] + 0.7152 * d[p + 1] + 0.0722 * d[p + 2];
        sl += l; sq += l * l;
      }
      const m = sl / n;
      res({ w: c.width, h: c.height, r: r / n, g: g / n, b: b / n, std: Math.sqrt(Math.max(0, sq / n - m * m)), adj: ad / Math.max(1, an) });
    };
    i.onerror = () => res(null);
    i.src = s;
  }), { s: src, box });
}

const DARK = { x: 145, y: 130, w: 70, h: 220 };
const BRIGHT = { x: 425, y: 130, w: 70, h: 220 };
const SKIN = { x: 300, y: 190, w: 40, h: 100 };
const MIDGREY = { x: 235, y: 20, w: 150, h: 60 };

const COVERS = ['handler:donePhotoEdit', 'handler:cancelPhotoEdit', 'handler:renderPhotoEdit', 'handler:photoReviewNext', 'handler:openPhotoEditor'];

module.exports = {
  name: 'Photo editor Paint filter',
  tests: [
    {
      name: 'Photo editor Paint: a Paint tile sits in the filter row with its own thumbnail and dot',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        await openCreate(page, 'post');
        await pickToReview(page, '#create-file-upload', await makePaintPhoto(page));
        await openEditor(page);
        const ui = await page.evaluate(() => {
          const names = Array.from(document.querySelectorAll('#photo-filter-row .photo-filter-thumb .photo-filter-name')).map((el) => el.textContent.trim());
          return { names, dots: document.querySelectorAll('#photo-filter-dots [data-dot]').length, hasDot: !!document.querySelector('#photo-filter-dots [data-dot="paint"]') };
        });
        a.equal(ui.names[0], 'Original', 'Original is still first');
        a.equal(ui.names[1], 'Paint', 'Paint is a tile right after Original: ' + ui.names.join(', '));
        a.ok(ui.names.includes('Puppy ears') && ui.names.includes('Pixly Bloom'), 'the existing filters are all still there');
        a.equal(ui.dots, ui.names.length, 'one dot per filter');
        a.ok(ui.hasDot, 'Paint has a dot');
        await page.waitForFunction(() => Array.from(document.querySelectorAll('#photo-filter-row img')).every((i) => (i.src || '').startsWith('data:image')), null, { timeout: 8000 });
        const thumb = await page.evaluate(() => document.querySelector('#photo-filter-row .photo-filter-thumb[data-filter="paint"] img').src);
        const orig = await page.evaluate(() => document.querySelector('#photo-filter-row .photo-filter-thumb[data-filter="original"] img').src);
        a.ok(thumb.startsWith('data:image/jpeg') && thumb !== orig, 'the Paint thumbnail is a painted preview, not the original');
      }
    },
    {
      name: 'Photo editor Paint: teal shadows, cyan highlights, warm orange skin, smoothed noise, and brush texture on a flat area',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        await openCreate(page, 'post');
        await pickToReview(page, '#create-file-upload', await makePaintPhoto(page));
        const original = await page.evaluate(() => pixlyPhotoEdit.original);
        await openEditor(page);
        await page.click('#photo-filter-row .photo-filter-thumb[data-filter="paint"]');
        await page.waitForFunction(() => document.getElementById('photo-edit-canvas').dataset.filter === 'paint', null, { timeout: 8000 });
        a.equal(await page.evaluate(() => pixlyPhotoEdit.draft.filter), 'paint', 'tapping the tile selects Paint');
        a.equal(await page.evaluate(() => document.querySelector('#photo-filter-row .photo-filter-thumb[data-filter="paint"]').getAttribute('aria-pressed')), 'true', 'Paint tile is marked selected');
        // Let the full-size render land.
        await page.waitForFunction(() => document.getElementById('photo-edit-canvas').width === 640, null, { timeout: 8000 });
        const painted = await page.evaluate(() => document.getElementById('photo-edit-canvas').toDataURL('image/png'));
        const before = { dark: await region(page, original, DARK), bright: await region(page, original, BRIGHT), skin: await region(page, original, SKIN), mid: await region(page, original, MIDGREY) };
        const after = { dark: await region(page, painted, DARK), bright: await region(page, painted, BRIGHT), skin: await region(page, painted, SKIN), mid: await region(page, painted, MIDGREY) };
        a.ok(after.dark.b - after.dark.r >= 20 && after.dark.g > after.dark.r, 'shadows go teal (blue and green above red): ' + JSON.stringify(after.dark));
        a.ok(before.dark.b - before.dark.r < 3, 'the dark band started neutral');
        a.ok(after.bright.b - after.bright.r >= 8 && (after.bright.g + after.bright.b) / 2 > after.bright.r, 'highlights lean cyan: ' + JSON.stringify(after.bright));
        a.ok(before.bright.b - before.bright.r < 3, 'the bright band started neutral');
        a.ok(after.skin.r - after.skin.b >= 40 && (after.skin.r - after.skin.b) / after.skin.r <= 0.6, 'skin stays a warm copper / orange, not flat or neon: ' + JSON.stringify(after.skin));
        a.ok(after.skin.r > after.skin.g && after.skin.g > after.skin.b, 'skin stays in the orange family (R > G > B): ' + JSON.stringify(after.skin));
        a.ok(after.mid.adj < before.mid.adj * 0.75, 'pixel grain is smoothed into broader paint strokes (neighbour-to-neighbour change): ' + before.mid.adj.toFixed(1) + ' -> ' + after.mid.adj.toFixed(1));

        // A perfectly flat photo still gets visible brush texture (not a dead-flat fill), but not wild noise.
        const flat = await page.evaluate(() => {
          const c = document.createElement('canvas');
          c.width = 300; c.height = 300;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.fillStyle = 'rgb(222,170,140)'; ctx.fillRect(0, 0, 300, 300);
          pixlyApplyPaintFilter(ctx, 300, 300, 1);
          const d = ctx.getImageData(40, 40, 220, 220).data;
          let sl = 0, sq = 0, n = 0;
          for (let p = 0; p < d.length; p += 4) { const l = 0.2126 * d[p] + 0.7152 * d[p + 1] + 0.0722 * d[p + 2]; sl += l; sq += l * l; n++; }
          const m = sl / n;
          return { std: Math.sqrt(sq / n - m * m) };
        });
        a.ok(flat.std > 0.8 && flat.std < 25, 'brush-stroke texture shows on a flat area without turning to noise: std ' + flat.std.toFixed(2));

        // Deterministic: the same photo paints the same way twice (preview, thumbnail and saved photo agree).
        const twice = await page.evaluate(async () => {
          const a1 = await renderPhotoEdit(pixlyPhotoEdit.original, { filter: 'paint' });
          const a2 = await renderPhotoEdit(pixlyPhotoEdit.original, { filter: 'paint' });
          return { same: a1 === a2, jpeg: String(a1).startsWith('data:image/jpeg') };
        });
        a.ok(twice.same && twice.jpeg, 'painting twice gives the identical JPEG');

        // Strength 0 is a no-op; a half-strength paint sits between the original and full paint.
        const strength = await page.evaluate(() => {
          function make() {
            const c = document.createElement('canvas');
            c.width = 64; c.height = 64;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            ctx.fillStyle = 'rgb(30,30,30)'; ctx.fillRect(0, 0, 64, 64);
            return ctx;
          }
          const c0 = make(); const before0 = c0.getImageData(0, 0, 64, 64).data.slice();
          pixlyApplyPaintFilter(c0, 64, 64, 0);
          const same0 = c0.getImageData(0, 0, 64, 64).data.every((v, i) => v === before0[i]);
          const cf = make(); pixlyApplyPaintFilter(cf, 64, 64, 1);
          const ch = make(); pixlyApplyPaintFilter(ch, 64, 64, 0.5);
          const bF = cf.getImageData(10, 10, 40, 40).data, bH = ch.getImageData(10, 10, 40, 40).data;
          let fullB = 0, halfB = 0, n = 0;
          for (let i = 0; i < bF.length; i += 4) { fullB += bF[i + 2] - bF[i]; halfB += bH[i + 2] - bH[i]; n++; }
          return { same0, full: fullB / n, half: halfB / n };
        });
        a.ok(strength.same0, 'strength 0 leaves the pixels alone');
        a.ok(strength.half > 1 && strength.half < strength.full, 'half strength is between none and full: ' + JSON.stringify(strength));
        await page.click('#btn-photo-edit-cancel');
      }
    },
    {
      name: 'Photo editor Paint: Done saves a JPEG that carries Paint; Next posts it; Original and Cancel restore the untouched photo',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 1280, height: 800 });
        await h.gotoMainTab(page, 'feed');
        await openCreate(page, 'post');
        await pickToReview(page, '#create-file-upload', await makePaintPhoto(page));
        const original = await page.evaluate(() => pixlyPhotoEdit.original);

        // Cancel without Done leaves the original.
        await openEditor(page);
        await page.evaluate(() => selectPhotoFilter('paint'));
        await page.waitForFunction(() => document.getElementById('photo-edit-canvas').dataset.filter === 'paint', null, { timeout: 8000 });
        await page.click('#btn-photo-edit-cancel');
        const afterCancel = await page.evaluate(() => ({ applied: pixlyPhotoEdit.applied.filter, current: pixlyPhotoEdit.current }));
        a.equal(afterCancel.applied, 'original', 'Cancel discards Paint');
        a.equal(afterCancel.current, original, 'Cancel leaves the review photo untouched');

        // Done saves it.
        await openEditor(page);
        await page.evaluate(() => selectPhotoFilter('paint'));
        await page.waitForFunction(() => document.getElementById('photo-edit-canvas').dataset.filter === 'paint', null, { timeout: 8000 });
        await page.click('#btn-photo-edit-done');
        await page.waitForFunction(() => pixlyPhotoEdit.applied && pixlyPhotoEdit.applied.filter === 'paint' && pixlyPhotoEdit.current !== pixlyPhotoEdit.original, null, { timeout: 8000 });
        const current = await page.evaluate(() => pixlyPhotoEdit.current);
        a.ok(current.startsWith('data:image/jpeg'), 'Done exports a JPEG');
        const dark = await region(page, current, DARK);
        const skin = await region(page, current, SKIN);
        const skinBefore = await region(page, original, SKIN);
        a.ok(dark.b - dark.r >= 15, 'the saved photo has the teal shadows: ' + JSON.stringify(dark));
        a.ok(skin.r - skin.b >= 35 && skin.r > skin.g && skin.g > skin.b && skinBefore.r > skinBefore.b, 'the saved photo keeps the warm copper skin: ' + JSON.stringify(skin));

        await page.click('#btn-photo-review-next');
        await page.waitForFunction(() => ((state && state.selectedCreateImage) || '').startsWith('data:image'), null, { timeout: 5000 });
        const posted = await page.evaluate(() => state.selectedCreateImage);
        a.equal(posted, current, 'the post photo is the painted JPEG');

        // Re-open the review/editor from the post step: it still shows Paint, and Original restores the exact original.
        await page.evaluate((src) => openPhotoReview(src, { name: 'again.png' }), original);
        await page.waitForSelector('#photo-review-overlay:not(.hidden)', { timeout: 4000 });
        await openEditor(page);
        await page.evaluate(() => selectPhotoFilter('paint'));
        await page.waitForFunction(() => document.getElementById('photo-edit-canvas').dataset.filter === 'paint', null, { timeout: 8000 });
        await page.click('#btn-photo-edit-done');
        await page.waitForFunction(() => pixlyPhotoEdit.applied.filter === 'paint', null, { timeout: 8000 });
        await openEditor(page);
        a.equal(await page.evaluate(() => document.getElementById('photo-edit-canvas').dataset.filter), 'paint', 'editor reopens with Paint applied');
        await page.evaluate(() => selectPhotoFilter('original'));
        await page.click('#btn-photo-edit-done');
        await page.waitForFunction(() => pixlyPhotoEdit.applied.filter === 'original', null, { timeout: 8000 });
        const recovered = await page.evaluate(() => ({ current: pixlyPhotoEdit.current, original: pixlyPhotoEdit.original }));
        a.equal(recovered.current, recovered.original, 'Original restores the exact untouched photo');
      }
    },
    {
      name: 'Photo editor Paint: works with a 1:1 crop and the Date & time stamp, in the saved JPEG',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        await openCreate(page, 'post');
        await pickToReview(page, '#create-file-upload', await makePaintPhoto(page));
        const original = await page.evaluate(() => pixlyPhotoEdit.original);
        await openEditor(page);
        await page.evaluate(() => selectPhotoFilter('paint'));
        await page.waitForFunction(() => document.getElementById('photo-edit-canvas').dataset.filter === 'paint', null, { timeout: 8000 });
        await page.click('#btn-photo-stamp');
        await page.waitForFunction(() => document.getElementById('photo-edit-canvas').dataset.stamp === '1', null, { timeout: 6000 });
        await page.click('#btn-photo-tool-crop');
        await page.click('#btn-photo-crop-ratio-1-1');
        a.ok(await page.evaluate(() => applyPhotoCrop()), 'crop Apply works with Paint selected');
        await page.waitForFunction(() => {
          const c = document.getElementById('photo-edit-canvas');
          return c.dataset.crop === '1' && c.dataset.stamp === '1' && c.dataset.filter === 'paint' && Math.abs(c.width / c.height - 1) < 0.03;
        }, null, { timeout: 8000 });
        await page.click('#btn-photo-edit-done');
        await page.waitForFunction(() => pixlyPhotoEdit.applied.filter === 'paint' && pixlyPhotoEdit.applied.stamp === true && !!pixlyPhotoEdit.applied.crop, null, { timeout: 8000 });
        const current = await page.evaluate(() => pixlyPhotoEdit.current);
        const meta = await page.evaluate((s) => new Promise((res) => {
          const i = new Image();
          i.onload = () => {
            const c = document.createElement('canvas');
            c.width = i.naturalWidth; c.height = i.naturalHeight;
            const ctx = c.getContext('2d');
            ctx.drawImage(i, 0, 0);
            const band = ctx.getImageData(0, 0, c.width, Math.round(c.height * 0.28)).data;
            let white = 0;
            for (let p = 0; p < band.length; p += 4) if (band[p] > 230 && band[p + 1] > 230 && band[p + 2] > 230) white++;
            // strip inside the dark band, below the stamp
            const strip = ctx.getImageData(Math.round(c.width * 0.12), Math.round(c.height * 0.5), Math.max(4, Math.round(c.width * 0.12)), Math.round(c.height * 0.4)).data;
            let r = 0, b = 0, n = 0;
            for (let p = 0; p < strip.length; p += 4) { r += strip[p]; b += strip[p + 2]; n++; }
            res({ w: c.width, h: c.height, white, stripBminusR: (b - r) / n });
          };
          i.src = s;
        }), current);
        a.ok(Math.abs(meta.w / meta.h - 1) < 0.03, 'saved photo is square: ' + meta.w + 'x' + meta.h);
        a.ok(meta.white > 80, 'saved photo has the white stamp: ' + meta.white);
        a.ok(meta.stripBminusR >= 10, 'saved photo has the Paint teal shadows under the crop and stamp: ' + meta.stripBminusR.toFixed(1));
        // Paint is the only filter; the uncropped original is not touched.
        a.ok(current !== original, 'a new image was written, the original stays as picked');
      }
    },
    {
      name: 'Photo editor Paint: failure paths leave the photo alone (tiny canvas, bad source)',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        const res = await page.evaluate(async () => {
          const out = {};
          const c = document.createElement('canvas');
          c.width = 3; c.height = 3;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.fillStyle = 'rgb(10,200,30)'; ctx.fillRect(0, 0, 3, 3);
          try { pixlyApplyPaintFilter(ctx, 3, 3, 1); out.tinyOk = true; } catch (e) { out.tinyOk = false; }
          const px = ctx.getImageData(0, 0, 1, 1).data;
          out.tinyUnchanged = px[0] === 10 && px[1] === 200 && px[2] === 30;
          out.bad = await renderPhotoEdit('data:image/png;base64,AAAA', { filter: 'paint' });
          return out;
        });
        a.ok(res.tinyOk && res.tinyUnchanged, 'a photo too small to paint is left as is');
        // Regression: near-white areas with grain once produced isolated black pixels (a NaN in the tone maths).
        const speckle = await page.evaluate(() => {
          const w = 240, h = 240;
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          const im = ctx.createImageData(w, h);
          let s = 7;
          for (let i = 0; i < w * h; i++) {
            s = (s * 1664525 + 1013904223) >>> 0;
            const v = 246 + Math.floor((s / 4294967296) * 10);
            im.data[i * 4] = v; im.data[i * 4 + 1] = v; im.data[i * 4 + 2] = v; im.data[i * 4 + 3] = 255;
          }
          ctx.putImageData(im, 0, 0);
          pixlyApplyPaintFilter(ctx, w, h, 1);
          const d = ctx.getImageData(70, 70, 100, 100).data;
          let min = 255;
          for (let i = 0; i < d.length; i += 4) min = Math.min(min, 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);
          return { min };
        });
        a.ok(speckle.min > 110, 'no black speckles in a bright grainy area: darkest pixel ' + speckle.min.toFixed(0));
        a.equal(res.bad, null, 'an unreadable photo returns null (the caller keeps the original)');
      }
    }
  ]
};
