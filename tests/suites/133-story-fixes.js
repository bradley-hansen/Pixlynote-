'use strict';

/**
 * Story fixes (COS-139): share icon, caption box on the Story tab, whole picture in the viewer (no crop),
 * and a viewer list that only names people who really opened the story.
 */

const fs = require('fs');
const path = require('path');
const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const SHOTS = process.env.STORY_FIXES_SHOTS || '';
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: false });
}

// 16:9 picture: red band on the far left, green band on the far right, blue middle.
const WIDE_IMG = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#2563eb"/><rect x="0" y="0" width="200" height="900" fill="#dc2626"/><rect x="1400" y="0" width="200" height="900" fill="#16a34a"/><text x="800" y="470" text-anchor="middle" fill="white" font-size="80" font-family="sans-serif">CENTER</text></svg>');
const SHARE_PATH_START = 'M8.684 13.342C8.886 12.938';

const SIZES = [
  { label: 'phone', width: 390, height: 844 },
  { label: 'desktop', width: 1280, height: 800 }
];

// Earlier suites on the same page (e.g. 13 New Chat) can leave window._exploreUserDir without a notes array, which
// makes the app's renderExplore throw when a test opens Explore. Same test-only guard as suites 130 and 131 (app code unchanged).
async function guardExploreDir(page) {
  await page.evaluate(() => {
    const d = window._exploreUserDir;
    if (d && !Array.isArray(d.notes)) window._exploreUserDir = Object.assign({}, d, { notes: [] });
  }).catch(() => {});
}

async function openCreate(page, mode) {
  await page.evaluate((m) => { openCreatePostModal(m); }, mode || 'post');
  await page.waitForSelector('#create-caption-input', { state: 'attached' });
  await page.waitForTimeout(100);
}
async function resetCreate(page) {
  await page.evaluate(() => {
    try { closeCreatePostModal(); } catch (e) {}
    const c = document.getElementById('create-caption-input'); if (c) c.value = '';
    state.selectedCreateImage = null;
    isCreatingPost = false;
  });
}
function colorAt(page, selector, fx, fy) {
  // Screenshot the element and read one pixel at the given fraction of its box.
  return page.locator(selector).screenshot().then((buf) => page.evaluate(async ({ b64, fx, fy }) => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = 'data:image/png;base64,' + b64; });
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(Math.min(img.width - 1, Math.floor(img.width * fx)), Math.min(img.height - 1, Math.floor(img.height * fy)), 1, 1).data;
    return [d[0], d[1], d[2]];
  }, { b64: buf.toString('base64'), fx, fy }));
}
const near = (rgb, want, tol) => rgb.every((v, i) => Math.abs(v - want[i]) <= (tol || 40));

async function viewsInstall(page, seed) {
  await page.evaluate(installPixlyMockFirestore, seed || {});
  await page.evaluate(() => { window._storyViewSent = new Set(); try { Object.keys(localStorage).filter((k) => k.indexOf('pixly_story_views_sent_') === 0).forEach((k) => localStorage.removeItem(k)); } catch (e) {} });
}
async function viewsUninstall(page) {
  await page.evaluate(() => { try { closeStoryViewer(); } catch (e) {} state.privilegedReadOnly = false; });
  await page.evaluate(uninstallPixlyMockFirestore);
}
const viewWrites = (page) => page.evaluate(() => (window.__pfs ? window.__pfs.writes : []).filter((w) => w.path.indexOf('storyViews/') === 0).map((w) => ({ path: w.path, data: w.data })));
const otherStory = (id, extra) => Object.assign({ id: id, username: 'gemini.bughunter', author: 'gemini.bughunter', image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', timestamp: Date.now() - 60000, caption: 'hi' }, extra || {});

module.exports = {
  name: 'Story fixes',
  tests: [
    {
      name: 'Story Share buttons use the three-connected-circles icon (same path as the post Share button), not the paper-plane triangle',
      accounts: ['personal'],
      covers: ['el:#btn-story-viewer-share', 'el:#btn-story-owner-share'],
      async run({ page, a }) {
        const r = await page.evaluate(() => {
          const d = (sel) => { const p = document.querySelector(sel + ' svg path'); return p ? p.getAttribute('d') : ''; };
          return { viewer: d('#btn-story-viewer-share'), owner: d('#btn-story-owner-share'), post: d('#btn-modal-share') };
        });
        a.ok(r.post.indexOf(SHARE_PATH_START) === 0, 'reference post Share icon is the three-circles path');
        a.equal(r.viewer, r.post, 'viewer Share icon is exactly the post Share icon');
        a.equal(r.owner, r.post, 'owner Share icon is exactly the post Share icon');
        a.ok(r.viewer.indexOf('M12 19l9 2-9-18-9 18') === -1 && r.owner.indexOf('M12 19l9 2-9-18-9 18') === -1, 'no paper-plane path left');
      }
    },
    {
      name: 'Caption box: greyed out and disabled on the Story tab, back on for Post; a Story from the Story tab carries no caption',
      accounts: ['personal'],
      covers: ['el:#create-caption-input', 'el:#create-mode-tab-story', 'el:#create-mode-tab-post', 'el:#btn-submit-story', 'handler:handleCreateStoryAction'],
      async run({ page, h, a }) {
        for (const sz of SIZES) {
          await page.setViewportSize({ width: sz.width, height: sz.height });
          await h.gotoMainTab(page, 'feed');
          await openCreate(page, 'post');
          const st = () => page.evaluate(() => {
            const i = document.getElementById('create-caption-input');
            const n = document.getElementById('create-caption-story-note');
            return { disabled: i.disabled, op: getComputedStyle(i).opacity, noteShown: !n.classList.contains('hidden'), value: i.value, sugInert: document.getElementById('create-caption-suggestions').hasAttribute('inert') };
          });
          let s = await st();
          a.equal(s.disabled, false, sz.label + ': Post tab starts with the caption box on');
          await page.fill('#create-caption-input', 'typed on post ' + sz.label);
          await page.click('#create-mode-tab-story');
          s = await st();
          a.equal(s.disabled, true, sz.label + ': Story tab disables the caption box');
          a.ok(Number(s.op) < 0.8, sz.label + ': Story tab greys the caption box out (opacity ' + s.op + ')');
          a.equal(s.noteShown, true, sz.label + ': a short note says Stories do not use a caption');
          a.equal(s.sugInert, true, sz.label + ': suggested-caption chips are switched off too');
          const typed = await page.locator('#create-caption-input').evaluate((el) => { try { el.focus(); } catch (e) {} return document.activeElement === el; });
          a.equal(typed, false, sz.label + ': the disabled box cannot take focus');
          await page.waitForTimeout(400);
          await shot(page, 'caption-story-tab-' + sz.label);
          // Story posted from the Story tab: the earlier Post-tab text does not ride along.
          await page.evaluate((img) => { state.selectedCreateImage = img; }, h.tinyPng());
          const before = await page.evaluate(() => (state.userStories || []).length);
          await page.click('#btn-submit-story');
          await page.waitForTimeout(300);
          const made = await page.evaluate((n) => { const l = state.userStories || []; return l.length > n ? l[l.length - 1] : null; }, before);
          a.ok(made, sz.label + ': the story was created');
          a.equal(made && made.caption, '', sz.label + ': story from the Story tab has no caption');
          await resetCreate(page);
          await page.waitForTimeout(1300);
          // Back to Post: box is on again and keeps working.
          await openCreate(page, 'post');
          await page.click('#create-mode-tab-story');
          await page.click('#create-mode-tab-post');
          s = await st();
          a.equal(s.disabled, false, sz.label + ': switching back to Post turns the caption box on');
          a.equal(s.noteShown, false, sz.label + ': the Story note is gone on Post');
          a.equal(s.sugInert, false, sz.label + ': chips are back on Post');
          await page.fill('#create-caption-input', 'works again');
          a.equal(await page.inputValue('#create-caption-input'), 'works again', sz.label + ': can type again on Post');
          await shot(page, 'caption-post-tab-' + sz.label);
          await resetCreate(page);
        }
        await page.setViewportSize({ width: 390, height: 844 });
      }
    },
    {
      name: 'Caption: a caption typed on the Post tab and shared with "Share as Story" still shows on the story',
      accounts: ['personal'],
      covers: ['el:#btn-submit-story', 'el:#story-viewer-caption', 'handler:displayStorySlide'],
      async run({ page, h, a }) {
        await h.gotoMainTab(page, 'feed');
        await page.evaluate(() => { state.userStories = []; });
        await openCreate(page, 'post');
        await page.fill('#create-caption-input', 'caption from post tab');
        await page.evaluate((img) => { state.selectedCreateImage = img; }, h.tinyPng());
        await page.click('#btn-submit-story');
        await page.waitForTimeout(300);
        await h.gotoMainTab(page, 'profile');
        await page.evaluate(() => openStoryViewer(0));
        await page.waitForTimeout(250);
        const cap = await page.evaluate(() => { const c = document.getElementById('story-viewer-caption'); return { hidden: c.classList.contains('hidden'), text: c.textContent }; });
        a.equal(cap.hidden, false, 'caption overlay is visible');
        a.equal(cap.text, 'caption from post tab', 'overlay shows the typed caption');
        await page.evaluate(() => closeStoryViewer());
        await resetCreate(page);
        await page.waitForTimeout(1300);
      }
    },
    {
      name: 'Crop: the story viewer shows the whole 16:9 picture on phone and desktop (nothing cut off left or right), with a blurred fill',
      accounts: ['personal'],
      covers: ['handler:openStoryViewer', 'handler:displayStorySlide'],
      async run({ page, h, a }) {
        for (const sz of SIZES) {
          await page.setViewportSize({ width: sz.width, height: sz.height });
          await h.gotoMainTab(page, 'feed');
          await page.evaluate((img) => {
            state.userStories = [{ id: Date.now(), username: state.currentUser.username, image: img, caption: '', isUser: true, timestamp: Date.now(), audience: 'public' }];
            state.hasActiveUserStory = true;
            openStoryViewer(0);
          }, WIDE_IMG);
          await page.waitForTimeout(500);
          const g = await page.evaluate(() => {
            const i = document.getElementById('story-viewer-image'); const b = document.getElementById('story-viewer-image-bg');
            const r = i.getBoundingClientRect();
            return { fit: getComputedStyle(i).objectFit, bgSrcSame: b.src === i.src, bgBlur: getComputedStyle(b).filter, w: r.width, h: r.height };
          });
          a.equal(g.fit, 'contain', sz.label + ': picture uses contain');
          a.ok(g.bgSrcSame && /blur/.test(g.bgBlur), sz.label + ': blurred copy of the picture sits behind it');
          // The picture is 16:9, so it fills the width; the red/green bands are the outer 12.5% of the picture.
          // Inside the image element, with contain, the red band is at the far left and the green band at the far right.
          const left = await colorAt(page, '#story-viewer-image', 0.02, 0.5);
          const right = await colorAt(page, '#story-viewer-image', 0.98, 0.5);
          const mid = await colorAt(page, '#story-viewer-image', 0.5, 0.2);
          a.ok(near(left, [220, 38, 38]), sz.label + ': far-left red band is visible (got ' + left + ')');
          a.ok(near(right, [22, 163, 74]), sz.label + ': far-right green band is visible (got ' + right + ')');
          a.ok(!near(mid, [220, 38, 38]) && !near(mid, [22, 163, 74]), sz.label + ': top-middle is neither band (blurred fill, not the bands)');
          await shot(page, 'crop-wide-' + sz.label);
          await page.evaluate(() => closeStoryViewer());
        }
        await page.setViewportSize({ width: 390, height: 844 });
      }
    },
    {
      name: 'Viewers: the list is never guessed from the following list; an owner with no recorded views sees 0 and "No viewers yet"',
      accounts: ['personal'],
      covers: ['el:#btn-story-viewers', 'el:#btn-close-story-viewers', 'handler:getStoryViewersList'],
      async run({ page, h, a }) {
        await h.gotoMainTab(page, 'feed');
        await viewsInstall(page, {});
        const following = await page.evaluate(() => (state.following || []).length);
        a.ok(following > 0, 'test account follows people (so the old fake list would have shown some)');
        await page.evaluate(() => {
          state.userStories = [{ id: 7001, username: state.currentUser.username, image: document.getElementById('story-viewer-image').src || '', isUser: true, timestamp: Date.now(), audience: 'public' }];
          state.userStories[0].image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
          openStoryViewer(0);
        });
        await page.waitForTimeout(400);
        a.equal(await page.textContent('#story-viewers-count'), '0', 'count is 0');
        await page.click('#btn-story-viewers');
        await page.waitForTimeout(250);
        const txt = await page.evaluate(() => document.getElementById('story-viewers-list').textContent.replace(/\s+/g, ' ').trim());
        a.equal(txt, 'No viewers yet', 'list says No viewers yet');
        await page.click('#btn-close-story-viewers');
        await viewsUninstall(page);
      }
    },
    {
      name: 'Viewers: the owner sees exactly the accounts with a recorded view of THAT story (no duplicates, no owner, no other stories)',
      accounts: ['personal'],
      covers: ['el:#btn-story-viewers', 'el:#btn-close-story-viewers'],
      async run({ page, h, a, account }) {
        await h.gotoMainTab(page, 'feed');
        const me = account.username;
        const seed = {};
        const row = (sid, viewer, t) => { seed['storyViews/' + me + '__' + sid + '__' + viewer] = { owner: me, storyId: String(sid), viewer: viewer, viewedAt: t }; };
        row(7002, 'alice_v', 3000); row(7002, 'bob_v', 2000); row(7002, me, 1000);
        row(7999, 'someone_else', 5000);
        seed['storyViews/other_owner__7002__zed'] = { owner: 'other_owner', storyId: '7002', viewer: 'zed', viewedAt: 9 };
        await viewsInstall(page, seed);
        for (const sz of SIZES) {
          await page.setViewportSize({ width: sz.width, height: sz.height });
          await page.evaluate(() => {
            state.userStories = [{ id: 7002, username: state.currentUser.username, image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', isUser: true, timestamp: Date.now(), audience: 'public' }];
            state.hasActiveUserStory = true;
            openStoryViewer(0);
          });
          await page.waitForFunction(() => document.getElementById('story-viewers-count').textContent === '2', null, { timeout: 5000 });
          await page.click('#btn-story-viewers');
          await page.waitForTimeout(300);
          const names = await page.evaluate(() => Array.from(document.querySelectorAll('#story-viewers-list .text-white\\/60')).map((e) => e.textContent.trim()));
          a.equal(JSON.stringify(names), JSON.stringify(['@alice_v', '@bob_v']), sz.label + ': list is exactly the two real viewers, newest first');
          a.equal(await page.textContent('#story-viewers-sheet-count'), '2', sz.label + ': sheet count matches');
          await shot(page, 'viewers-' + sz.label);
          await page.click('#btn-close-story-viewers');
          await page.evaluate(() => closeStoryViewer());
        }
        await page.setViewportSize({ width: 390, height: 844 });
        await viewsUninstall(page);
      }
    },
    {
      name: 'Viewers: if the view list cannot be read (offline / denied), the owner sees 0, never a made-up list, and the story still plays',
      accounts: ['personal'],
      covers: ['el:#btn-story-viewers', 'el:#btn-close-story-viewers'],
      async run({ page, h, a }) {
        await h.gotoMainTab(page, 'feed');
        await viewsInstall(page, {});
        await page.evaluate(() => { window.firebase.getDocs = async () => { throw Object.assign(new Error('denied'), { code: 'permission-denied' }); }; });
        await page.evaluate(() => {
          state.userStories = [{ id: 7003, username: state.currentUser.username, image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', isUser: true, timestamp: Date.now(), audience: 'public' }];
          openStoryViewer(0);
        });
        await page.waitForTimeout(400);
        a.ok(await h.isVisible(page, '#modal-story-viewer'), 'story viewer still opens');
        a.equal(await page.textContent('#story-viewers-count'), '0', 'count stays 0');
        await page.click('#btn-story-viewers');
        await page.waitForTimeout(250);
        a.equal(await page.evaluate(() => document.getElementById('story-viewers-list').textContent.replace(/\s+/g, ' ').trim()), 'No viewers yet', 'list says No viewers yet');
        await page.click('#btn-close-story-viewers');
        await viewsUninstall(page);
      }
    },
    {
      name: 'Views: opening someone else\'s story records exactly one view under your own account; re-opening and next/prev add nothing',
      accounts: ['personal'],
      covers: ['handler:openStoryViewer', 'handler:displayStorySlide'],
      async run({ page, h, a, account }) {
        await h.gotoMainTab(page, 'feed');
        await viewsInstall(page, {});
        await page.evaluate((s) => { openStoryQueue([s]); }, otherStory(8101));
        await page.waitForTimeout(300);
        let w = await viewWrites(page);
        a.equal(w.length, 1, 'one view written');
        a.equal(w[0].path, 'storyViews/gemini.bughunter__8101__' + account.username, 'doc id is owner__story__viewer');
        a.equal(JSON.stringify(Object.keys(w[0].data).sort()), JSON.stringify(['owner', 'storyId', 'viewedAt', 'viewer']), 'only the four expected fields');
        a.equal(w[0].data.viewer, account.username, 'viewer is the signed-in account');
        a.equal(w[0].data.owner, 'gemini.bughunter', 'owner is the story owner');
        // The owner's side reads that same row back (same owner + story id).
        const back = await page.evaluate(async () => (await loadStoryViewers({ id: 8101, username: 'gemini.bughunter', author: 'gemini.bughunter' })).map((v) => v.username));
        a.equal(JSON.stringify(back), JSON.stringify([account.username]), 'the owner would see exactly this viewer');
        await page.evaluate(() => closeStoryViewer());
        await page.evaluate((s) => { openStoryQueue([s]); }, otherStory(8101));
        await page.waitForTimeout(300);
        await page.evaluate(() => { try { displayStorySlide(state.activeStory); } catch (e) {} });
        a.equal((await viewWrites(page)).length, 1, 're-opening the same story does not write again');
        await page.evaluate(() => closeStoryViewer());
        // A different story from the same owner is a new view.
        await page.evaluate((s) => { openStoryQueue([s]); }, otherStory(8102));
        await page.waitForTimeout(300);
        a.equal((await viewWrites(page)).length, 2, 'a different story is its own view');
        await viewsUninstall(page);
      }
    },
    {
      name: 'Views: nothing is recorded for your own story, while viewing as another account (Privileged Access), signed out, demo stories, placeholders, or just browsing/preloading the story bar',
      accounts: ['personal'],
      covers: ['handler:displayStorySlide', 'handler:isOwnStoryObj'],
      async run({ page, h, a, account }) {
        await h.gotoMainTab(page, 'feed');
        await viewsInstall(page, {});
        await guardExploreDir(page);
        // Browsing: story bar render, feed, explore tab: no views.
        await page.evaluate(() => { try { renderStories(); } catch (e) {} });
        await h.gotoMainTab(page, 'explore');
        await h.gotoMainTab(page, 'feed');
        await page.waitForTimeout(400);
        a.equal((await viewWrites(page)).length, 0, 'browsing the story bar / feed / explore writes no view');
        // Own story
        await page.evaluate(() => {
          state.userStories = [{ id: 8201, username: state.currentUser.username, image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', isUser: true, timestamp: Date.now() }];
          openStoryViewer(0);
        });
        await page.waitForTimeout(300);
        await page.evaluate(() => closeStoryViewer());
        a.equal((await viewWrites(page)).length, 0, 'opening your own story records no view');
        // Privileged Access (viewing as someone else)
        await page.evaluate((s) => { state.privilegedReadOnly = true; openStoryQueue([s]); }, otherStory(8202));
        await page.waitForTimeout(300);
        await page.evaluate(() => { closeStoryViewer(); state.privilegedReadOnly = false; });
        a.equal((await viewWrites(page)).length, 0, 'viewing with Privileged Access records no view (neither the managed account nor the delegate)');
        // Demo seed story, synthetic creator_ story, placeholder
        await page.evaluate(() => { openStoryQueue([{ id: 2, username: 'elena_eats', author: 'elena_eats', image: 'x', timestamp: Date.now() }]); });
        await page.evaluate(() => closeStoryViewer());
        await page.evaluate((s) => { openStoryQueue([Object.assign({}, s, { id: 'creator_gemini.bughunter' })]); }, otherStory(1));
        await page.evaluate(() => closeStoryViewer());
        await page.evaluate((s) => { recordStoryView(Object.assign({}, s, { isEmptyPlaceholder: true })); recordStoryView(Object.assign({}, s, { isConnectedPlaceholder: true })); }, otherStory(8203));
        a.equal((await viewWrites(page)).length, 0, 'demo, synthetic and placeholder stories record nothing');
        // Signed out
        await page.evaluate((s) => { const was = state.isLoggedIn; state.isLoggedIn = false; recordStoryView(s); state.isLoggedIn = was; }, otherStory(8204));
        a.equal((await viewWrites(page)).length, 0, 'signed-out viewer records nothing');
        // Sanity: a real open still records after all of that.
        await page.evaluate((s) => { openStoryQueue([s]); }, otherStory(8205));
        await page.waitForTimeout(300);
        a.equal((await viewWrites(page)).length, 1, 'a real open by this account still records one view');
        await viewsUninstall(page);
      }
    },
    {
      name: 'Views: a failed write never breaks the viewer, and the view is retried on the next real open',
      accounts: ['personal'],
      covers: ['handler:displayStorySlide'],
      async run({ page, h, a }) {
        await h.gotoMainTab(page, 'feed');
        await viewsInstall(page, {});
        await page.evaluate(() => { window.__pfs.failWrites = true; });
        await page.evaluate((s) => { openStoryQueue([s]); }, otherStory(8301));
        await page.waitForTimeout(300);
        a.ok(await h.isVisible(page, '#modal-story-viewer'), 'viewer opens even though the write failed');
        await page.evaluate(() => { closeStoryViewer(); window.__pfs.failWrites = false; });
        a.equal((await viewWrites(page)).length, 0, 'nothing stored while writes fail');
        await page.evaluate((s) => { openStoryQueue([s]); }, otherStory(8301));
        await page.waitForTimeout(300);
        a.equal((await viewWrites(page)).length, 1, 'retried and recorded on the next open');
        await viewsUninstall(page);
      }
    }
  ]
};
