'use strict';

/**
 * Create-wizard photo preview: an "x" in the lower right clears the selected
 * photo, returns the box to its empty state, and blocks Post until a new
 * photo is chosen. Caption text is kept. Story and Highlight share this box.
 */

const fs = require('fs');
const path = require('path');

const FIX = path.join(__dirname, '..', 'fixtures', 'photo-preview-render');
const SHOTS = path.join(__dirname, '..', '..', '..', 'remove-photo-preview-notes', 'shots');

function fileFor(name) {
  const p = path.join(FIX, name);
  return { name, mimeType: 'image/jpeg', buffer: fs.readFileSync(p) };
}

const PORTRAIT = fileFor('portrait-3x4.jpg');
const LANDSCAPE = fileFor('landscape-16x9.jpg');

async function openCreate(page, mode) {
  await page.evaluate((m) => {
    try { if (typeof closePhotoReview === 'function') closePhotoReview(); } catch (e) {}
    if (typeof openCreatePostModal === 'function') openCreatePostModal(m || 'post');
    if (typeof clearCreateWizardImage === 'function') clearCreateWizardImage();
    if (state) state.createWizardPhotoCleared = false;
    const cap = document.getElementById('create-caption-input');
    if (cap) cap.value = '';
    if (typeof syncCreatePreviewRemoveBtn === 'function') syncCreatePreviewRemoveBtn();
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

function removeBtnState(page) {
  return page.evaluate(() => {
    const btn = document.getElementById('btn-create-preview-remove');
    const box = document.getElementById('create-preview-box');
    const img = document.getElementById('create-preview-img');
    const badge = document.getElementById('upload-status-badge');
    const cap = document.getElementById('create-caption-input');
    const modal = document.getElementById('modal-create-post');
    const postBtn = document.getElementById('btn-submit-post');
    const fileInp = document.getElementById('create-file-upload');
    const pre = document.getElementById('create-ai-precheck');
    if (!btn || !box) {
      return { present: false };
    }
    const br = btn.getBoundingClientRect();
    const boxr = box.getBoundingClientRect();
    const cs = window.getComputedStyle(btn);
    const hidden = btn.hasAttribute('hidden') || cs.display === 'none' || cs.visibility === 'hidden';
    const placeholder = (typeof getCreatePreviewPlaceholderSrc === 'function') ? getCreatePreviewPlaceholderSrc() : '';
    return {
      present: true,
      hidden,
      aria: btn.getAttribute('aria-label') || '',
      width: br.width,
      height: br.height,
      insetRight: boxr.right - br.right,
      insetBottom: boxr.bottom - br.bottom,
      insideBox: br.left >= boxr.left - 0.5 && br.right <= boxr.right + 0.5 && br.top >= boxr.top - 0.5 && br.bottom <= boxr.bottom + 0.5,
      lowerRight: br.left > (boxr.left + boxr.width / 2) && br.top > (boxr.top + boxr.height / 2),
      previewIsPlaceholder: !!(img && placeholder && (img.getAttribute('src') || '') === placeholder),
      previewSrcKind: img && img.src ? (img.src.startsWith('data:image/svg+xml') ? 'svg' : (img.src.startsWith('data:image/') ? 'photo' : 'other')) : 'none',
      selected: (window.state && state.selectedCreateImage) || '',
      cleared: !!(window.state && state.createWizardPhotoCleared),
      badgeText: badge ? (badge.textContent || '').trim() : '',
      badgeHidden: !badge || badge.classList.contains('hidden') || !(badge.textContent || '').trim(),
      caption: cap ? cap.value : '',
      modalOpen: !!(modal && !modal.classList.contains('hidden') && modal.style.display !== 'none'),
      postDisabled: !!(postBtn && postBtn.disabled),
      fileValue: fileInp ? (fileInp.value || '') : '',
      aiHead: window._pixlyAiHead,
      aiPre: window._pixlyAiPre,
      aiPreHidden: !pre || pre.hidden || !pre.getAttribute('data-state'),
      cropOriginal: (typeof pixlyPhotoEdit === 'object' && pixlyPhotoEdit && pixlyPhotoEdit.original) || '',
      postCount: ((window.state && state.posts) || []).length
    };
  });
}

module.exports = {
  name: 'Create preview remove-photo X',
  tests: [
    {
      name: 'Selecting a photo shows a 32px Remove photo X at the lower right; tapping it clears the photo and blocks Post; a new photo can be posted and the old one is not submitted',
      accounts: ['personal'],
      covers: ['el:#btn-create-preview-remove', 'el:#create-preview-box', 'el:#create-file-upload', 'el:#btn-submit-post', 'el:#create-caption-input'],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        try { await h.hideToasts(page); } catch (e) {}

        await openCreate(page, 'post');
        const empty = await removeBtnState(page);
        a.ok(empty.present, 'remove button is in the preview box');
        a.ok(empty.hidden, 'X is hidden when the preview is empty: ' + JSON.stringify({ hidden: empty.hidden, kind: empty.previewSrcKind }));
        a.equal(empty.aria, 'Remove photo', 'aria-label is Remove photo');

        const capText = 'Keep this caption after I clear the photo';
        await page.evaluate((t) => {
          const cap = document.getElementById('create-caption-input');
          if (cap) cap.value = t;
        }, capText);

        // Seed leftover AI / crop state so a clear has something to drop.
        await page.evaluate(() => {
          window._pixlyAiHead = { dataUrl: 'stale', b64: 'abc' };
          window._pixlyAiPre = { url: 'stale', state: 'ai' };
          if (typeof pixlyPhotoEdit === 'object' && pixlyPhotoEdit) {
            pixlyPhotoEdit.original = 'stale-crop';
            pixlyPhotoEdit.current = 'stale-crop';
            pixlyPhotoEdit.cropWork = { x: 1 };
            pixlyPhotoEdit.onNext = function () {};
          }
        });

        await pickIntoWizard(page, Object.assign({}, PORTRAIT, { name: 'pixlynote-photo-portrait.jpg' }));
        const shown = await removeBtnState(page);
        a.ok(!shown.hidden, 'X is visible after a photo is selected');
        a.ok(shown.lowerRight, 'X sits in the lower right of the preview: ' + JSON.stringify({ insetRight: shown.insetRight, insetBottom: shown.insetBottom }));
        a.ok(shown.insideBox, 'X is inside the preview box, not clipped outside it');
        a.ok(shown.width >= 30 && shown.width <= 40 && shown.height >= 30 && shown.height <= 40, 'tap target is about 32px: ' + JSON.stringify({ w: shown.width, h: shown.height }));
        a.ok(shown.insetRight >= 4 && shown.insetRight <= 16 && shown.insetBottom >= 4 && shown.insetBottom <= 16, 'X is inset at the lower right corner: ' + JSON.stringify({ insetRight: shown.insetRight, insetBottom: shown.insetBottom }));
        a.equal(shown.aria, 'Remove photo');
        a.ok(shown.selected.startsWith('data:image/jpeg') || shown.selected.startsWith('data:image/'), 'wizard holds the chosen photo');
        a.ok(!shown.badgeHidden && /Selected:/i.test(shown.badgeText), 'Selected line names the file: ' + shown.badgeText);
        a.equal(shown.caption, capText, 'caption is still there after choosing a photo');
        const firstPhoto = shown.selected;

        fs.mkdirSync(SHOTS, { recursive: true });
        try { await h.hideToasts(page); } catch (e) {}
        await page.locator('#create-preview-box').screenshot({ path: path.join(SHOTS, 'remove-photo-x-390-box.png') });
        await page.locator('#modal-create-post > div').first().screenshot({ path: path.join(SHOTS, 'remove-photo-x-390.png') });

        for (const w of [360, 412]) {
          await page.setViewportSize({ width: w, height: 844 });
          const s = await removeBtnState(page);
          a.ok(!s.hidden && s.lowerRight && s.insideBox && s.width >= 30, 'X at lower right, inside box, about 32px at ' + w + 'px: ' + JSON.stringify(s.width));
          await page.locator('#modal-create-post > div').first().screenshot({ path: path.join(SHOTS, 'remove-photo-x-' + w + '.png') });
        }
        await page.setViewportSize({ width: 390, height: 844 });
        const postsBeforeClear = shown.postCount;
        await page.click('#btn-create-preview-remove');
        const cleared = await removeBtnState(page);
        a.ok(cleared.modalOpen, 'clicking X does not close the create modal');
        a.ok(cleared.hidden, 'X hides again after the photo is removed');
        a.ok(cleared.previewIsPlaceholder, 'preview returns to the empty placeholder');
        a.equal(cleared.selected, '', 'selectedCreateImage is cleared');
        a.ok(cleared.cleared, 'createWizardPhotoCleared is set so publish cannot use a fallback photo');
        a.ok(cleared.badgeHidden, 'Selected line is cleared');
        a.equal(cleared.fileValue, '', 'file input no longer holds the old file');
        a.equal(cleared.caption, capText, 'caption text is kept');
        a.ok(cleared.aiHead == null, 'AI header for the old photo is cleared');
        a.ok(cleared.aiPre == null || cleared.aiPreHidden, 'AI-check result for the old photo is cleared');
        a.ok(!cleared.cropOriginal, 'photo-editor crop state for the old photo is cleared');
        a.ok(cleared.postDisabled, 'Post button is disabled until a new photo is chosen');
        a.equal(cleared.postCount, postsBeforeClear, 'no post was created by clicking X');

        // Force the submit path too: a disabled button should not post, and the guard must hold even if called directly.
        await page.evaluate(() => {
          try { document.getElementById('btn-submit-post').click(); } catch (e) {}
          if (typeof handleCreatePostAction === 'function') handleCreatePostAction();
        });
        const stillBlocked = await removeBtnState(page);
        a.ok(stillBlocked.modalOpen, 'blocked Post leaves the modal open');
        a.equal(stillBlocked.postCount, postsBeforeClear, 'Post is blocked; the old photo is not submitted');
        a.equal(stillBlocked.selected, '', 'blocked Post does not restore the old photo');

        await pickIntoWizard(page, Object.assign({}, LANDSCAPE, { name: 'pixlynote-photo-landscape.jpg' }));
        const second = await removeBtnState(page);
        a.ok(!second.hidden, 'X returns after choosing another photo');
        a.ok(!second.postDisabled, 'Post is enabled again after a new photo is chosen');
        a.ok(second.selected && second.selected !== firstPhoto, 'the new photo replaced the old one in state');
        a.ok(second.selected.startsWith('data:image/'), 'new selection is a real photo');
        a.equal(second.caption, capText, 'caption is still kept after choosing a second photo');
        a.ok(!second.cleared, 'cleared flag is lifted once a new photo is chosen');

        const secondDims = await page.evaluate((src) => new Promise((resolve) => {
          const im = new Image();
          im.onload = () => resolve({ w: im.naturalWidth, h: im.naturalHeight });
          im.onerror = () => resolve({ w: 0, h: 0 });
          im.src = src;
        }), second.selected);
        a.ok(secondDims.w > secondDims.h, 'second photo is landscape, so it is not the first portrait: ' + JSON.stringify(secondDims));

        await page.click('#btn-submit-post');
        await page.waitForFunction((prev) => (state.posts || []).length > prev, postsBeforeClear, { timeout: 5000 });
        const posted = await page.evaluate(() => {
          const p = (state.posts || [])[0] || {};
          return { image: p.image || '', caption: p.caption || '', count: (state.posts || []).length };
        });
        a.equal(posted.count, postsBeforeClear + 1, 'exactly one new post was created');
        a.ok(posted.image && posted.image === second.selected, 'the posted image is the second photo, not the cleared first one');
        a.equal(posted.caption, capText, 'posted caption is the text that was kept');
        a.ok(posted.image !== firstPhoto, 'the stale first photo was not submitted');

        await closeCreate(page);
      }
    },
    {
      name: 'Story and Highlight tabs use the same preview box, so the same X clears the photo there too',
      accounts: ['personal'],
      covers: ['el:#create-mode-tab-story', 'el:#create-mode-tab-highlight', 'el:#btn-submit-story', 'el:#btn-submit-highlight'],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        try { await h.hideToasts(page); } catch (e) {}

        for (const mode of ['story', 'highlight']) {
          await openCreate(page, mode);
          const modeNow = await page.evaluate(() => (state && state.createWizardMode) || '');
          a.equal(modeNow, mode, 'wizard is on the ' + mode + ' tab');
          const sameBox = await page.evaluate(() => !!document.getElementById('create-preview-box') && !!document.getElementById('btn-create-preview-remove'));
          a.ok(sameBox, mode + ' tab uses the shared create-preview-box and the same X');

          await pickIntoWizard(page, Object.assign({}, PORTRAIT, { name: 'pixlynote-photo-' + mode + '.jpg' }));
          const shown = await removeBtnState(page);
          a.ok(!shown.hidden, mode + ': X is visible after a photo is selected');
          a.ok(shown.lowerRight && shown.insideBox, mode + ': X is at the lower right of the shared box');
          a.ok(shown.selected.startsWith('data:image/'), mode + ': photo is selected');

          const storiesBefore = await page.evaluate(() => ((state.userStories || []).length));
          const highlightsBefore = await page.evaluate(() => ((state.highlights || []).length));

          await page.click('#btn-create-preview-remove');
          const cleared = await removeBtnState(page);
          a.ok(cleared.modalOpen, mode + ': X does not close the modal');
          a.ok(cleared.previewIsPlaceholder && cleared.selected === '', mode + ': photo is cleared');
          a.ok(cleared.cleared, mode + ': publish is marked cleared');

          if (mode === 'story') {
            a.ok(cleared.postDisabled || await page.evaluate(() => !!(document.getElementById('btn-submit-story') && document.getElementById('btn-submit-story').disabled)), 'Share as Story is disabled after the clear');
            await page.evaluate(() => { if (typeof handleCreateStoryAction === 'function') handleCreateStoryAction(); });
            const storiesAfter = await page.evaluate(() => ((state.userStories || []).length));
            a.equal(storiesAfter, storiesBefore, 'Share as Story is blocked after the photo is removed');
          } else {
            const hi = await page.evaluate(() => {
              const el = document.getElementById('btn-submit-highlight');
              return {
                exists: !!el,
                disabled: !!(el && el.disabled),
                blocked: typeof createWizardPublishBlocked === 'function' ? createWizardPublishBlocked() : 'nofn',
                flag: !!(state && state.createWizardPhotoCleared),
                sel: (state && state.selectedCreateImage) || '',
                busy: typeof isCreatingPost !== 'undefined' ? isCreatingPost : 'no'
              };
            });
            a.ok(hi.exists && hi.disabled, 'Highlight submit is disabled after the clear: ' + JSON.stringify(hi));
            await page.evaluate(() => {
              const t = document.getElementById('highlight-title-input');
              if (t) t.value = 'Should not publish';
              if (typeof handleCreateHighlightAction === 'function') handleCreateHighlightAction();
            });
            const highlightsAfter = await page.evaluate(() => ((state.highlights || []).length));
            a.equal(highlightsAfter, highlightsBefore, 'Highlight publish is blocked after the photo is removed');
          }

          await closeCreate(page);
        }
      }
    }
  ]
};
