'use strict';

/**
 * Desktop/laptop post view: comments sit to the right of the photo.
 * Phone widths (390, 412) stay stacked, same as the Android app layout.
 */

const fs = require('fs');
const path = require('path');

const SHOTS = path.join(__dirname, '..', '..', '..', 'desktop-comments-notes', 'shots');
const WT_SHOTS = path.join(__dirname, '..', '..', 'shots', 'desktop-post-comments');

const PORTRAIT_IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAABGCAIAAAAxYkEQAAAAPElEQVR42u3NMQ0AAAgDsMlBDmIRiArC06R/M9UvIhaLxWKxWCwWi8VisVgsFovFYrFYLBaLxWKxWHxpAXIc0fXwLwktAAAAAElFTkSuQmCC';
const LANDSCAPE_IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEYAAAAoCAIAAADMshv5AAAAPklEQVR42u3PAQ0AAAgDoMcxkzkNaA9lowCpnmOipKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSk9KO0Ro0/ZA8dIgwAAAAASUVORK5CYII=';

async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.mkdirSync(WT_SHOTS, { recursive: true });
  const file = name + '.png';
  const dest = path.join(SHOTS, file);
  await page.screenshot({ path: dest, fullPage: false });
  fs.copyFileSync(dest, path.join(WT_SHOTS, file));
  return dest;
}

async function openPost(page, id) {
  await page.evaluate((pid) => {
    if (typeof closePostDetailModal === 'function') {
      try { closePostDetailModal(); } catch (e) {}
    }
    if (typeof openPostDetailModal === 'function') openPostDetailModal(pid);
    // closeOverlays() hides every [id^=modal-], including the comment form and
    // input inside the post modal. Restore the controls a real visitor would see.
    ['modal-comment-form', 'modal-comment-input', 'btn-modal-post-comment', 'modal-comments-list'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.remove('hidden');
      if (el.style) el.style.display = '';
    });
  }, id);
  await page.waitForFunction(() => {
    const m = document.getElementById('modal-post-detail');
    const img = document.getElementById('modal-post-img');
    if (!m || m.classList.contains('hidden')) return false;
    if (img && img.src && !img.complete) return false;
    return true;
  }, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(150);
}

async function preparePost(page, { image, comments }) {
  await page.evaluate(({ image, comments }) => {
    const post = (state.posts || []).find((p) => String(p.id) === '3001')
      || (state.posts || []).find((p) => p.author === 'reg_personal');
    if (!post) return;
    if (image) post.image = image;
    if (comments) post.comments = comments;
  }, { image, comments });
}

const SAMPLE_COMMENTS = [
  { id: 30011, user: 'alice_test', text: 'Nice shot', timestamp: '2h', likedBy: [], replies: [] },
  { id: 30012, user: 'bob_test', text: 'Love this one', timestamp: '1h', likedBy: [], replies: [] },
  { id: 30013, user: 'cara_test', text: 'The light is perfect', timestamp: '30m', likedBy: [], replies: [] }
];

async function layout(page) {
  return page.evaluate(() => {
    const modal = document.getElementById('modal-post-detail');
    const card = document.getElementById('post-detail-card');
    const media = document.getElementById('post-detail-media');
    const sidebar = document.getElementById('post-detail-sidebar');
    const img = document.getElementById('modal-post-img');
    const list = document.getElementById('modal-comments-list');
    const form = document.getElementById('modal-comment-form');
    const input = document.getElementById('modal-comment-input');
    const r = (el) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        x: b.x, y: b.y, top: b.top, left: b.left, right: b.right, bottom: b.bottom,
        width: b.width, height: b.height,
        display: cs.display,
        visibility: cs.visibility,
        flexDir: cs.flexDirection,
        overflowY: cs.overflowY,
        objectFit: cs.objectFit,
        maxHeight: cs.maxHeight
      };
    };
    const visible = (el) => {
      if (!el) return false;
      const b = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || b.width < 1 || b.height < 1) return false;
      return b.bottom > 0 && b.top < window.innerHeight && b.right > 0 && b.left < window.innerWidth;
    };
    const mediaR = r(media);
    const sideR = r(sidebar);
    const imgR = r(img);
    const listR = r(list);
    const formR = r(form);
    const commentsRightOfPhoto = !!(mediaR && sideR && sideR.left >= mediaR.right - 2 && sideR.top < mediaR.bottom - 8 && mediaR.top < sideR.bottom - 8);
    const commentsBelowPhoto = !!(mediaR && sideR && sideR.top >= mediaR.bottom - 2);
    let aspectOk = false;
    let imgInside = false;
    let content = null;
    if (img && img.naturalWidth && img.naturalHeight && imgR && mediaR) {
      const nat = img.naturalWidth / img.naturalHeight;
      // object-fit: contain letterboxes inside the element box, so measure the
      // painted content, not the element's possibly stretched rectangle.
      let cw, ch;
      const boxRatio = imgR.width / Math.max(imgR.height, 0.001);
      if (boxRatio > nat) { ch = imgR.height; cw = ch * nat; }
      else { cw = imgR.width; ch = cw / nat; }
      content = {
        width: cw, height: ch,
        left: imgR.left + (imgR.width - cw) / 2,
        top: imgR.top + (imgR.height - ch) / 2
      };
      content.right = content.left + cw;
      content.bottom = content.top + ch;
      aspectOk = Math.abs((cw / Math.max(ch, 0.001)) - nat) < 0.02;
      imgInside = content.left >= mediaR.left - 1 && content.right <= mediaR.right + 1
        && content.top >= mediaR.top - 1 && content.bottom <= mediaR.bottom + 1
        && imgR.left >= mediaR.left - 1 && imgR.right <= mediaR.right + 1
        && imgR.top >= mediaR.top - 1 && imgR.bottom <= mediaR.bottom + 1;
    }
    const formReachable = !!(formR && visible(form) && input && visible(input)
      && formR.bottom <= window.innerHeight + 1);
    return {
      width: window.innerWidth,
      modalOpen: !!(modal && !modal.classList.contains('hidden')),
      cardDir: card ? getComputedStyle(card).flexDirection : '',
      cardOverflowY: card ? getComputedStyle(card).overflowY : '',
      media: mediaR,
      sidebar: sideR,
      img: imgR,
      list: listR,
      form: formR,
      objectFit: img ? getComputedStyle(img).objectFit : '',
      natural: img ? { w: img.naturalWidth, h: img.naturalHeight } : null,
      commentsRightOfPhoto,
      commentsBelowPhoto,
      aspectOk,
      imgInside,
      formReachable,
      formInSidebar: !!(form && sidebar && sidebar.contains(form)),
      listInSidebar: !!(list && sidebar && sidebar.contains(list))
    };
  });
}

module.exports = {
  name: 'Desktop post comments on the right',
  tests: [
    {
      name: 'At 1280 and 1440 comments sit to the right of the photo; portrait and landscape photos show whole',
      accounts: ['personal'],
      covers: [
        'el:#modal-post-detail',
        'el:#modal-post-img',
        'el:#modal-comments-list',
        'el:#modal-comment-form',
        'el:#modal-comment-input',
        'handler:openPostDetailModal'
      ],
      async run(ctx) {
        const { page, a } = ctx;
        for (const w of [1280, 1440]) {
          await page.setViewportSize({ width: w, height: 900 });
          for (const kind of ['portrait', 'landscape']) {
            await preparePost(page, {
              image: kind === 'portrait' ? PORTRAIT_IMG : LANDSCAPE_IMG,
              comments: SAMPLE_COMMENTS
            });
            await openPost(page, 3001);
            await page.waitForFunction(() => {
              const img = document.getElementById('modal-post-img');
              return img && img.complete && img.naturalWidth > 0;
            }, { timeout: 5000 });
            const L = await layout(page);
            a.ok(L.modalOpen, 'post modal is open at ' + w + ' ' + kind);
            a.equal(L.cardDir, 'row', 'card is a row at ' + w + ' ' + kind);
            a.ok(L.commentsRightOfPhoto, 'comments are to the right of the photo at ' + w + ' ' + kind);
            a.ok(!L.commentsBelowPhoto, 'comments are not under the photo at ' + w + ' ' + kind);
            a.ok(L.listInSidebar && L.formInSidebar, 'comments list and form are in the right column at ' + w + ' ' + kind);
            a.ok(L.formReachable, 'comment box is reachable at ' + w + ' ' + kind);
            a.equal(L.objectFit, 'contain', 'photo uses object-fit contain at ' + w + ' ' + kind);
            a.ok(L.imgInside, 'photo stays inside the media box at ' + w + ' ' + kind);
            a.ok(L.aspectOk, 'photo shows whole (aspect preserved) at ' + w + ' ' + kind);
            if (w === 1280) await shot(page, '1280-' + kind + '-comments');
          }
        }
        try { await page.setViewportSize({ width: 390, height: 844 }); } catch (e) {}
      }
    },
    {
      name: 'At 390 and 412 the post view stays stacked (comments under the photo)',
      accounts: ['personal'],
      covers: ['el:#modal-post-detail', 'el:#modal-comments-list', 'el:#modal-comment-form'],
      async run(ctx) {
        const { page, a } = ctx;
        for (const w of [390, 412]) {
          await page.setViewportSize({ width: w, height: 844 });
          await preparePost(page, { image: PORTRAIT_IMG, comments: SAMPLE_COMMENTS });
          await openPost(page, 3001);
          await page.waitForFunction(() => {
            const img = document.getElementById('modal-post-img');
            return img && img.complete && img.naturalWidth > 0;
          }, { timeout: 5000 });
          const L = await layout(page);
          a.ok(L.modalOpen, 'post modal is open at ' + w);
          a.equal(L.cardDir, 'column', 'card stays a column at ' + w);
          a.ok(L.commentsBelowPhoto, 'comments stay under the photo at ' + w);
          a.ok(!L.commentsRightOfPhoto, 'comments are not beside the photo at ' + w);
          a.ok(L.formInSidebar && L.listInSidebar, 'comments block still under the photo at ' + w);
          a.equal(L.objectFit, 'contain', 'photo uses object-fit contain at ' + w);
          a.ok(L.imgInside, 'photo stays inside the media box at ' + w);
          a.ok(L.aspectOk, 'photo shows whole at ' + w);
          if (w === 390) await shot(page, '390-stacked');
        }
        try { await page.setViewportSize({ width: 390, height: 844 }); } catch (e) {}
      }
    },
    {
      name: 'Posting a comment works in the desktop two-column layout',
      accounts: ['personal'],
      covers: ['el:#modal-comment-form', 'el:#modal-comment-input', 'el:#btn-modal-post-comment'],
      async run(ctx) {
        const { page, a } = ctx;
        await page.setViewportSize({ width: 1280, height: 900 });
        await preparePost(page, { image: LANDSCAPE_IMG, comments: SAMPLE_COMMENTS });
        await openPost(page, 3001);
        const L = await layout(page);
        a.ok(L.commentsRightOfPhoto, 'desktop two-column layout is in effect');
        a.ok(L.formReachable, 'comment box is reachable before posting');
        await page.evaluate(() => {
          const inp = document.getElementById('modal-comment-input');
          if (inp) {
            inp.focus();
            inp.value = 'Desktop layout comment';
            inp.dispatchEvent(new Event('input', { bubbles: true }));
          }
          const form = document.getElementById('modal-comment-form');
          if (form && typeof form.requestSubmit === 'function') form.requestSubmit();
          else document.getElementById('btn-modal-post-comment')?.click();
        });
        await page.waitForTimeout(250);
        const posted = await page.evaluate(() => {
          const p = (state.posts || []).find((x) => String(x.id) === '3001');
          const texts = ((p && p.comments) || []).map((c) => c.text || c.body || '').join('\n');
          const list = (document.getElementById('modal-comments-list') || {}).innerText || '';
          return /Desktop layout comment/.test(texts + '\n' + list);
        });
        a.ok(posted, 'the new comment appears in the list');
        const after = await layout(page);
        a.ok(after.commentsRightOfPhoto, 'layout stays two-column after posting');
        a.ok(after.formReachable, 'comment box stays reachable after posting');
        try { await page.setViewportSize({ width: 390, height: 844 }); } catch (e) {}
      }
    },
    {
      name: 'A failed comment save shows an error in the desktop layout',
      accounts: ['personal'],
      covers: ['el:#modal-comment-form', 'el:#toast', 'el:#toast-text'],
      async run(ctx) {
        const { page, a } = ctx;
        await page.setViewportSize({ width: 1280, height: 900 });
        await preparePost(page, { image: PORTRAIT_IMG, comments: SAMPLE_COMMENTS });
        await openPost(page, 3001);
        const L = await layout(page);
        a.ok(L.commentsRightOfPhoto, 'desktop two-column layout is in effect');
        await page.evaluate(() => {
          window.__prevCommentFb = { ready: window.firebaseReady, fb: window.firebase };
          window.firebaseReady = true;
          window.firebase = {
            db: {},
            doc: function () { return { path: 'posts/3001' }; },
            setDoc: function () { return Promise.reject(new Error('unavailable')); }
          };
          const t = document.getElementById('toast-text');
          if (t) t.textContent = '';
        });
        await page.evaluate(() => {
          const inp = document.getElementById('modal-comment-input');
          if (inp) {
            inp.focus();
            inp.value = 'This save should fail';
            inp.dispatchEvent(new Event('input', { bubbles: true }));
          }
          const form = document.getElementById('modal-comment-form');
          if (form && typeof form.requestSubmit === 'function') form.requestSubmit();
          else document.getElementById('btn-modal-post-comment')?.click();
        });
        await page.waitForFunction(() => {
          const toast = document.getElementById('toast');
          const text = ((document.getElementById('toast-text') || {}).textContent || '');
          return toast && toast.classList.contains('opacity-100') && /couldn'?t post the comment/i.test(text);
        }, { timeout: 4000 });
        const err = await page.evaluate(() => {
          const toast = document.getElementById('toast');
          return {
            text: ((document.getElementById('toast-text') || {}).textContent || '').trim(),
            visible: !!(toast && toast.classList.contains('opacity-100')),
            modalOpen: !document.getElementById('modal-post-detail').classList.contains('hidden')
          };
        });
        a.ok(err.visible, 'an error toast is shown');
        a.ok(/couldn'?t post the comment/i.test(err.text) && /try again/i.test(err.text), 'error toast explains the failed comment save');
        a.ok(err.modalOpen, 'post modal stays open after the failed save');
        const after = await layout(page);
        a.ok(after.commentsRightOfPhoto, 'error appears in the two-column layout');
        a.ok(after.formReachable, 'comment box stays reachable after the error');
        await page.evaluate(() => {
          const prev = window.__prevCommentFb || {};
          window.firebaseReady = prev.ready;
          window.firebase = prev.fb;
        });
        try { await page.setViewportSize({ width: 390, height: 844 }); } catch (e) {}
      }
    }
  ]
};
