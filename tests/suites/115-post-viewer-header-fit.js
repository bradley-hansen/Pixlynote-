'use strict';

/**
 * Post viewer header on narrow phones: Promote, Edit and Delete stay fully
 * visible (the actions wrap onto a second line at full size when they cannot
 * share a row with a long username and badges). At desktop widths the right
 * panel also wraps or pads so Promote/Edit/Delete stay clear of the close button.
 */

const WIDTHS = [360, 375, 390, 412];

async function prepareCrowdedOwner(page) {
  await page.evaluate(() => {
    const u = 'bradley_hansen';
    state.currentUser.username = u;
    state.currentUser.isPlus = true;
    state.currentUser.isVerified = true;
    state.currentUser.subscriptionStatus = 'active';
    state.currentUser.profileLabel = 'fan';
    const mine = (state.posts || []).find((p) => String(p.id) === '3001')
      || (state.posts || []).find((p) => p.author === 'reg_personal');
    if (mine) { mine.author = u; mine.authorName = 'Bradley Hansen'; }
  });
}


async function restorePersonal(page, h, port) {
  try { await page.setViewportSize({ width: 390, height: 844 }); } catch (e) {}
  // The runner shares one page across suites. Put the seeded personal account
  // back so later tests still see @reg_personal, not the crowded-header name.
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
  await page.waitForTimeout(150);
}

async function headerMeasures(page) {
  return page.evaluate(() => {
    const row = document.getElementById('post-detail-header');
    const card = document.querySelector('#modal-post-detail > div');
    const name = document.getElementById('modal-post-author');
    const clipRight = Math.min(
      row ? row.getBoundingClientRect().right : Infinity,
      card ? card.getBoundingClientRect().right : Infinity,
      window.innerWidth
    );
    const vis = (id) => {
      const el = document.getElementById(id);
      if (!el) return { present: false, visible: false, fullyVisible: false };
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const hidden = el.classList.contains('hidden') || cs.display === 'none' || r.width < 1;
      return {
        present: true,
        visible: !hidden && cs.visibility !== 'hidden',
        fullyVisible: !hidden && r.right <= clipRight + 0.5 && r.left >= -0.5 && r.width > 1,
        text: (el.innerText || '').replace(/\s+/g, ' ').trim()
      };
    };
    const nameCs = name && getComputedStyle(name);
    return {
      width: window.innerWidth,
      wrap: row ? getComputedStyle(row).flexWrap : '',
      name: name ? name.textContent : '',
      nameTruncated: !!(nameCs && nameCs.textOverflow === 'ellipsis' && name && name.scrollWidth > name.clientWidth + 1),
      promote: vis('btn-modal-promote-post'),
      edit: vis('btn-modal-edit-post'),
      del: vis('btn-modal-delete-post'),
      follow: vis('btn-modal-follow-toggle')
    };
  });
}

module.exports = {
  name: 'Post viewer header fit',
  tests: [
    {
      name: 'Post viewer header: Promote, Edit and Delete are fully visible at 360, 375, 390 and 412px with a long name and badges; labels stay full size',
      accounts: ['personal'],
      covers: [
        'el:#btn-modal-promote-post',
        'el:#btn-modal-edit-post',
        'el:#btn-modal-delete-post'
      ],
      async run(ctx) {
        const { page, h, a } = ctx;
        const port = Number(new URL(page.url()).port);
        const session = { port };
        const results = [];
        try {
          for (const w of WIDTHS) {
            await page.setViewportSize({ width: w, height: 844 });
            await h.loadApp(page, session);
            await h.loginAs(page, h.ACCOUNTS.personal);
            await h.hideToasts(page);
            await prepareCrowdedOwner(page);
            await openPost(page, 3001);
            a.ok(await h.isVisible(page, '#modal-post-detail'), 'post modal opens at ' + w);
            const m = await headerMeasures(page);
            results.push(m);
            a.equal(m.name, 'bradley_hansen', 'username kept at ' + w);
            a.ok(!m.nameTruncated, 'username is not truncated at ' + w);
            a.ok(m.promote.visible && m.promote.fullyVisible, 'Promote fully visible at ' + w + ': ' + JSON.stringify(m.promote));
            a.equal(m.promote.text, 'Promote', 'Promote label kept at ' + w);
            a.ok(m.edit.visible && m.edit.fullyVisible, 'Edit fully visible at ' + w + ': ' + JSON.stringify(m.edit));
            a.equal(m.edit.text, 'Edit', 'Edit label kept at ' + w);
            a.ok(m.del.visible && m.del.fullyVisible, 'Delete fully visible at ' + w + ': ' + JSON.stringify(m.del));
            a.equal(m.del.text, 'Delete', 'Delete label kept at ' + w);
            a.ok(m.wrap === 'wrap', 'header wraps on a phone viewport at ' + w);
          }
        } finally {
          await restorePersonal(page, h, port);
        }
      }
    },
    {
      name: 'Post viewer header: Promote opens, Edit opens, Delete asks to confirm at 390px',
      accounts: ['personal'],
      covers: [
        'el:#btn-modal-promote-post',
        'el:#btn-modal-edit-post',
        'el:#btn-modal-delete-post',
        'el:#modal-delete-confirm',
        'el:#btn-cancel-delete'
      ],
      async run(ctx) {
        const { page, h, a } = ctx;
        const port = Number(new URL(page.url()).port);
        try {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.loadApp(page, { port });
        await h.loginAs(page, h.ACCOUNTS.personal);
        await h.hideToasts(page);
        await prepareCrowdedOwner(page);
        await openPost(page, 3001);
        a.ok(await h.isVisible(page, '#modal-post-detail'), 'post modal opens');
        a.ok(await h.isVisible(page, '#btn-modal-promote-post'), 'Promote is visible');

        await page.click('#btn-modal-promote-post');
        await page.waitForTimeout(150);
        a.ok(await h.isVisible(page, '#modal-promote'), 'Promote opens the promote modal');
        await page.evaluate(() => {
          if (typeof closePromoteModal === 'function') { try { closePromoteModal(); } catch (e) {} }
          const el = document.getElementById('modal-promote');
          if (el) { el.classList.add('hidden'); el.style.display = 'none'; }
        });
        await page.waitForTimeout(80);

        await page.click('#btn-modal-edit-post');
        await page.waitForTimeout(150);
        a.ok(await h.isVisible(page, '#modal-edit-content'), 'Edit opens the edit modal for a Plus owner');
        await page.evaluate(() => {
          if (typeof closeEditContentModal === 'function') { try { closeEditContentModal(); } catch (e) {} }
          const el = document.getElementById('modal-edit-content');
          if (el) { el.classList.add('hidden'); el.style.display = 'none'; }
        });
        await page.waitForTimeout(80);

        await page.click('#btn-modal-delete-post');
        await page.waitForTimeout(150);
        a.ok(await h.isVisible(page, '#modal-delete-confirm'), 'Delete shows the confirm dialog');
        await page.click('#btn-cancel-delete');
        await page.waitForTimeout(80);
        a.ok(await page.evaluate(() => (state.posts || []).some((p) => String(p.id) === '3001')), 'Cancel keeps the post');
        } finally {
          await restorePersonal(page, h, port);
        }
      }
    },
    {
      name: 'Post viewer header: another person\'s post shows Connect and hides Promote, Edit and Delete at 360-412px',
      accounts: ['personal'],
      covers: ['el:#btn-modal-follow-toggle'],
      async run(ctx) {
        const { page, h, a } = ctx;
        const port = Number(new URL(page.url()).port);
        try {
          for (const w of WIDTHS) {
            await page.setViewportSize({ width: w, height: 844 });
            await h.loadApp(page, { port });
            await h.loginAs(page, h.ACCOUNTS.personal);
            await h.hideToasts(page);
            await prepareCrowdedOwner(page);
            await openPost(page, 2123);
            const m = await headerMeasures(page);
            a.ok(m.follow.visible && m.follow.fullyVisible, 'Connect fully visible at ' + w);
            a.ok(!m.promote.visible, 'Promote hidden on someone else\'s post at ' + w);
            a.ok(!m.edit.visible, 'Edit hidden on someone else\'s post at ' + w);
            a.ok(!m.del.visible, 'Delete hidden on someone else\'s post at ' + w);
          }
        } finally {
          await restorePersonal(page, h, port);
        }
      }
    },
    {
      name: 'Post viewer header: desktop 1280px keeps the full username and shows Promote, Edit and Delete',
      accounts: ['personal'],
      covers: [],
      async run(ctx) {
        const { page, h, a } = ctx;
        const port = Number(new URL(page.url()).port);
        try {
          await page.setViewportSize({ width: 1280, height: 800 });
          await h.loadApp(page, { port });
          await h.loginAs(page, h.ACCOUNTS.personal);
          await h.hideToasts(page);
          await prepareCrowdedOwner(page);
          await openPost(page, 3001);
          const m = await headerMeasures(page);
          a.equal(m.name, 'bradley_hansen', 'desktop username is kept in full');
          a.ok(!m.nameTruncated, 'desktop username is not truncated');
          a.ok(m.promote.visible && m.promote.fullyVisible, 'desktop Promote is fully visible');
          a.ok(m.edit.visible && m.edit.fullyVisible, 'desktop Edit is fully visible');
          a.ok(m.del.visible && m.del.fullyVisible, 'desktop Delete is fully visible');
          a.equal(m.edit.text, 'Edit', 'desktop Edit label is not clipped');
          a.equal(m.del.text, 'Delete', 'desktop Delete label is not clipped');
        } finally {
          await restorePersonal(page, h, port);
        }
      }
    }
  ]
};
