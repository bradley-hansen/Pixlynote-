'use strict';

/**
 * Deleting a post or note must actually remove it in the cloud (posts/{id} and
 * users/{u} notes / customPosts / tombstones). A failed cloud write must not
 * say "deleted from everywhere", and a later hydrate from a stale customPosts
 * or notes mirror must not bring the item back.
 *
 * Firestore is the in-page mock (tests/helpers/mock-firestore.js); nothing
 * reaches production.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const POST_ID = 1797000000001;
const NOTE_ID = 1797000000002;
const OTHER_POST_ID = 1797000000003;
const SEED_NOTE = { id: 1, isSeed: true, author: '', text: 'Golden hour over the skyline tonight was completely unmatched. Editing the RAW files now 🌆✨', time: '2h ago', likes: 42, isLiked: false, replies: 5 };

async function withMock(page, seed, fn) {
  await page.evaluate(installPixlyMockFirestore, seed);
  await page.evaluate(() => {
    window.__delToasts = [];
    if (!window.__delToastOrig) window.__delToastOrig = window.showToast;
    window.showToast = function (m) {
      window.__delToasts.push(String(m || ''));
      try { return window.__delToastOrig.apply(this, arguments); } catch (e) {}
    };
  });
  try {
    await fn();
  } finally {
    await page.evaluate(() => {
      if (window.__delToastOrig) window.showToast = window.__delToastOrig;
      window.__delToastOrig = null;
      window.__delToasts = [];
    }).catch(() => {});
    await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
  }
}

function setupContent(page, me) {
  return page.evaluate(({ me, png, postId, noteId, otherId, seedNote }) => {
    const post = {
      id: postId,
      author: me,
      authorName: 'Tester',
      image: png,
      caption: 'GM sun delete test',
      location: '',
      tags: [],
      likes: 0,
      comments: [],
      timestamp: 'JUST NOW'
    };
    const other = {
      id: otherId,
      author: me,
      authorName: 'Tester',
      image: png,
      caption: 'Keep this one',
      location: '',
      tags: [],
      likes: 0,
      comments: [],
      timestamp: 'JUST NOW'
    };
    const note = {
      id: noteId,
      author: me,
      authorName: 'Tester',
      text: 'Slow mornings delete test',
      time: 'Just now',
      likes: 0,
      isLiked: false,
      replies: 0
    };
    state.posts = (state.posts || []).filter((p) => Number(p.id) > 1000);
    [post, other].forEach((p) => {
      if (!state.posts.some((e) => String(e.id) === String(p.id))) state.posts.unshift(p);
    });
    state.notes = [note];
    if (!state.deletedPostIds) state.deletedPostIds = new Set();
    if (!state.deletedNoteIds) state.deletedNoteIds = new Set();
    window._tombstonesHydratedFromCloud = true;
    window.__delSeedNote = Object.assign({ author: me, authorName: 'Tester' }, seedNote);
    if (typeof persistState === 'function') persistState();
    if (typeof renderProfile === 'function') renderProfile();
    if (typeof renderNotes === 'function') renderNotes();
    return { postId, noteId, otherId };
  }, { me, png: PNG, postId: POST_ID, noteId: NOTE_ID, otherId: OTHER_POST_ID, seedNote: SEED_NOTE });
}

module.exports = {
  name: 'Deleted posts and notes stay gone',
  tests: [
    {
      name: 'Helpers: tombstones union, seed/tombstoned notes stay out of cloud writes and remote applies',
      accounts: ['personal'],
      async run({ page, a }) {
        const r = await page.evaluate(() => {
          const me = normalizeUsername(state.currentUser.username);
          const prevPosts = (state.posts || []).slice();
          const prevNotes = (state.notes || []).slice();
          const prevDelP = new Set(state.deletedPostIds || []);
          const prevDelN = new Set(state.deletedNoteIds || []);
          state.deletedPostIds = new Set(['111']);
          state.deletedNoteIds = new Set(['222']);
          const unique = uniqueTombstoneIds([222, '222', 222]);
          applyCloudTombstones({ deletedPostIds: ['111', '333'], deletedNoteIds: ['222', '444'] });
          const tombstonedPost = { id: 111, author: me, caption: 'gone', image: 'x' };
          const livePost = { id: 555, author: me, caption: 'live', image: 'x' };
          const seedNote = { id: 1, isSeed: true, author: me, text: 'seed' };
          const liveNote = { id: 777, author: me, text: 'live' };
          const tombNote = { id: 222, author: me, text: 'deleted' };
          applyNotesFromRemote([seedNote, liveNote, tombNote]);
          const writtenNotes = notesForCloudWrite([seedNote, liveNote, tombNote]);
          const writtenPosts = customPostsForCloudWrite([tombstonedPost, livePost], me);
          applyCustomPostsFromRemote([tombstonedPost, livePost]);
          const postsHaveTomb = (state.posts || []).some((p) => String(p.id) === '111');
          const out = {
            unique,
            deletedPosts: uniqueTombstoneIds(state.deletedPostIds),
            deletedNotes: uniqueTombstoneIds(state.deletedNoteIds),
            notes: (state.notes || []).map((n) => String(n.id)),
            writtenNoteIds: writtenNotes.map((n) => String(n.id)),
            writtenPostIds: writtenPosts.map((p) => String(p.id)),
            postsHaveTomb
          };
          state.posts = prevPosts;
          state.notes = prevNotes;
          state.deletedPostIds = prevDelP;
          state.deletedNoteIds = prevDelN;
          return out;
        });
        a.equal(JSON.stringify(r.unique), JSON.stringify(['222']), 'tombstone ids are unique strings: ' + JSON.stringify(r.unique));
        a.ok(r.deletedPosts.includes('111') && r.deletedPosts.includes('333'), 'post tombstones union, never shrink: ' + JSON.stringify(r.deletedPosts));
        a.ok(r.deletedNotes.includes('222') && r.deletedNotes.includes('444'), 'note tombstones union: ' + JSON.stringify(r.deletedNotes));
        a.equal(JSON.stringify(r.notes), JSON.stringify(['777']), 'remote notes drop seed and tombstoned rows: ' + JSON.stringify(r.notes));
        a.equal(JSON.stringify(r.writtenNoteIds), JSON.stringify(['777']), 'cloud notes write drops seed and tombstoned rows: ' + JSON.stringify(r.writtenNoteIds));
        a.equal(JSON.stringify(r.writtenPostIds), JSON.stringify(['555']), 'customPosts write drops tombstoned posts: ' + JSON.stringify(r.writtenPostIds));
        a.ok(!r.postsHaveTomb, 'applyCustomPostsFromRemote does not resurrect a tombstoned post');
      }
    },
    {
      name: 'Delete note (success): removes it locally and in the cloud, records the tombstone, says deleted from everywhere',
      accounts: ['personal'],
      covers: ['handler:handleDeleteNoteAction'],
      async run({ page, h, a }) {
        const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
        await withMock(page, {
          ['users/' + me]: { username: me, notes: [{ id: NOTE_ID, author: me, text: 'Slow mornings delete test' }], deletedNoteIds: [] }
        }, async () => {
          await setupContent(page, me);
          await page.evaluate((id) => handleDeleteNoteAction(id), NOTE_ID);
          await page.waitForTimeout(200);
          const r = await page.evaluate((payload) => {
            const cloud = (window.__pfs && window.__pfs.docs['users/' + payload.me]) || {};
            const content = (window.__pfs && window.__pfs.docs['users/' + payload.me + '/content/profile']) || {};
            const notes = cloud.notes || content.notes || [];
            return {
              local: (state.notes || []).some((n) => String(n.id) === String(payload.id)),
              cloudHas: notes.some((n) => String(n.id) === String(payload.id)),
              tombstones: cloud.deletedNoteIds || content.deletedNoteIds || [],
              toasts: (window.__delToasts || []).slice(),
              writes: (window.__pfs && window.__pfs.writes || []).length
            };
          }, { me, id: NOTE_ID });
          a.ok(!r.local, 'The note is gone on this device');
          a.ok(!r.cloudHas && r.writes >= 1, 'The cloud notes list no longer has it: ' + JSON.stringify(r));
          a.ok((r.tombstones || []).map(String).includes(String(NOTE_ID)), 'deletedNoteIds records the id: ' + JSON.stringify(r.tombstones));
          a.ok(r.toasts.some((t) => /note deleted from everywhere/i.test(t)), 'Says Note deleted from everywhere: ' + JSON.stringify(r.toasts));
        });
      }
    },
    {
      name: 'Delete note (failure): when the cloud write fails, the app shows an error and keeps the note',
      accounts: ['personal'],
      covers: ['handler:handleDeleteNoteAction'],
      async run({ page, h, a }) {
        const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
        await withMock(page, {
          ['users/' + me]: { username: me, notes: [{ id: NOTE_ID, author: me, text: 'Slow mornings delete test' }], deletedNoteIds: [] }
        }, async () => {
          await setupContent(page, me);
          await page.evaluate(() => { window.__pfs.failWrites = true; });
          await page.evaluate((id) => handleDeleteNoteAction(id), NOTE_ID);
          await page.waitForTimeout(200);
          const r = await page.evaluate((payload) => {
            const cloud = (window.__pfs && window.__pfs.docs['users/' + payload.me]) || {};
            const notes = cloud.notes || [];
            return {
              local: (state.notes || []).some((n) => String(n.id) === String(payload.id)),
              cloudHas: notes.some((n) => String(n.id) === String(payload.id)),
              toasts: (window.__delToasts || []).slice()
            };
          }, { me, id: NOTE_ID });
          if (!r.cloudHas) throw new Error('PRECONDITION (not the bug): the mock was told to fail writes but the cloud copy changed: ' + JSON.stringify(r));
          a.ok(!r.toasts.some((t) => /deleted from everywhere/i.test(t)), 'Must not say deleted from everywhere when the cloud still has it, got ' + JSON.stringify(r.toasts));
          a.ok(r.toasts.some((t) => /couldn.t delete the note/i.test(t)), 'Shows an error: ' + JSON.stringify(r.toasts));
          a.ok(r.local, 'The note is still on this device');
        });
      }
    },
    {
      name: 'Delete post (success): removes posts/{id}, prunes customPosts, records the tombstone',
      accounts: ['personal'],
      covers: ['handler:handleDeletePostAction'],
      async run({ page, h, a }) {
        const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
        await withMock(page, {
          ['posts/' + POST_ID]: { id: POST_ID, author: me, caption: 'GM sun delete test', image: PNG },
          ['users/' + me]: {
            username: me,
            customPosts: [
              { id: POST_ID, author: me, caption: 'GM sun delete test', image: PNG },
              { id: OTHER_POST_ID, author: me, caption: 'Keep this one', image: PNG }
            ],
            deletedPostIds: []
          }
        }, async () => {
          await setupContent(page, me);
          await page.evaluate((id) => handleDeletePostAction(id), POST_ID);
          await page.waitForTimeout(250);
          const r = await page.evaluate((payload) => {
            const docs = (window.__pfs && window.__pfs.docs) || {};
            const cloud = docs['users/' + payload.me] || {};
            const custom = cloud.customPosts || [];
            return {
              local: (state.posts || []).some((p) => String(p.id) === String(payload.id)),
              postDoc: docs['posts/' + payload.id] !== undefined,
              customHas: custom.some((p) => String(p.id) === String(payload.id)),
              customKept: custom.some((p) => String(p.id) === String(payload.otherId)),
              tombstones: cloud.deletedPostIds || [],
              toasts: (window.__delToasts || []).slice(),
              writes: ((window.__pfs && window.__pfs.writes) || []).map((w) => w.kind + ':' + w.path)
            };
          }, { me, id: POST_ID, otherId: OTHER_POST_ID });
          a.ok(!r.local, 'The post is gone on this device');
          a.ok(!r.postDoc, 'posts/{id} was deleted: ' + JSON.stringify(r.writes));
          a.ok(!r.customHas, 'customPosts no longer lists the deleted id: ' + JSON.stringify(r));
          a.ok(r.customKept, 'customPosts still has the other post');
          a.ok((r.tombstones || []).map(String).includes(String(POST_ID)), 'deletedPostIds records the id: ' + JSON.stringify(r.tombstones));
          a.ok(r.toasts.some((t) => /permanently deleted from everywhere/i.test(t)), 'Says Photo permanently deleted from everywhere: ' + JSON.stringify(r.toasts));
        });
      }
    },
    {
      name: 'Delete post (failure): when the cloud write fails, the app shows an error and keeps the post',
      accounts: ['personal'],
      covers: ['handler:handleDeletePostAction'],
      async run({ page, h, a }) {
        const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
        await withMock(page, {
          ['posts/' + POST_ID]: { id: POST_ID, author: me, caption: 'GM sun delete test', image: PNG },
          ['users/' + me]: { username: me, customPosts: [{ id: POST_ID, author: me, caption: 'GM sun delete test', image: PNG }], deletedPostIds: [] }
        }, async () => {
          await setupContent(page, me);
          await page.evaluate(() => { window.__pfs.failWrites = true; });
          await page.evaluate((id) => handleDeletePostAction(id), POST_ID);
          await page.waitForTimeout(250);
          const r = await page.evaluate((payload) => {
            const docs = (window.__pfs && window.__pfs.docs) || {};
            return {
              local: (state.posts || []).some((p) => String(p.id) === String(payload.id)),
              postDoc: docs['posts/' + payload.id] !== undefined,
              toasts: (window.__delToasts || []).slice()
            };
          }, { me, id: POST_ID });
          if (!r.postDoc) throw new Error('PRECONDITION (not the bug): the mock was told to fail writes but the post doc changed: ' + JSON.stringify(r));
          a.ok(!r.toasts.some((t) => /deleted from everywhere/i.test(t)), 'Must not say deleted from everywhere when the cloud still has it, got ' + JSON.stringify(r.toasts));
          a.ok(r.toasts.some((t) => /couldn.t delete the photo/i.test(t)), 'Shows an error: ' + JSON.stringify(r.toasts));
          a.ok(r.local, 'The post is still on this device');
        });
      }
    },
    {
      name: 'Hydrate after delete: a stale customPosts/notes mirror cannot bring tombstoned items or seed notes back',
      accounts: ['personal'],
      async run({ page, a }) {
        const r = await page.evaluate(({ postId, noteId, seedNote, png }) => {
          const me = normalizeUsername(state.currentUser.username);
          const prevPosts = (state.posts || []).slice();
          const prevNotes = (state.notes || []).slice();
          const prevDelP = new Set(state.deletedPostIds || []);
          const prevDelN = new Set(state.deletedNoteIds || []);
          state.posts = [];
          state.notes = [];
          state.deletedPostIds = new Set();
          state.deletedNoteIds = new Set();
          const stale = {
            deletedPostIds: [String(postId)],
            deletedNoteIds: [String(noteId)],
            customPosts: [
              { id: postId, author: me, caption: 'GM sun delete test', image: png },
              { id: 1797000999999, author: me, caption: 'Still mine', image: png }
            ],
            notes: [
              Object.assign({}, seedNote, { author: me }),
              { id: noteId, author: me, text: 'Slow mornings delete test' },
              { id: 1797000888888, author: me, text: 'A real note that stays' }
            ]
          };
          if (typeof applyCloudTombstones === 'function') applyCloudTombstones(stale);
          if (typeof applyCustomPostsFromRemote === 'function') applyCustomPostsFromRemote(stale.customPosts);
          if (typeof applyNotesFromRemote === 'function') applyNotesFromRemote(stale.notes);
          const out = {
            postIds: (state.posts || []).filter((p) => normalizeUsername(p.author) === me && Number(p.id) > 1000).map((p) => String(p.id)),
            noteIds: (state.notes || []).map((n) => String(n.id))
          };
          state.posts = prevPosts;
          state.notes = prevNotes;
          state.deletedPostIds = prevDelP;
          state.deletedNoteIds = prevDelN;
          return out;
        }, { postId: POST_ID, noteId: NOTE_ID, seedNote: SEED_NOTE, png: PNG });
        a.ok(!r.postIds.includes(String(POST_ID)), 'tombstoned customPosts do not return: ' + JSON.stringify(r.postIds));
        a.ok(r.postIds.includes('1797000999999'), 'a live custom post still hydrates: ' + JSON.stringify(r.postIds));
        a.ok(!r.noteIds.includes(String(NOTE_ID)), 'tombstoned notes do not return: ' + JSON.stringify(r.noteIds));
        a.ok(!r.noteIds.includes('1'), 'seed notes authored as the real account stay hidden: ' + JSON.stringify(r.noteIds));
        a.ok(r.noteIds.includes('1797000888888'), 'a live note still hydrates: ' + JSON.stringify(r.noteIds));
      }
    }
  ]
};
