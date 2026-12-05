'use strict';

/**
 * Desktop post view (photo left, comments right, >=1024px): the owner
 * Promote/Edit/Delete row must stay fully visible and clickable, never
 * overflowing the right panel or sitting under the round close (X) button.
 * Phone widths stay as they are (X is over the photo, not the header).
 */

const fs = require('fs');
const path = require('path');

const SHOTS = path.join(__dirname, '..', '..', '..', 'desktop-header-actions-notes', 'shots');
const WIDTHS = [1024, 1280, 1440];
const LONG_NAME = 'verylongpixlynoteusername';

async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  const dest = path.join(SHOTS, name + '.png');
  await page.screenshot({ path: dest, fullPage: false });
  return dest;
}

async function restore(page, h, port) {
  try { await page.setViewportSize({ width: 390, height: 844 }); } catch (e) {}
  try {
    await page.evaluate(() => {
      if (typeof closePostDetailModal === 'function') closePostDetailModal();
      if (typeof closeEditContentModal === 'function') closeEditContentModal();
      if (typeof closePromoteModal === 'function') closePromoteModal();
      if (typeof cancelDeletePostConfirm === 'function') cancelDeletePostConfirm();
    });
  } catch (e) {}
  await h.loadApp(page, { port });
  await h.loginAs(page, h.ACCOUNTS.personal);
}

async function openPost(page, id) {
  await page.evaluate((pid) => {
    if (typeof closePostDetailModal === 'function') {
      try { closePostDetailModal(); } catch (e) {}
    }
    if (typeof openPostDetailModal === 'function') openPostDetailModal(pid);
  }, id);
  await page.waitForFunction(() => {
    const m = document.getElementById('modal-post-detail');
    return !!(m && !m.classList.contains('hidden') && m.style.display !== 'none');
  }, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(150);
}

async function prepareOwner(page, username) {
  await page.evaluate((username) => {
    const u = String(username || 'bradley_hansen').replace(/^@/, '');
    state.currentUser.username = u;
    state.currentUser.fullName = 'Bradley Hansen';
    state.currentUser.isPlus = true;
    state.currentUser.isVerified = true;
    state.currentUser.subscriptionStatus = 'active';
    state.currentUser.associatedBusiness = {
      username: 'digitalassetpro',
      avatar: (typeof PIXLYNOTE_SHUTTER_ICON === 'string') ? PIXLYNOTE_SHUTTER_ICON : ''
    };
    const mine = (state.posts || []).find((p) => String(p.id) === '3001')
      || (state.posts || []).find((p) => p.author === 'reg_personal');
    if (mine) {
      mine.author = u;
      mine.authorName = 'Bradley Hansen';
    }
  }, username);
}

function layoutAt(page) {
  return page.evaluate(() => {
    const hit = (id) => {
      const el = document.getElementById(id);
      if (!el) return { present: false, visible: false, fullyVisible: false, clickable: false, text: '', underX: false };
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const hidden = el.classList.contains('hidden') || cs.display === 'none' || cs.visibility === 'hidden' || r.width < 1;
      const xBtn = document.getElementById('btn-close-post-modal');
      const xr = xBtn ? xBtn.getBoundingClientRect() : null;
      const overlapsX = !!(xr && r.right > xr.left + 0.5 && r.left < xr.right - 0.5 && r.bottom > xr.top + 0.5 && r.top < xr.bottom - 0.5);
      const sidebar = document.getElementById('post-detail-sidebar');
      const sr = sidebar ? sidebar.getBoundingClientRect() : null;
      const inSidebar = !!(sr && r.left >= sr.left - 0.5 && r.right <= sr.right + 0.5);
      const center = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      const top = document.elementFromPoint(center.x, center.y);
      const clickable = !!(!hidden && top && (top === el || el.contains(top) || (top.closest && top.closest('#' + id))));
      const topId = top && (top.id || (top.closest && top.closest('[id]') && top.closest('[id]').id) || top.tagName);
      return {
        present: true,
        visible: !hidden,
        fullyVisible: !hidden && inSidebar && !overlapsX && r.width > 1 && r.height > 1,
        clickable,
        underX: overlapsX,
        text: (el.innerText || '').replace(/\s+/g, ' ').trim(),
        box: { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width) },
        xBox: xr ? { l: Math.round(xr.left), r: Math.round(xr.right), t: Math.round(xr.top), b: Math.round(xr.bottom) } : null,
        topId: topId || '',
        padRight: sidebar && document.getElementById('post-detail-header')
          ? getComputedStyle(document.getElementById('post-detail-header')).paddingRight
          : ''
      };
    };
    const media = document.getElementById('post-detail-media');
    const header = document.getElementById('post-detail-header');
    const xBtn = document.getElementById('btn-close-post-modal');
    let xOverMedia = false, xOverHeader = false;
    if (xBtn && media && header) {
      const xr = xBtn.getBoundingClientRect();
      const mr = media.getBoundingClientRect();
      const hr = header.getBoundingClientRect();
      const mid = { x: xr.left + xr.width / 2, y: xr.top + xr.height / 2 };
      xOverMedia = mid.x >= mr.left && mid.x <= mr.right && mid.y >= mr.top && mid.y <= mr.bottom;
      xOverHeader = mid.x >= hr.left && mid.x <= hr.right && mid.y >= hr.top && mid.y <= hr.bottom;
    }
    const xHit = hit('btn-close-post-modal');
    return {
      width: window.innerWidth,
      wrap: header ? getComputedStyle(header).flexWrap : '',
      xOverMedia,
      xOverHeader,
      close: xHit,
      promote: hit('btn-modal-promote-post'),
      edit: hit('btn-modal-edit-post'),
      del: hit('btn-modal-delete-post'),
      follow: hit('btn-modal-follow-toggle')
    };
  });
}

const COVERS = [
  'el:#btn-modal-promote-post',
  'el:#btn-modal-edit-post',
  'el:#btn-modal-delete-post',
  'el:#btn-close-post-modal',
  'el:#modal-delete-confirm',
  'el:#btn-cancel-delete',
  'el:#post-detail-header-actions'
];

module.exports = {
  name: 'Desktop post header actions stay clear of the close button',
  tests: [
    {
      name: 'At 1024, 1280 and 1440 an owner post with a long name shows Promote, Edit and Delete fully, not under the X, and each is clickable at its center',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        const port = Number(new URL(page.url()).port);
        try {
          for (const w of WIDTHS) {
            await page.setViewportSize({ width: w, height: 900 });
            await h.loadApp(page, { port });
            await h.loginAs(page, h.ACCOUNTS.personal);
            await h.hideToasts(page);
            await prepareOwner(page, LONG_NAME);
            await openPost(page, 3001);
            a.ok(await h.isVisible(page, '#modal-post-detail'), 'post modal opens at ' + w);
            const m = await layoutAt(page);
            for (const key of ['promote', 'edit', 'del']) {
              const b = m[key];
              a.ok(b.visible, key + ' is visible at ' + w + ': ' + JSON.stringify(b));
              a.ok(b.fullyVisible, key + ' is fully in the right panel and not under the X at ' + w + ': ' + JSON.stringify(b));
              a.ok(!b.underX, key + ' does not overlap the close button at ' + w + ': ' + JSON.stringify(b));
              a.ok(b.clickable, key + ' center is not covered by the X at ' + w + ' (hit ' + b.topId + ')');
            }
            a.equal(m.promote.text, 'Promote', 'Promote label is whole at ' + w);
            a.equal(m.edit.text, 'Edit', 'Edit label is whole at ' + w + ' (was clipped to Edi when overlapping the X)');
            a.equal(m.del.text, 'Delete', 'Delete label is whole at ' + w);
            a.ok(m.close.visible && m.close.clickable, 'close button is still clickable at ' + w);
            if (w === 1280) await shot(page, 'owner-header-1280');
            if (w === 1440) await shot(page, 'owner-header-1440');
          }
        } finally {
          await restore(page, h, port);
        }
      }
    },
    {
      name: 'At 1280, Delete opens confirm and Cancel keeps the post; Edit opens; X still closes the post',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        const port = Number(new URL(page.url()).port);
        try {
          await page.setViewportSize({ width: 1280, height: 900 });
          await h.loadApp(page, { port });
          await h.loginAs(page, h.ACCOUNTS.personal);
          await h.hideToasts(page);
          await prepareOwner(page, LONG_NAME);
          await openPost(page, 3001);

          const before = await layoutAt(page);
          a.ok(before.del.clickable, 'Delete is clickable before use');

          await page.click('#btn-modal-delete-post');
          await page.waitForTimeout(150);
          a.ok(await h.isVisible(page, '#modal-delete-confirm'), 'Delete opens the confirm dialog');
          await page.click('#btn-cancel-delete');
          await page.waitForTimeout(80);
          a.ok(await page.evaluate(() => (state.posts || []).some((p) => String(p.id) === '3001')), 'Cancel keeps the post');
          a.ok(await h.isVisible(page, '#modal-post-detail'), 'post modal stays open after cancel');

          await page.click('#btn-modal-edit-post');
          await page.waitForTimeout(150);
          a.ok(await h.isVisible(page, '#modal-edit-content'), 'Edit opens the edit modal');
          await page.evaluate(() => {
            if (typeof closeEditContentModal === 'function') { try { closeEditContentModal(); } catch (e) {} }
            const el = document.getElementById('modal-edit-content');
            if (el) { el.classList.add('hidden'); el.style.display = 'none'; }
          });
          await page.waitForTimeout(80);

          await page.click('#btn-close-post-modal');
          await page.waitForTimeout(200);
          const closed = await page.evaluate(() => {
            const m = document.getElementById('modal-post-detail');
            return !m || m.classList.contains('hidden') || m.style.display === 'none';
          });
          a.ok(closed, 'X still closes the post modal');
        } finally {
          await restore(page, h, port);
        }
      }
    },
    {
      name: 'A non-owner post at 1024-1440 hides Promote, Edit and Delete; Connect stays visible and not under the X',
      accounts: ['personal'],
      covers: ['el:#btn-modal-follow-toggle', 'el:#btn-close-post-modal'],
      async run({ page, h, a }) {
        const port = Number(new URL(page.url()).port);
        try {
          for (const w of WIDTHS) {
            await page.setViewportSize({ width: w, height: 900 });
            await h.loadApp(page, { port });
            await h.loginAs(page, h.ACCOUNTS.personal);
            await h.hideToasts(page);
            await prepareOwner(page, LONG_NAME);
            await openPost(page, 2123);
            const m = await layoutAt(page);
            a.ok(!m.promote.visible, 'Promote hidden on someone else\'s post at ' + w);
            a.ok(!m.edit.visible, 'Edit hidden on someone else\'s post at ' + w);
            a.ok(!m.del.visible, 'Delete hidden on someone else\'s post at ' + w);
            a.ok(m.follow.visible && m.follow.fullyVisible && m.follow.clickable, 'Connect is visible and clickable at ' + w + ': ' + JSON.stringify(m.follow));
            a.ok(!m.follow.underX, 'Connect is not under the X at ' + w);
            a.ok(m.close.clickable, 'X still clickable on a non-owner post at ' + w);
          }
        } finally {
          await restore(page, h, port);
        }
      }
    },
    {
      name: 'At 390px the stacked layout is unchanged: close sits over the photo, not the header; Promote, Edit and Delete stay fully visible',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, h, a }) {
        const port = Number(new URL(page.url()).port);
        try {
          await page.setViewportSize({ width: 390, height: 844 });
          await h.loadApp(page, { port });
          await h.loginAs(page, h.ACCOUNTS.personal);
          await h.hideToasts(page);
          await prepareOwner(page, LONG_NAME);
          await openPost(page, 3001);
          const m = await layoutAt(page);
          a.ok(m.xOverMedia, 'at 390 the X sits over the photo');
          a.ok(!m.xOverHeader, 'at 390 the X is not over the header row');
          a.equal(m.promote.text, 'Promote', 'Promote label at 390');
          a.equal(m.edit.text, 'Edit', 'Edit label at 390');
          a.equal(m.del.text, 'Delete', 'Delete label at 390');
          a.ok(m.promote.fullyVisible && m.promote.clickable, 'Promote fully visible and clickable at 390');
          a.ok(m.edit.fullyVisible && m.edit.clickable, 'Edit fully visible and clickable at 390');
          a.ok(m.del.fullyVisible && m.del.clickable, 'Delete fully visible and clickable at 390');
        } finally {
          await restore(page, h, port);
        }
      }
    }
  ]
};
