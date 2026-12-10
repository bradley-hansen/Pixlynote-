'use strict';

/**
 * COS-136: accidental ("phantom") likes on a phone.
 * Real touch input is sent through Chrome's own touch pipeline (Input.dispatchTouchEvent), so scrolling, tap
 * detection and the browser's own click / dblclick handling are all the real thing.
 *
 * Failure side: scroll or swipe on a photo, taps that are far apart, a held finger, or a second tap that lands
 * on the post window the first tap just opened must NOT like.
 * Success side: a real double-tap on a photo likes, a double tap in the open post likes, the heart button likes
 * and unlikes, and a mouse double-click is untouched.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startTouch(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const send = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  const api = {
    cdp,
    async tap(x, y, holdMs) {
      await send('touchStart', [{ x, y, id: 1 }]);
      await sleep(holdMs || 40);
      await send('touchEnd', []);
    },
    async swipe(x, y0, y1) {
      await send('touchStart', [{ x, y: y0, id: 1 }]);
      for (let i = 1; i <= 4; i++) { await send('touchMove', [{ x, y: y0 + ((y1 - y0) * i) / 4, id: 1 }]); await sleep(16); }
      await send('touchEnd', []);
    },
    async stop() {
      try { await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false }); } catch (e) {}
      try { await cdp.detach(); } catch (e) {}
    }
  };
  return api;
}

async function openFeedPhoto(page, h) {
  await h.closeOverlays(page);
  await h.gotoMainTab(page, 'feed');
  await page.waitForSelector('.post-image-wrapper', { timeout: 8000 });
  const id = await page.evaluate(() => {
    const w = document.querySelector('.post-image-wrapper');
    w.scrollIntoView({ block: 'center' });
    return w.dataset.postId;
  });
  await sleep(300);
  await page.evaluate((pid) => { togglePostLike(pid, false); }, id);
  await sleep(100);
  return id;
}

const photoBox = (page, id) => page.evaluate((pid) => {
  const b = document.querySelector('.post-image-wrapper[data-post-id="' + pid + '"]').getBoundingClientRect();
  return { x: b.x, y: b.y, w: b.width, h: b.height };
}, id);
const isLiked = (page, id) => page.evaluate((pid) => state.likedPostIds.has(String(pid)), id);

// Earlier suites on the same page (e.g. 13 New Chat) can leave window._exploreUserDir without a notes array, which
// makes the app's renderExplore throw. Same test-only guard as suite 130 (a7f4b0f on main); the app code is not changed.
async function guardExploreDir(page) {
  await page.evaluate(() => {
    const d = window._exploreUserDir;
    if (d && !Array.isArray(d.notes)) window._exploreUserDir = Object.assign({}, d, { notes: [] });
  }).catch(() => {});
}

async function withTouch(page, fn) {
  const touch = await startTouch(page);
  try { await fn(touch); } finally { await touch.stop(); }
}

module.exports = {
  name: 'Phantom likes',
  tests: [
    {
      name: 'Phantom likes: two quick scroll flicks across a photo do not like it',
      accounts: ['personal'],
      async run({ page, h, a }) {
        await guardExploreDir(page);
        const id = await openFeedPhoto(page, h);
        await withTouch(page, async (t) => {
          const r = await photoBox(page, id);
          await t.swipe(r.x + r.w / 2, r.y + r.h * 0.6, r.y + r.h * 0.5);
          await sleep(100);
          await t.swipe(r.x + r.w / 2, r.y + r.h * 0.6, r.y + r.h * 0.5);
          await sleep(500);
          a.equal(await isLiked(page, id), false, 'two scroll flicks 100 ms apart must not like the photo');
          // a scroll flick right before one genuine tap is not a double tap either
          const r2 = await photoBox(page, id);
          await t.swipe(r2.x + r2.w / 2, r2.y + r2.h * 0.6, r2.y + r2.h * 0.5);
          await sleep(60);
          const r3 = await photoBox(page, id);
          await t.tap(r3.x + r3.w / 2, r3.y + r3.h / 2);
          await sleep(400);
          a.equal(await isLiked(page, id), false, 'a flick followed by one tap must not like the photo');
        });
      }
    },
    {
      name: 'Phantom likes: a horizontal swipe, a held finger and a cancelled touch never count as taps',
      accounts: ['personal'],
      async run({ page, h, a }) {
        await guardExploreDir(page);
        const id = await openFeedPhoto(page, h);
        await withTouch(page, async (t) => {
          const r = await photoBox(page, id);
          const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
          // sideways drag, then a tap
          await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx - 80, y: cy, id: 1 }] });
          for (let i = 1; i <= 4; i++) { await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx - 80 + i * 40, y: cy, id: 1 }] }); await sleep(16); }
          await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await sleep(60);
          await t.tap(cx, cy);
          await sleep(400);
          a.equal(await isLiked(page, id), false, 'sideways swipe + tap must not like');
          // finger held down 600 ms (a press, not a tap) followed by a tap
          await t.tap(cx, cy, 600);
          await sleep(60);
          await t.tap(cx, cy);
          await sleep(400);
          a.equal(await isLiked(page, id), false, 'a long press + tap must not like');
          // touch cancelled by the system, then a tap
          await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: cy, id: 1 }] });
          await sleep(30);
          await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
          await sleep(60);
          await t.tap(cx, cy);
          await sleep(400);
          a.equal(await isLiked(page, id), false, 'a cancelled touch + tap must not like');
        });
      }
    },
    {
      name: 'Phantom likes: two taps far apart, or too slow, on a photo do not like it',
      accounts: ['personal'],
      async run({ page, h, a }) {
        await guardExploreDir(page);
        const id = await openFeedPhoto(page, h);
        await withTouch(page, async (t) => {
          const r = await photoBox(page, id);
          await t.tap(r.x + 40, r.y + 40);
          await sleep(120);
          await t.tap(r.x + r.w - 40, r.y + r.h - 40);
          await sleep(700);
          a.equal(await isLiked(page, id), false, 'two taps in opposite corners must not like');
          await t.tap(r.x + r.w / 2, r.y + r.h / 2);
          await sleep(900);
          await t.tap(r.x + r.w / 2, r.y + r.h / 2);
          await sleep(700);
          a.equal(await isLiked(page, id), false, 'two taps 900 ms apart must not like');
        });
      }
    },
    {
      name: 'Phantom likes: an intentional double-tap on a photo still likes, and the heart button still unlikes',
      accounts: ['personal'],
      async run({ page, h, a }) {
        await guardExploreDir(page);
        const id = await openFeedPhoto(page, h);
        await withTouch(page, async (t) => {
          const r = await photoBox(page, id);
          const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
          await t.tap(cx, cy);
          await sleep(100);
          await t.tap(cx + 6, cy + 4);
          await sleep(400);
          a.equal(await isLiked(page, id), true, 'a quick double-tap on the same spot likes the photo');
          // a third tap right after must not undo or redo anything
          await t.tap(cx, cy);
          await sleep(400);
          a.equal(await isLiked(page, id), true, 'a single tap afterwards leaves it liked');
          // heart button: tap unlikes, tap again likes
          await page.evaluate((pid) => { document.querySelector('.btn-like-post[data-post-id="' + pid + '"]').scrollIntoView({ block: 'center' }); }, id);
          await page.waitForFunction((pid) => { const r = document.querySelector('.btn-like-post[data-post-id="' + pid + '"]').getBoundingClientRect(); return r.width > 4 && r.height > 4; }, id, { timeout: 5000 });
          await sleep(300);
          const bb = await page.evaluate((pid) => { const b = document.querySelector('.btn-like-post[data-post-id="' + pid + '"]').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }, id);
          await t.tap(bb.x, bb.y);
          await sleep(500);
          a.equal(await isLiked(page, id), false, 'tapping the heart button unlikes');
          const bb2 = await page.evaluate((pid) => { const b = document.querySelector('.btn-like-post[data-post-id="' + pid + '"]').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }, id);
          await t.tap(bb2.x, bb2.y);
          await sleep(500);
          a.equal(await isLiked(page, id), true, 'tapping the heart button again likes');
        });
        await page.evaluate((pid) => { togglePostLike(pid, false); }, id);
      }
    },
    {
      name: 'Phantom likes: double-tapping an Explore tile opens the post but does not like it',
      accounts: ['personal'],
      async run({ page, h, a }) {
        await guardExploreDir(page);
        await h.closeOverlays(page);
        // the shared closeOverlays helper hides every element whose id starts with "modal-", including the heart icon in the post window
        await page.evaluate(() => { const i = document.getElementById('modal-like-icon'); if (i) i.style.display = ''; });
        await h.gotoMainTab(page, 'explore');
        await page.waitForSelector('.explore-grid-item', { timeout: 8000 });
        await sleep(400);
        const id = await page.evaluate(() => {
          const w = document.querySelector('.explore-grid-item');
          const b = w.getBoundingClientRect();
          window.scrollBy(0, b.y - 150);
          return w.dataset.postId;
        });
        await sleep(300);
        await page.evaluate((pid) => { togglePostLike(pid, false); }, id);
        await withTouch(page, async (t) => {
          const p = await page.evaluate((pid) => { const b = document.querySelector('.explore-grid-item[data-post-id="' + pid + '"]').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }, id);
          await t.tap(p.x, p.y);
          await sleep(120);
          await t.tap(p.x, p.y);
          await sleep(700);
          a.equal(String(await page.evaluate(() => state.currentModalPostId)), String(id), 'the post window opened');
          a.equal(await isLiked(page, id), false, 'the second tap landed on the window the first tap opened and must not like');
          // once the person has seen the post, a deliberate double-tap on its photo still likes
          const m = await page.evaluate(() => { const b = document.getElementById('modal-post-img').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
          await t.tap(m.x, m.y);
          await sleep(100);
          await t.tap(m.x, m.y);
          await sleep(500);
          a.equal(await isLiked(page, id), true, 'a deliberate double-tap on the open post photo likes');
          // the modal heart button unlikes with a normal tap
          await page.evaluate(() => { document.getElementById('btn-modal-like').scrollIntoView({ block: 'center' }); });
          await page.waitForFunction(() => { const r = document.getElementById('btn-modal-like').getBoundingClientRect(); return r.width > 4 && r.height > 4; }, null, { timeout: 5000 });
          await sleep(300);
          const hb2 = await page.evaluate(() => { const r = document.getElementById('btn-modal-like').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
          await t.tap(hb2.x, hb2.y);
          await sleep(500);
          a.equal(await isLiked(page, id), false, 'the open post heart button unlikes');
        });
        await page.evaluate((pid) => { togglePostLike(pid, false); }, id);
        await h.closeOverlays(page);
      }
    },
    {
      name: 'Phantom likes: a mouse double-click on a photo and in the open post still likes (desktop unchanged)',
      accounts: ['personal'],
      async run({ page, h, a }) {
        await guardExploreDir(page);
        const id = await openFeedPhoto(page, h);
        await page.dblclick('.post-image-wrapper[data-post-id="' + id + '"]');
        await sleep(300);
        a.equal(await isLiked(page, id), true, 'double-click on the feed photo likes');
        await page.evaluate((pid) => { togglePostLike(pid, false); }, id);
        await page.evaluate((pid) => { openPostDetailModal(pid); }, id);
        await page.waitForSelector('#modal-post-detail:not(.hidden)', { timeout: 4000 });
        await page.dblclick('#modal-post-img');
        await sleep(300);
        a.equal(await isLiked(page, id), true, 'double-click on the open post photo likes right away with a mouse');
        await page.evaluate((pid) => { togglePostLike(pid, false); }, id);
        await h.closeOverlays(page);
      }
    }
  ]
};
