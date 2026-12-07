'use strict';

/**
 * Archive > Stories (COS-127): an owner-only folder in the profile drawer holding the stories whose 24 hours are up.
 * Firestore is the in-page mock (tests/helpers/mock-firestore.js); nothing reaches production. Who may read the cloud
 * copies is proven against the real rules in tests/rules/story-archive.test.js.
 */

const fs = require('fs');
const path = require('path');
const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const SHOTS = process.env.ARCHIVE_SHOTS || path.join(__dirname, '..', '..', 'shots', 'archive-stories');
const DAY = 24 * 60 * 60 * 1000;
const svg = (c1, c2, label) => 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="640"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="' + c1 + '"/><stop offset="100%" stop-color="' + c2 + '"/></linearGradient></defs><rect width="360" height="640" fill="url(#g)"/><text x="180" y="330" text-anchor="middle" fill="white" font-size="26" font-family="sans-serif">' + label + '</text></svg>');

async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png') });
}

async function setup(page, { cloudArchive = {}, live = [], extraDocs = {} } = {}) {
  await page.setViewportSize({ width: 390, height: 844 });
  const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
  const docs = Object.assign({}, extraDocs);
  docs['users/' + me] = { username: me, userStories: live };
  Object.keys(cloudArchive).forEach((id) => { docs['users/' + me + '/storyArchive/' + id] = cloudArchive[id]; });
  await page.evaluate(({ me, live }) => {
    window.__arSnap = { stories: JSON.parse(JSON.stringify(state.userStories || [])), pend: localStorage.getItem('pixly_story_archive_pending_' + me), auth: window._pixlyAuthUsername };
    state.userStories = live;
    localStorage.removeItem('pixly_story_archive_pending_' + me);
  }, { me, live });
  await page.evaluate(installPixlyMockFirestore, docs);
  return me;
}

async function teardown(page, me) {
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
  await page.evaluate((me) => {
    try { closeArchiveModal(); } catch (e) {}
    const s = window.__arSnap; if (!s) return;
    state.userStories = s.stories;
    window._pixlyAuthUsername = s.auth;
    if (s.pend == null) localStorage.removeItem('pixly_story_archive_pending_' + me); else localStorage.setItem('pixly_story_archive_pending_' + me, s.pend);
    try { localStorage.setItem('pixly_user_stories_' + me, JSON.stringify(state.userStories)); } catch (e) {}
    try { if (typeof renderStories === 'function') renderStories(); } catch (e) {}
  }, me).catch(() => {});
}

const story = (id, hoursAgo, caption, img) => ({ id, username: 'x', image: img, caption, timestamp: Date.now() - hoursAgo * 3600 * 1000, audience: 'public' });
const archived = (me, id, hoursAgo, caption, img) => {
  const ts = Date.now() - hoursAgo * 3600 * 1000;
  return { id, username: me, image: img, caption, timestamp: ts, expiredAt: ts + DAY, audience: 'public', archivedAt: ts + DAY };
};

const archiveDocs = (page, me) => page.evaluate((me) => {
  const out = {};
  Object.keys((window.__pfs && window.__pfs.docs) || {}).forEach((p) => { if (p.indexOf('users/' + me + '/storyArchive/') === 0) out[p.split('/').pop()] = window.__pfs.docs[p]; });
  return out;
}, me);

async function openArchive(page, h) {
  await h.openOwnerMenu(page);
  await page.click('#btn-drawer-archive', { timeout: 5000 });
  await page.waitForTimeout(500);
}

const visible = (page, id) => page.evaluate((id) => {
  const el = document.getElementById(id);
  if (!el) return false;
  const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
  return !el.classList.contains('hidden') && cs.display !== 'none' && r.width > 0 && r.height > 0;
}, id);

module.exports = {
  name: 'Archive > Stories',
  tests: [
    {
      name: 'Archive row sits in the profile drawer (after Subscription, before Settings and info) and opens the Archive screen with a Stories folder',
      accounts: ['personal'],
      covers: ['el:#btn-drawer-archive', 'el:#modal-archive', 'el:#btn-archive-folder-stories', 'el:#btn-archive-back', 'el:#btn-archive-close', 'el:#archive-title'],
      async run({ page, h, a }) {
        const me = await setup(page);
        try {
          await h.openOwnerMenu(page);
          const rows = await page.evaluate(() => {
            const card = document.getElementById('profile-drawer-card');
            const btns = Array.from(card.querySelectorAll(':scope > div > button, :scope > div > div > button, button')).filter((b) => b.querySelector('.font-bold.text-xs'));
            return btns.map((b) => b.querySelector('.font-bold.text-xs').textContent.trim() + '|' + ((b.querySelector('.text-\\[10px\\]') || {}).textContent || '').trim());
          });
          const names = rows.map((r) => r.split('|')[0]);
          a.ok(names.indexOf('Archive') > names.indexOf('Subscription') && names.indexOf('Archive') < names.indexOf('Settings and info'), 'Archive is after Subscription and before Settings and info: ' + JSON.stringify(names));
          a.ok(rows.indexOf('Archive|Your expired stories') !== -1, 'Archive row subtitle reads Your expired stories: ' + JSON.stringify(rows));
          await shot(page, '1-drawer-with-archive');
          await page.click('#btn-drawer-archive', { timeout: 5000 });
          await page.waitForTimeout(500);
          a.ok(await visible(page, 'modal-archive'), 'Archive screen opens');
          a.ok(!(await visible(page, 'modal-profile-drawer')), 'The drawer closes behind it');
          a.equal(await page.textContent('#archive-title'), 'Archive', 'Title says Archive');
          a.ok(await visible(page, 'btn-archive-folder-stories'), 'Stories folder is listed');
          await shot(page, '2-archive-screen');
          await page.click('#btn-archive-folder-stories');
          a.equal(await page.textContent('#archive-title'), 'Stories', 'Opening the folder shows Stories');
          await page.click('#btn-archive-back');
          a.equal(await page.textContent('#archive-title'), 'Archive', 'Back returns to the Archive folders');
          await page.click('#btn-archive-close');
          a.ok(!(await visible(page, 'modal-archive')), 'Close leaves the Archive');
        } finally { await teardown(page, me); }
      }
    },
    {
      name: 'Archive empty state: no archived stories yet says so, count 0',
      accounts: ['personal'],
      covers: ['el:#archive-stories-empty', 'el:#archive-stories-count', 'el:#archive-stories-grid', 'el:#archive-stories-loading', 'el:#archive-view-home', 'el:#archive-view-stories'],
      async run({ page, h, a }) {
        const me = await setup(page, { live: [story('ar_live_only', 2, 'still live', svg('#7c3aed', '#0ea5e9', 'live'))] });
        try {
          await openArchive(page, h);
          a.equal((await page.textContent('#archive-stories-count')).trim(), '0 stories', 'Count is 0');
          await page.click('#btn-archive-folder-stories');
          a.ok(await visible(page, 'archive-stories-empty'), 'Empty message shows');
          a.equal(await page.locator('.archive-story-tile').count(), 0, 'No tiles');
          a.ok(!(await visible(page, 'archive-error')), 'No error banner');
          await shot(page, '5-empty-state');
        } finally { await teardown(page, me); }
      }
    },
    {
      name: 'Archive: owner sees expired stories newest first with the date; a story still inside 24 hours is NOT listed; tap opens it with caption and date',
      accounts: ['personal'],
      covers: ['el:#archive-story-img', 'el:#archive-story-date', 'el:#archive-story-caption', 'el:#modal-archive-story', 'el:#btn-archive-story-close', 'el:#btn-archive-story-prev', 'el:#btn-archive-story-next', 'el:#archive-error', 'el:#btn-archive-retry'],
      async run({ page, h, a }) {
        let me;
        me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
        const cloud = {
          old1: archived(me, 'old1', 30 * 24, 'Oldest one', svg('#ef4444', '#f59e0b', 'oldest')),
          new1: archived(me, 'new1', 26, 'Newest expired', svg('#10b981', '#0ea5e9', 'newest')),
          mid1: archived(me, 'mid1', 5 * 24, 'Middle', svg('#6366f1', '#ec4899', 'middle'))
        };
        me = await setup(page, { cloudArchive: cloud, live: [story('ar_live', 3, 'live now', svg('#111827', '#6b7280', 'LIVE'))] });
        try {
          await openArchive(page, h);
          a.equal((await page.textContent('#archive-stories-count')).trim(), '3 stories', 'Folder says 3 stories (the live one is not counted)');
          await page.click('#btn-archive-folder-stories');
          await page.waitForTimeout(200);
          const caps = await page.evaluate(() => (window._archiveItems || []).map((i) => i.caption));
          a.equal(JSON.stringify(caps), JSON.stringify(['Newest expired', 'Middle', 'Oldest one']), 'Newest first');
          a.ok(!caps.includes('live now'), 'The live story is not in the archive');
          const dates = await page.locator('.archive-story-date').allTextContents();
          a.ok(dates.length === 3 && dates.every((d) => /\d{4}/.test(d) && /[A-Z][a-z]{2} \d/.test(d)), 'Each tile shows its date: ' + JSON.stringify(dates));
          await shot(page, '4-stories-list');
          await page.locator('.archive-story-tile').nth(1).click();
          await page.waitForTimeout(250);
          a.ok(await visible(page, 'modal-archive-story'), 'Tapping a story opens it');
          a.equal((await page.textContent('#archive-story-caption')).trim(), 'Middle', 'Shows its caption');
          a.ok(/\d{4}/.test(await page.textContent('#archive-story-date')), 'Shows its date');
          await shot(page, '6-story-viewer');
          await page.click('#btn-archive-story-next');
          a.equal((await page.textContent('#archive-story-caption')).trim(), 'Oldest one', 'Next goes to the older story');
          await page.click('#btn-archive-story-close');
          a.ok(!(await visible(page, 'modal-archive-story')), 'Closing the story returns to the list');
          a.ok(await visible(page, 'archive-stories-grid'), 'List still showing');
        } finally { await teardown(page, me); }
      }
    },
    {
      name: 'Archive expiry keeps a copy: an expired story is archived in the cloud before it leaves the live list; an active story stays live and is not archived; running twice does not duplicate',
      accounts: ['personal'],
      covers: ['handler:pruneExpiredUserStories', 'handler:queueExpiredStoriesForArchive', 'handler:flushStoryArchive', 'handler:loadStoryArchive'],
      async run({ page, h, a }) {
        const me = await setup(page, { live: [story('ar_exp', 25, 'expired caption', svg('#ef4444', '#f59e0b', 'exp')), story('ar_act', 1, 'active caption', svg('#10b981', '#0ea5e9', 'act'))] });
        try {
          await page.evaluate(() => { pruneExpiredUserStories(true); });
          await page.waitForTimeout(500);
          const live = await page.evaluate(() => state.userStories.map((s) => s.id));
          a.equal(JSON.stringify(live), JSON.stringify(['ar_act']), 'Only the active story stays live: ' + JSON.stringify(live));
          const docs = await archiveDocs(page, me);
          a.ok(docs.ar_exp && docs.ar_exp.caption === 'expired caption' && docs.ar_exp.username === me, 'Expired story archived with its caption and owner: ' + JSON.stringify(Object.keys(docs)));
          a.ok(!docs.ar_act, 'Active story is not archived');
          a.equal(Math.round((docs.ar_exp.expiredAt - docs.ar_exp.timestamp) / 3600000), 24, 'expiredAt is 24 hours after it was shared');
          const cloudLive = await page.evaluate((me) => ((window.__pfs.docs['users/' + me] || {}).userStories || []).map((s) => s.id), me);
          a.equal(JSON.stringify(cloudLive), JSON.stringify(['ar_act']), 'The live cloud list lost the expired story only (that part is unchanged)');
          const pend = await page.evaluate((me) => localStorage.getItem('pixly_story_archive_pending_' + me), me);
          a.ok(!pend, 'Nothing left waiting to upload');
          // Again: the story has left the live list, so nothing new is written and nothing duplicates.
          await page.evaluate(() => { window.__pfs.writes.length = 0; pruneExpiredUserStories(true); });
          await page.waitForTimeout(300);
          a.equal(Object.keys(await archiveDocs(page, me)).length, 1, 'No duplicate on a second prune');
          const res = await page.evaluate(async () => { const r = await loadStoryArchive(); return r.items.map((i) => i.id); });
          a.equal(JSON.stringify(res), JSON.stringify(['ar_exp']), 'loadStoryArchive returns just the expired story');
        } finally { await teardown(page, me); }
      }
    },
    {
      name: 'Archive failure: when the archive write fails the story is kept on the device, still shows in the Archive, and uploads on the next try',
      accounts: ['personal'],
      covers: ['handler:storyArchiveDocId'],
      async run({ page, h, a }) {
        const me = await setup(page, { live: [story('ar_fail', 27, 'will retry', svg('#7c3aed', '#ec4899', 'retry'))] });
        try {
          await page.evaluate(() => { window.__pfs.failWrites = true; pruneExpiredUserStories(true); });
          await page.waitForTimeout(500);
          const pend = await page.evaluate((me) => JSON.parse(localStorage.getItem('pixly_story_archive_pending_' + me) || '[]').map((r) => r.id), me);
          a.equal(JSON.stringify(pend), JSON.stringify(['ar_fail']), 'Story is queued on this device: ' + JSON.stringify(pend));
          a.equal(Object.keys(await archiveDocs(page, me)).length, 0, 'Nothing reached the cloud yet');
          await openArchive(page, h);
          a.equal((await page.textContent('#archive-stories-count')).trim(), '1 story', 'Still listed (from this device)');
          await page.evaluate(() => { window.__pfs.failWrites = false; });
          await page.evaluate(async () => { await flushStoryArchive(); });
          a.equal(Object.keys(await archiveDocs(page, me)).join(','), 'ar_fail', 'Next try uploads it');
          a.ok(!(await page.evaluate((me) => localStorage.getItem('pixly_story_archive_pending_' + me), me)), 'Queue is empty after the upload');
        } finally { await teardown(page, me); }
      }
    },
    {
      name: 'Archive failure: when the archive cannot be loaded the owner sees an error with Try again, not a false "no stories"',
      accounts: ['personal'],
      covers: ['handler:refreshArchiveStories'],
      async run({ page, h, a }) {
        const me = await setup(page);
        try {
          await page.evaluate(() => { window.firebase.getDocs = async () => { throw new Error('offline'); }; });
          await openArchive(page, h);
          await page.click('#btn-archive-folder-stories');
          a.ok(await visible(page, 'archive-error'), 'Error banner shows');
          a.ok(!(await visible(page, 'archive-stories-empty')), 'Does not claim there are no stories');
          await shot(page, '7-load-error');
        } finally { await teardown(page, me); }
      }
    },
    {
      name: "Archive owner only: another account's archive never shows here, and a delegate session does not archive or read the owner's stories",
      accounts: ['personal'],
      covers: ['handler:storyArchiveOwnerSession'],
      async run({ page, h, a }) {
        const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
        const other = {
          'users/someone_else/storyArchive/theirs': archived('someone_else', 'theirs', 40, 'SECRET of someone else', svg('#000', '#333', 'theirs'))
        };
        const m2 = await setup(page, { extraDocs: other, live: [story('ar_deleg', 30, 'delegate-expired', svg('#ef4444', '#f59e0b', 'd'))] });
        try {
          // A session signed in as someone else (e.g. Privileged Access) must not queue or upload an archive copy.
          await page.evaluate(() => { window._pixlyAuthUsername = 'a_delegate_user'; pruneExpiredUserStories(true); });
          await page.waitForTimeout(400);
          a.equal(Object.keys(await archiveDocs(page, m2)).length, 0, 'No archive copy written from a non-owner session');
          a.ok(!(await page.evaluate((m) => localStorage.getItem('pixly_story_archive_pending_' + m), m2)), 'Nothing queued from a non-owner session');
          // Archive lists only users/{me}/storyArchive.
          const res = await page.evaluate(async () => { const r = await loadStoryArchive(); return r.items.map((i) => i.caption); });
          a.ok(!res.includes('SECRET of someone else'), "Another account's archive is not in this archive: " + JSON.stringify(res));
        } finally { await teardown(page, m2); }
      }
    }
  ]
};
