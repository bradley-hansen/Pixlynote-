'use strict';

/**
 * Profile Notes trash can: confirm before deleting.
 * Cancel, Escape and backdrop keep the note; Confirm runs the existing delete;
 * a failed cloud write shows an error and keeps the note.
 * Firestore is the in-page mock (tests/helpers/mock-firestore.js); nothing reaches production.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

async function openNotesTab(page, h) {
  // Full-suite pages are reused across tests. A leftover modal can hide the
  // tab bar, and a leftover layout can leave #tab-profile or the notes list
  // in the DOM but not on screen (Playwright then times out clicking trash).
  // Close dialogs and switch tabs in-page; do not require those controls to
  // be "visible" to Playwright.
  await page.evaluate(() => {
    document.querySelectorAll('[role="dialog"]').forEach((el) => {
      el.classList.add('hidden');
      if (el.style) el.style.display = 'none';
    });
    if (typeof switchMainTab === 'function') switchMainTab('profile');
    const profile = document.getElementById('tab-profile');
    if (profile) {
      profile.classList.remove('hidden');
      if (profile.style) profile.style.display = '';
    }
    const notes = document.getElementById('profile-notes-container');
    const btn = document.getElementById('tab-btn-notes');
    if (typeof window.activateOwnerProfileSubTab === 'function') {
      window.activateOwnerProfileSubTab(btn, notes);
    } else if (btn) {
      btn.click();
    }
    if (notes) {
      notes.classList.remove('hidden');
      if (notes.style) notes.style.display = '';
    }
  });
  await page.waitForTimeout(150);
  const opened = await page.evaluate(() => {
    const profile = document.getElementById('tab-profile');
    const tab = document.getElementById('profile-notes-container');
    const list = document.getElementById('notes-list');
    const profileOk = !!(profile && !profile.classList.contains('hidden') && (profile.style.display || '') !== 'none');
    const tabOk = !!(tab && !tab.classList.contains('hidden') && (tab.style.display || '') !== 'none');
    const cs = tab ? getComputedStyle(tab) : null;
    const shown = !!(cs && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0');
    return !!(list && profileOk && tabOk && shown);
  });
  if (!opened) throw new Error('Profile Notes tab did not open');
}

async function seedNote(page, text) {
  return page.evaluate((t) => {
    window.__dnSnap = {
      notes: (state.notes || []).slice(),
      exploreNotes: (state.exploreNotes || []).slice(),
      replies: (state.replies || []).slice(),
      posts: (state.posts || []).slice(),
      savedNoteIds: state.savedNoteIds ? new Set(Array.from(state.savedNoteIds)) : null,
      likedNoteIds: state.likedNoteIds ? new Set(Array.from(state.likedNoteIds)) : null,
      deletedNoteIds: state.deletedNoteIds ? new Set(Array.from(state.deletedNoteIds)) : new Set(),
      toast: window.showToast
    };
    window.__dnToasts = [];
    const orig = window.showToast;
    window.showToast = function (m) { window.__dnToasts.push(String(m || '')); try { return orig.apply(this, arguments); } catch (e) {} };
    const me = (typeof normalizeUsername === 'function')
      ? normalizeUsername(state.currentUser.username)
      : String((state.currentUser && state.currentUser.username) || '').toLowerCase().replace(/^@/, '');
    const note = {
      id: 'dn_' + Date.now(),
      author: me,
      authorName: (state.currentUser && state.currentUser.fullName) || me,
      text: t,
      time: 'Just now',
      timestamp: Date.now() + 86400000,
      replies: 0,
      comments: []
    };
    state.notes = (state.notes || []).concat([note]);
    if (typeof renderNotes === 'function') renderNotes();
    return { me, id: String(note.id), text: t };
  }, text);
}

async function restoreNote(page) {
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
  await page.evaluate(() => {
    try { if (typeof cancelDeleteNoteConfirm === 'function') cancelDeleteNoteConfirm(); } catch (e) {}
    const s = window.__dnSnap;
    if (!s) return;
    state.notes = s.notes;
    state.exploreNotes = s.exploreNotes;
    state.replies = s.replies;
    state.posts = s.posts;
    if (s.savedNoteIds) state.savedNoteIds = new Set(s.savedNoteIds);
    if (s.likedNoteIds) state.likedNoteIds = new Set(s.likedNoteIds);
    state.deletedNoteIds = new Set(s.deletedNoteIds);
    window.showToast = s.toast;
    try { if (typeof persistState === 'function') persistState(); } catch (e) {}
    try { if (typeof renderNotes === 'function') renderNotes(); } catch (e) {}
  }).catch(() => {});
}

async function clickTrash(page, id) {
  const sel = '#notes-list [data-note-id="' + id + '"] button[title="Delete note"]';
  await page.waitForSelector(sel, { timeout: 5000, state: 'attached' });
  const clicked = await page.evaluate((nid) => {
    const card = document.querySelector('#notes-list [data-note-id="' + nid + '"]');
    const btn = card && card.querySelector('button[title="Delete note"]');
    if (!btn) return false;
    try { card.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) {}
    btn.click();
    return true;
  }, String(id));
  if (!clicked) throw new Error('Delete note button for ' + id + ' was not in the notes list');
  await page.waitForTimeout(120);
}

async function modalCopy(page) {
  return page.evaluate(() => {
    const m = document.getElementById('modal-delete-note-confirm');
    const open = !!(m && !m.classList.contains('hidden') && getComputedStyle(m).display !== 'none');
    return {
      open,
      title: ((document.getElementById('delete-note-confirm-title') || {}).textContent || '').trim(),
      body: ((document.getElementById('delete-note-confirm-body') || {}).textContent || '').trim(),
      cancel: !!(document.getElementById('btn-cancel-delete-note')),
      del: !!(document.getElementById('btn-confirm-delete-note')),
      pending: window._pendingDeleteNoteId || null
    };
  });
}

const hasNote = (page, id) => page.evaluate((id) => (state.notes || []).some((n) => String(n.id) === String(id)), id);

const readCloud = (page, me, id) => page.evaluate(({ me, id }) => {
  const cloud = (window.__pfs && window.__pfs.docs['users/' + me]) || {};
  const notes = cloud.notes || [];
  return {
    local: (state.notes || []).some((n) => String(n.id) === String(id)),
    cloud: notes.some((n) => String(n.id) === String(id)),
    writes: (window.__pfs && window.__pfs.writes || []).length,
    toasts: (window.__dnToasts || []).slice()
  };
}, { me, id: String(id) });

module.exports = {
  name: 'Confirm before deleting a note',
  tests: [
    {
      name: 'Delete note: Cancel keeps the note',
      accounts: ['personal'],
      covers: [
        'el:#modal-delete-note-confirm',
        'el:#btn-cancel-delete-note',
        'el:#btn-confirm-delete-note',
        'el:#delete-note-confirm-title',
        'handler:requestDeleteNoteConfirm',
        'handler:cancelDeleteNoteConfirm',
        'listener:#btn-cancel-delete-note:click'
      ],
      async run({ page, h, a }) {
        await openNotesTab(page, h);
        const seeded = await seedNote(page, 'Confirm-delete-note cancel ' + Date.now());
        try {
          await clickTrash(page, seeded.id);
          const copy = await modalCopy(page);
          a.ok(copy.open, 'Confirm modal opens');
          a.equal(copy.title, 'Delete this note?', 'Title is Delete this note?');
          a.equal(copy.body, "This can't be undone.", 'Body is This can\'t be undone.');
          a.ok(copy.cancel && copy.del, 'Cancel and Delete buttons are present');
          a.ok(await hasNote(page, seeded.id), 'Note is not deleted before confirming');
          await page.click('#btn-cancel-delete-note');
          await page.waitForTimeout(80);
          a.ok(!(await h.isVisible(page, '#modal-delete-note-confirm')), 'Cancel closes the modal');
          a.ok(await hasNote(page, seeded.id), 'Cancel keeps the note');
        } finally {
          await restoreNote(page);
        }
      }
    },
    {
      name: 'Delete note: Confirm deletes it',
      accounts: ['personal'],
      covers: [
        'handler:confirmDeleteNoteConfirm',
        'handler:handleDeleteNoteAction',
        'listener:#btn-confirm-delete-note:click'
      ],
      async run({ page, h, a }) {
        await openNotesTab(page, h);
        const seeded = await seedNote(page, 'Confirm-delete-note confirm ' + Date.now());
        try {
          await page.evaluate(installPixlyMockFirestore, {
            ['users/' + seeded.me]: { username: seeded.me, notes: [{ id: seeded.id, author: seeded.me, text: seeded.text }], likedNoteIds: [], deletedNoteIds: [] }
          });
          await clickTrash(page, seeded.id);
          a.ok(await h.isVisible(page, '#modal-delete-note-confirm'), 'Confirm modal opens');
          await page.click('#btn-confirm-delete-note');
          await page.waitForTimeout(400);
          const r = await readCloud(page, seeded.me, seeded.id);
          a.ok(!r.local, 'Confirming delete removes the note locally');
          a.ok(!r.cloud && r.writes >= 1, 'The cloud copy no longer has the note: ' + JSON.stringify(r));
          a.ok(!(await h.isVisible(page, '#modal-delete-note-confirm')), 'Modal closes after Delete');
          a.ok(r.toasts.some((t) => /note deleted from everywhere/i.test(t)), 'Says Note deleted from everywhere: ' + JSON.stringify(r.toasts));
          // A second Delete tap after the first cannot run again (pending id already cleared).
          const second = await page.evaluate(() => {
            const before = (window.__dnToasts || []).length;
            if (typeof confirmDeleteNoteConfirm === 'function') confirmDeleteNoteConfirm();
            return { pending: window._pendingDeleteNoteId || null, toastsAfter: (window.__dnToasts || []).length, before };
          });
          a.ok(!second.pending && second.toastsAfter === second.before, 'A second Delete tap does nothing');
        } finally {
          await restoreNote(page);
        }
      }
    },
    {
      name: 'Delete note: Escape and backdrop cancel without deleting',
      accounts: ['personal'],
      covers: ['listener:#modal-delete-note-confirm:click'],
      async run({ page, h, a }) {
        await openNotesTab(page, h);
        const seeded = await seedNote(page, 'Confirm-delete-note escape ' + Date.now());
        try {
          await clickTrash(page, seeded.id);
          a.ok(await h.isVisible(page, '#modal-delete-note-confirm'), 'Confirm modal opens');
          await page.keyboard.press('Escape');
          await page.waitForTimeout(80);
          a.ok(!(await h.isVisible(page, '#modal-delete-note-confirm')) && await hasNote(page, seeded.id), 'Escape closes and keeps the note');

          await clickTrash(page, seeded.id);
          a.ok(await h.isVisible(page, '#modal-delete-note-confirm'), 'Confirm modal reopens');
          await page.mouse.click(5, 5);
          await page.waitForTimeout(80);
          a.ok(!(await h.isVisible(page, '#modal-delete-note-confirm')) && await hasNote(page, seeded.id), 'Backdrop click closes and keeps the note');
        } finally {
          await restoreNote(page);
        }
      }
    },
    {
      name: 'Delete note: when the delete fails, the app shows an error and keeps the note',
      accounts: ['personal'],
      covers: ['handler:handleDeleteNoteAction'],
      async run({ page, h, a }) {
        await openNotesTab(page, h);
        const seeded = await seedNote(page, 'Confirm-delete-note fail ' + Date.now());
        try {
          await page.evaluate(installPixlyMockFirestore, {
            ['users/' + seeded.me]: { username: seeded.me, notes: [{ id: seeded.id, author: seeded.me, text: seeded.text }], likedNoteIds: [], deletedNoteIds: [] }
          });
          await page.evaluate(() => { window.__pfs.failWrites = true; });
          await clickTrash(page, seeded.id);
          await page.click('#btn-confirm-delete-note');
          await page.waitForTimeout(400);
          const r = await readCloud(page, seeded.me, seeded.id);
          if (!r.cloud) throw new Error('PRECONDITION (not the bug): the mock was told to fail writes but the cloud copy changed: ' + JSON.stringify(r));
          a.ok(!r.toasts.some((t) => /note deleted from everywhere/i.test(t)), 'Must not say Note deleted when the cloud still has it, got ' + JSON.stringify(r.toasts));
          a.ok(r.toasts.some((t) => /couldn.t delete the note/i.test(t)), 'Shows an error: ' + JSON.stringify(r.toasts));
          a.ok(r.local, 'The note is still on this device');
          a.ok(await h.isVisible(page, '#notes-list [data-note-id="' + seeded.id + '"]') || await hasNote(page, seeded.id), 'The note is still visible after a failed delete');
        } finally {
          await restoreNote(page);
        }
      }
    }
  ]
};
