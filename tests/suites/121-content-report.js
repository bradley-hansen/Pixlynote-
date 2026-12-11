'use strict';

/**
 * Report on content (Play review follow-up, Bradley 2026-12-10): a clear Report option on posts, notes, comments,
 * replies and stories. It reuses the Report account form and the existing Worker /support/feedback path
 * (category "safety", to support@pixlynote.com) and names the content type and id in the message.
 * All sends are mocked with page.route; no real email is sent.
 */

const SUPPORT = 'support@pixlynote.com';
const AUTHOR = 'rpt_ria';       // another user: the content below belongs to them
const COMMENTER = 'rpt_zed';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const COVERS = [
  'el:#btn-post-menu-report',
  'handler:handlePostMenuReport',
  'el:#btn-modal-report-post',
  'el:#btn-note-modal-report',
  'el:#story-more-menu',
  'el:#btn-story-report',
  'el:#btn-close-story-more-menu',
  'el:#report-profile-footer',
  'handler:openReportContentFromEl',
  'handler:submitContentReport',
  'listener:#btn-story-report:click',
  'listener:#btn-close-story-more-menu:click'
];

const vis = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return false;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
}, sel);
const txt = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
}, sel);

async function seed(page) {
  await page.evaluate(({ A, C, png }) => {
    window.__rptSeed = {
      posts: state.posts, explorePosts: state.explorePosts, exploreNotes: state.exploreNotes, toast: window.showToast
    };
    const now = Date.now();
    const post = {
      id: 880001, author: A, authorName: 'Ria', authorAvatar: png, image: png, caption: 'A post to report',
      location: '', likes: 0, likedBy: [], timestamp: now, time: 'now',
      comments: [{
        id: 880101, user: C, userAvatar: png, text: 'rude comment on a post', timestamp: now, likedBy: [],
        replies: [{ id: 880201, user: C, userAvatar: png, text: 'rude reply on a post', timestamp: now, likedBy: [] }]
      }]
    };
    const note = {
      id: 880002, author: A, authorName: 'Ria', text: 'A note to report', timestamp: now, time: 'now', likedBy: [], views: 0,
      comments: [{
        id: 880102, user: C, userAvatar: png, text: 'rude comment on a note', timestamp: now, likedBy: [],
        replies: [{ id: 880202, user: C, userAvatar: png, text: 'rude reply on a note', timestamp: now, likedBy: [] }]
      }]
    };
    state.explorePosts = [post].concat(state.explorePosts || []);
    state.exploreNotes = [note].concat(state.exploreNotes || []);
    window.__rptToasts = [];
    const orig = window.showToast;
    window.showToast = function (m) { window.__rptToasts.push(String(m || '')); try { return orig && orig.apply(this, arguments); } catch (e) {} };
    try { showToast = window.showToast; } catch (e) {}
  }, { A: AUTHOR, C: COMMENTER, png: PNG });
}

async function unseed(page) {
  await page.evaluate(() => {
    const s = window.__rptSeed;
    if (!s) return;
    state.posts = s.posts; state.explorePosts = s.explorePosts; state.exploreNotes = s.exploreNotes;
    window.showToast = s.toast; try { showToast = s.toast; } catch (e) {}
    try { closeReportProfileModal(); } catch (e) {}
    try { closePostDetailModal(); } catch (e) {}
    try { closeNoteDetailModal(); } catch (e) {}
    try { closeStoryViewer(); } catch (e) {}
    try { closePostOptionsMenu(); } catch (e) {}
    window._reportContentSpec = null;
    window.__rptSeed = null;
  }).catch(() => {});
  await page.unroute('**/support/feedback').catch(() => {});
}

async function dismiss(page) {
  await page.evaluate(() => { try { closeReportProfileModal(); } catch (e) {} });
  await page.waitForTimeout(60);
}

// Each case: how to open the screen, which Report control to click, and what the report must identify.
const CASES = [
  {
    label: 'post (feed ... menu)',
    open: async (page) => {
      await page.evaluate(() => { openPostOptionsMenu(document.body, 880001); });
      await page.waitForTimeout(80);
    },
    click: '#btn-post-menu-report',
    title: 'Report post', type: 'post', id: '880001', author: AUTHOR, excerpt: 'A post to report', body: 'Post 880001', postId: '880001'
  },
  {
    label: 'post (post detail screen)',
    open: async (page) => { await page.evaluate(() => openPostDetailModal(880001)); await page.waitForTimeout(150); },
    click: '#btn-modal-report-post',
    title: 'Report post', type: 'post', id: '880001', author: AUTHOR, excerpt: 'A post to report', body: 'Post 880001', postId: '880001'
  },
  {
    label: 'comment on a post',
    open: async (page) => { await page.evaluate(() => openPostDetailModal(880001)); await page.waitForTimeout(150); },
    click: '#modal-comments-list .btn-report-content[data-kind="comment"], #modal-post-detail .btn-report-content[data-kind="comment"]',
    title: 'Report comment', type: 'comment', id: '880101', author: COMMENTER, excerpt: 'rude comment on a post', body: 'Comment 880101', postId: '880001', parent: 'On post: 880001'
  },
  {
    label: 'reply on a post',
    open: async (page) => { await page.evaluate(() => openPostDetailModal(880001)); await page.waitForTimeout(150); },
    click: '#modal-post-detail .btn-report-content[data-kind="reply"]',
    title: 'Report reply', type: 'reply', id: '880201', author: COMMENTER, excerpt: 'rude reply on a post', body: 'Reply 880201', postId: '880001', parent: 'In comment: 880101'
  },
  {
    label: 'note (note detail screen)',
    open: async (page) => { await page.evaluate(() => openNoteDetailModal(880002)); await page.waitForTimeout(150); },
    click: '#btn-note-modal-report',
    title: 'Report note', type: 'note', id: '880002', author: AUTHOR, excerpt: 'A note to report', body: 'Note 880002', postId: '880002'
  },
  {
    label: 'comment on a note',
    open: async (page) => { await page.evaluate(() => openNoteDetailModal(880002)); await page.waitForTimeout(150); },
    click: '#note-modal-comments-list .btn-report-content[data-kind="comment"]',
    title: 'Report comment', type: 'comment', id: '880102', author: COMMENTER, excerpt: 'rude comment on a note', body: 'Comment 880102', postId: '880002', parent: 'On note: 880002'
  },
  {
    label: 'reply on a note',
    open: async (page) => { await page.evaluate(() => openNoteDetailModal(880002)); await page.waitForTimeout(150); },
    click: '#note-modal-comments-list .btn-report-content[data-kind="reply"]',
    title: 'Report reply', type: 'reply', id: '880202', author: COMMENTER, excerpt: 'rude reply on a note', body: 'Reply 880202', postId: '880002', parent: 'In comment: 880102'
  },
  {
    label: 'story (viewer ... sheet)',
    open: async (page) => {
      await page.evaluate(({ A, C, png }) => {
        openStoryViewer({ id: 'st_rpt_1', username: A, author: A, avatar: png, image: png, timestamp: Date.now(), comments: [{ id: 'sc_rpt_1', user: C, userAvatar: png, text: 'rude story comment', timestamp: Date.now() }] });
      }, { A: AUTHOR, C: COMMENTER, png: PNG });
      await page.waitForTimeout(250);
      await page.evaluate(() => document.getElementById('btn-story-viewer-more').click());
      await page.waitForTimeout(80);
    },
    click: '#btn-story-report',
    title: 'Report story', type: 'story', id: 'st_rpt_1', author: AUTHOR, body: 'Story st_rpt_1', postId: 'st_rpt_1'
  },
  {
    label: 'comment on a story',
    open: async (page) => {
      await page.evaluate(({ A, C, png }) => {
        openStoryViewer({ id: 'st_rpt_1', username: A, author: A, avatar: png, image: png, timestamp: Date.now(), comments: [{ id: 'sc_rpt_1', user: C, userAvatar: png, text: 'rude story comment', timestamp: Date.now() }] });
      }, { A: AUTHOR, C: COMMENTER, png: PNG });
      await page.waitForTimeout(250);
      await page.evaluate(() => { state.storyPaused = true; document.getElementById('story-comments-sheet').classList.remove('hidden'); updateStoryCommentsUI(state.activeStory); });
      await page.waitForTimeout(80);
    },
    click: '#story-comments-list .btn-report-content[data-kind="story-comment"]',
    title: 'Report story comment', type: 'story-comment', id: 'sc_rpt_1', author: COMMENTER, excerpt: 'rude story comment', body: 'Story comment sc_rpt_1', postId: 'st_rpt_1', parent: 'On story: st_rpt_1'
  }
];

async function openCase(page, c) {
  await c.open(page);
  const sel = c.click;
  // Click through the real control; fall back to the first matching element for multi-selector lists.
  await page.waitForSelector(sel.split(',')[0].trim() + ', ' + sel, { state: 'attached', timeout: 5000 }).catch(() => {});
  await page.evaluate((s) => {
    const el = Array.from(document.querySelectorAll(s)).find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }) || document.querySelector(s);
    if (!el) throw new Error('Report control not found: ' + s);
    el.click();
  }, sel);
  await page.waitForTimeout(100);
}

module.exports = {
  name: 'Content report',
  tests: [
    {
      name: 'Content report: Report appears on posts, notes, comments, replies and stories, and opens the report form for each',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await seed(page);
        try {
          for (const c of CASES) {
            await openCase(page, c);
            a.ok(await vis(page, '#modal-report-profile'), c.label + ': report form opens');
            a.equal(await txt(page, '#report-profile-title'), c.title, c.label + ': form is titled for the content');
            a.ok((await txt(page, '#report-profile-footer')).includes('does not delete'), c.label + ': footer says reporting does not delete it');
            const spec = await page.evaluate(() => JSON.parse(JSON.stringify(window._reportContentSpec || null)));
            a.ok(spec && spec.kind === c.type && String(spec.id) === c.id, c.label + ': report targets ' + c.type + ' ' + c.id + ': ' + JSON.stringify(spec));
            a.equal(spec.author, c.author, c.label + ': author resolved');
            await dismiss(page);
            a.ok(!(await vis(page, '#modal-report-profile')), c.label + ': cancel closes the form');
            await page.evaluate(() => {
              try { closePostDetailModal(); } catch (e) {}
              try { closeNoteDetailModal(); } catch (e) {}
              try { closeStoryViewer(); } catch (e) {}
              try { closePostOptionsMenu(); } catch (e) {}
            });
          }
          a.equal(await page.evaluate(() => window._reportContentSpec), null, 'closing the form clears the content target');
          // The account report keeps working and is titled "Report account" again after a content report.
          await page.evaluate((u) => openReportProfileModal(u), AUTHOR);
          a.equal(await txt(page, '#report-profile-title'), 'Report account', 'account report is still "Report account"');
          a.ok((await txt(page, '#report-profile-footer')).includes('does not block the account'), 'account report footer unchanged');
          await dismiss(page);
        } finally { await unseed(page); }
      }
    },
    {
      name: 'Content report: SUCCESS a mocked send names the content type and id, and shows a thank-you',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a, account }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await seed(page);
        try {
          for (const c of CASES) {
            let captured = null;
            await page.unroute('**/support/feedback').catch(() => {});
            await page.route('**/support/feedback', async (route) => {
              captured = JSON.parse(route.request().postData() || '{}');
              await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
            });
            await page.evaluate(() => { window.__rptToasts = []; });
            await openCase(page, c);
            const none = await page.evaluate(() => submitProfileReport());
            a.ok(none && none.ok === false && none.reason === 'no_reason', c.label + ': sending without a reason is rejected');
            a.equal(captured, null, c.label + ': nothing is sent without a reason');
            await page.selectOption('#report-profile-reason', 'harassment');
            await page.fill('#report-profile-details', 'Please look at this ' + c.type);
            await page.click('#btn-report-send');
            await page.waitForTimeout(400);
            a.ok(captured, c.label + ': a request was sent');
            a.equal(captured.to, SUPPORT, c.label + ': goes to support@');
            a.equal(captured.category, 'safety', c.label + ': safety category');
            a.equal(captured.username, account.username.toLowerCase(), c.label + ': reporter is the signed-in user');
            a.equal(captured.contentType, c.type, c.label + ': contentType');
            a.equal(captured.contentId, c.id, c.label + ': contentId');
            a.equal(captured.postId, c.postId, c.label + ': postId field carries the post/note/story id');
            a.equal(captured.postAuthor, c.author, c.label + ': postAuthor is the content author');
            const m = String(captured.message);
            a.ok(m.startsWith('Content report: ' + c.body.split(' ')[0]), c.label + ': message starts with a content report line: ' + m.split('\n')[0]);
            a.ok(m.includes(c.body), c.label + ': message names the type and id (' + c.body + '): ' + m);
            a.ok(m.includes('Content type: ' + c.type) && m.includes('Content ID: ' + c.id), c.label + ': message has type and id lines');
            a.ok(m.includes('Reason: Harassment or hate') && m.includes('Please look at this ' + c.type), c.label + ': message has reason and details');
            if (c.parent) a.ok(m.includes(c.parent), c.label + ': message names the parent (' + c.parent + ')');
            if (c.excerpt) a.ok(m.includes('Excerpt: "' + c.excerpt + '"'), c.label + ': message has an excerpt');
            a.ok(/^https:\/\/pixlynote\.com\//.test(captured.url || ''), c.label + ': link is on pixlynote.com: ' + captured.url);
            a.ok(!captured.askGrokbot, c.label + ': does not ask Grokbot');
            a.ok(!(await vis(page, '#modal-report-profile')), c.label + ': form closes after a successful send');
            const toasts = await page.evaluate(() => window.__rptToasts.slice());
            a.ok(toasts.some((t) => /We received your report of this /.test(t)), c.label + ': thank-you toast: ' + JSON.stringify(toasts));
            await page.evaluate(() => {
              try { closePostDetailModal(); } catch (e) {}
              try { closeNoteDetailModal(); } catch (e) {}
              try { closeStoryViewer(); } catch (e) {}
            });
          }
        } finally { await unseed(page); }
      }
    },
    {
      name: 'Content report: FAILURE a failed send shows an error and an email link, and sends nothing else',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await seed(page);
        try {
          for (const c of [CASES[1], CASES[2], CASES[4], CASES[7]]) {
            let hits = 0;
            await page.unroute('**/support/feedback').catch(() => {});
            await page.route('**/support/feedback', (route) => { hits++; route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'send_failed' }) }); });
            await page.evaluate(() => { window.__rptToasts = []; window.__mailto = []; window.__pixlyOpenMailto = (h) => window.__mailto.push(h); });
            await openCase(page, c);
            await page.selectOption('#report-profile-reason', 'spam');
            const r = await page.evaluate(() => submitProfileReport());
            a.ok(r && r.ok === false && r.reason === 'send_failed', c.label + ': failure is reported as not sent: ' + JSON.stringify(r && { ok: r.ok, reason: r.reason }));
            a.equal(hits, 1, c.label + ': one request was attempted');
            a.ok(await vis(page, '#modal-report-profile'), c.label + ': form stays open');
            const status = await txt(page, '#report-profile-status');
            a.ok(/couldn't send your report/i.test(status) && status.includes(SUPPORT), c.label + ': error message names support@: ' + status);
            a.ok(await page.evaluate(() => document.getElementById('report-profile-status').className.includes('text-rose-600')), c.label + ': error is shown in red');
            a.ok(await vis(page, '#report-profile-mailto-link'), c.label + ': Email support@ link is shown');
            const href = await page.evaluate(() => document.getElementById('report-profile-mailto-link').href);
            a.ok(href.startsWith('mailto:' + SUPPORT) && decodeURIComponent(href).includes('Content ID: ' + c.id), c.label + ': email link has the content id: ' + decodeURIComponent(href).slice(0, 200));
            a.equal((await page.evaluate(() => window.__mailto.length)), 0, c.label + ': no email app is opened automatically');
            const toasts = await page.evaluate(() => window.__rptToasts.slice());
            a.ok(!toasts.some((t) => /received your report/i.test(t)), c.label + ': no success toast on failure');
            a.ok(await page.evaluate(() => !document.getElementById('btn-report-send').disabled), c.label + ': Send is enabled again so they can retry');
            await page.evaluate(() => {
              try { closeReportProfileModal(); } catch (e) {}
              try { closePostDetailModal(); } catch (e) {}
              try { closeNoteDetailModal(); } catch (e) {}
              try { closeStoryViewer(); } catch (e) {}
            });
          }
        } finally { await unseed(page); }
      }
    },
    {
      name: 'Content report: your own content has no Report option and cannot be reported',
      accounts: ['personal'],
      covers: COVERS,
      async run({ page, a, account }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await seed(page);
        try {
          const me = account.username.toLowerCase();
          await page.evaluate((u) => {
            const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
            state.explorePosts.unshift({ id: 880003, author: u, authorName: u, authorAvatar: png, image: png, caption: 'mine', likes: 0, likedBy: [], timestamp: Date.now(), time: 'now', comments: [] });
          }, me);
          let hits = 0;
          await page.route('**/support/feedback', (route) => { hits++; route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }); });
          await page.evaluate(() => { openPostOptionsMenu(document.body, 880003); });
          await page.waitForTimeout(80);
          a.ok(!(await vis(page, '#btn-post-menu-report')), 'no Report post item on your own post menu');
          await page.evaluate(() => closePostOptionsMenu());
          await page.evaluate(() => openPostDetailModal(880003));
          await page.waitForTimeout(150);
          a.ok(!(await vis(page, '#btn-modal-report-post')), 'no Report button on your own post');
          await page.evaluate(() => closePostDetailModal());
          const r = await page.evaluate(() => openReportContent({ kind: 'post', id: 880003 }));
          a.equal(r, false, 'openReportContent refuses your own post');
          a.ok(!(await vis(page, '#modal-report-profile')), 'report form does not open for your own post');
          a.equal(hits, 0, 'nothing is sent');
        } finally { await unseed(page); }
      }
    }
  ]
};
