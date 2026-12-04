'use strict';

/**
 * COS-86: automatic AI-generated photo label (option B). The poster has NO control over it.
 *  - upload: the app saves the post first, then asks the Worker (real decision code from tools/ai-scan/ai_scan_module.js,
 *    run here against the fixture bytes the app actually sends) to check the photo
 *  - label 'AI-generated' (file metadata) / 'Likely AI-generated' (vision scan) shows on feed, profile grid, post pop-up, visitor grid
 *  - failure: scan error or save error => the post still works, no label, no false success
 *  - the label is read only from posts-collection documents: nothing the poster controls can show or hide one
 */
const fs = require('fs');
const path = require('path');
const M = require('../../tools/ai-scan/ai_scan_module.js');

const FIX = path.join(__dirname, '..', 'fixtures', 'ai-scan');
const clean = fs.readFileSync(path.join(FIX, 'clean.jpg'));
const marked = fs.readFileSync(path.join(FIX, 'ai-marked.jpg'));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const SHOTS = path.join(__dirname, '..', '..', 'shots', 'ai-label');
const file = (name, buf) => ({ name, mimeType: 'image/jpeg', buffer: buf });

async function installFakeFirebase(page) {
  await page.evaluate(() => {
    window.__fakeDocs = {};
    window.__failSave = false;
    if (window._pixlyAiLabels) window._pixlyAiLabels.clear();
    window.firebase = Object.assign({}, window.firebase || {}, {
      db: {},
      doc: (db, col, id) => ({ col, id }),
      serverTimestamp: () => 'SERVER_TS',
      setDoc: async (ref, data) => {
        if (window.__failSave) throw new Error('permission-denied');
        if (ref && ref.col === 'posts') window.__fakeDocs[String(ref.id)] = Object.assign(window.__fakeDocs[String(ref.id)] || {}, JSON.parse(JSON.stringify(data)));
      },
      auth: { currentUser: { uid: 'reg-uid', getIdToken: async () => 'test-id-token' } }
    });
  });
}

// A stand-in for the Worker route that runs the REAL decision code on what the app really sent.
function makeServer() {
  return { mode: 'ok', vision: 'clean', requests: [], fields: {}, responses: [], visionCalls: 0 };
}
async function installScanRoute(page, server) {
  await page.unroute('**/ai/scan-post').catch(() => {});
  await page.route('**/ai/scan-post', async (route) => {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const body = JSON.parse(req.postData() || '{}');
    server.requests.push(body);
    if (server.mode === 'abort') return route.abort();
    if (server.mode === 'down') return route.fulfill({ status: 502, headers: cors, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'ai_failed' }) });
    const docs = await page.evaluate(() => window.__fakeDocs);
    const doc = docs[body.postId];
    const deps = {
      now: () => Date.now(),
      getPost: async (id) => (doc ? Object.assign({ author: doc.author, image: doc.image, aiScannedAt: 0 }, server.fields[id] || {}) : null),
      mayScan: async () => body.idToken === 'test-id-token',
      patchPost: async (id, f) => { server.fields[id] = Object.assign(server.fields[id] || {}, f); return true; },
      vision: async () => { server.visionCalls++; return server.vision === 'fail' ? { ok: false, reason: 'upstream' } : { ok: true, score: server.vision === 'ai' ? 0.93 : 0.05 }; }
    };
    const head = body.head ? new Uint8Array(Buffer.from(body.head, 'base64')) : null;
    const r = await M.aiScanCore(deps, { uid: 'reg-uid', postId: body.postId, head, system: false });
    server.responses.push(r);
    return route.fulfill({ status: r.status, headers: cors, contentType: 'application/json', body: JSON.stringify(r.body) });
  });
}

async function openComposerWith(page, fixture) {
  await page.evaluate(() => { openCreatePostModal('post'); if (typeof clearCreateWizardImage === 'function') clearCreateWizardImage(); });
  await page.waitForSelector('#modal-create-post:not(.hidden)', { timeout: 4000 });
  await page.setInputFiles('#create-file-upload', fixture);
  await page.waitForSelector('#photo-review-overlay:not(.hidden)', { timeout: 6000 });
  await page.click('#btn-photo-review-next');
  await page.waitForFunction(() => /^data:image\//.test(state.selectedCreateImage || ''), null, { timeout: 5000 });
  // the first 256 KB of the original is read asynchronously
  await page.waitForFunction(() => !!(window._pixlyAiHead && window._pixlyAiHead.b64), null, { timeout: 5000 });
}
async function postIt(page) {
  // the app ignores a second post made within 2.5 s of the last one
  await page.waitForFunction(() => !state.posts.some((p) => typeof p.id === 'number' && Date.now() - p.id < 2700), null, { timeout: 8000 });
  const before = await page.evaluate(() => state.posts.map((p) => p.id));
  await page.click('#btn-submit-post');
  const id = await page.waitForFunction((b) => { const p = state.posts.find((x) => b.indexOf(x.id) < 0 && typeof x.id === 'number'); return p ? p.id : false; }, before, { timeout: 8000 }).then((hnd) => hnd.jsonValue());
  return String(id);
}
async function labelsOnScreen(page, id) {
  return page.evaluate((pid) => {
    const txt = (el) => (el ? el.textContent.trim() : null);
    const q = (sel) => txt(document.querySelector(sel + ' .pixly-ai-label'));
    const modal = document.getElementById('modal-post-detail');
    const mEl = document.querySelector('#modal-ai-label-slot .pixly-ai-label');
    const open = modal && !modal.classList.contains('hidden') && modal.style.display !== 'none';
    return {
      feed: q('.post-image-wrapper[data-post-id="' + pid + '"]'),
      grid: q('.profile-post-tile[data-post-id="' + pid + '"]'),
      modal: open ? txt(mEl) : undefined,
      total: document.querySelectorAll('.pixly-ai-label').length
    };
  }, id);
}
// The pop-up pill is in normal flow (its own row under the author/Promote/Edit/Delete header).
// Its box must not intersect any visible control in the modal, at the current viewport.
async function assertPillClearsModalButtons(page, a, label) {
  const info = await page.evaluate(() => {
    const modal = document.getElementById('modal-post-detail');
    const slot = document.getElementById('modal-ai-label-slot');
    const pill = slot && slot.querySelector('.pixly-ai-label');
    if (!modal || !pill) return { ok: false, reason: 'no pill in the pop-up slot' };
    const pr = pill.getBoundingClientRect();
    if (pr.width < 4 || pr.height < 4) return { ok: false, reason: 'pill not visible', pill: { x: pr.x, y: pr.y, w: pr.width, h: pr.height } };
    const controls = [...modal.querySelectorAll('button, a, [role="button"], input, textarea, select')].filter((el) => {
      if (pill === el || pill.contains(el)) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0 || el.hidden) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const hits = controls.map((el) => {
      const r = el.getBoundingClientRect();
      const overlap = !(pr.right <= r.left || pr.left >= r.right || pr.bottom <= r.top || pr.top >= r.bottom);
      return overlap ? { id: el.id || '', cls: String(el.className || '').slice(0, 80), text: (el.textContent || '').trim().slice(0, 40), box: { x: r.x, y: r.y, w: r.width, h: r.height } } : null;
    }).filter(Boolean);
    const onImage = !!document.getElementById('modal-post-img')?.parentElement?.querySelector(':scope > .pixly-ai-label');
    const ownBtns = ['btn-modal-promote-post', 'btn-modal-edit-post', 'btn-modal-delete-post'].map((id) => {
      const el = document.getElementById(id);
      const r = el ? el.getBoundingClientRect() : { width: 0, height: 0 };
      const cs = el ? getComputedStyle(el) : null;
      const visible = !!(el && cs && cs.display !== 'none' && !el.classList.contains('hidden') && r.width > 0 && r.height > 0);
      return { id, visible, box: { x: r.x, y: r.y, w: r.width, h: r.height } };
    });
    return {
      ok: hits.length === 0 && !onImage,
      reason: onImage ? 'pill is still painted on the photo (would overlay controls)' : (hits.length ? 'pill overlaps a control' : ''),
      hits,
      ownBtns,
      pill: { x: pr.x, y: pr.y, w: pr.width, h: pr.height, text: pill.textContent.trim() },
      slotInFlow: !!(slot && getComputedStyle(slot).position === 'static' && getComputedStyle(pill).position === 'static')
    };
  });
  a.ok(info.ok, (label || 'pop-up pill must not overlap any button') + ': ' + JSON.stringify(info));
  a.ok(info.slotInFlow, 'pop-up pill is in normal document flow, not absolutely positioned');
  const missing = (info.ownBtns || []).filter((b) => !b.visible).map((b) => b.id);
  a.ok(missing.length === 0, 'own-post Promote/Edit/Delete are visible so the overlap check is real: ' + JSON.stringify(info.ownBtns));
  return info;
}
async function openLabeledPopup(page, id) {
  // tests/run.js calls closeOverlays() before each test, which adds .hidden + display:none
  // to every [id^="modal-"] node — including #modal-post-img and #modal-ai-label-slot.
  // The app's CSS `.hidden { display: none !important }` would keep those invisible after
  // openPostDetailModal only unhides the root. Restore inner parts, then open (which
  // re-applies intentional hides such as an empty location).
  await page.evaluate((pid) => {
    if (typeof closePostDetailModal === 'function') { try { closePostDetailModal(); } catch (e) {} }
    const modal = document.getElementById('modal-post-detail');
    if (modal) {
      modal.querySelectorAll('[id^="modal-"]').forEach((el) => {
        el.classList.remove('hidden');
        if (el.style && el.style.display === 'none') el.style.display = '';
      });
    }
    openPostDetailModal(pid);
    if (typeof pixlyPaintAiLabels === 'function') pixlyPaintAiLabels();
  }, id);
  await page.waitForFunction(() => {
    const modal = document.getElementById('modal-post-detail');
    const slot = document.getElementById('modal-ai-label-slot');
    const pill = slot && slot.querySelector('.pixly-ai-label');
    if (!modal || !pill || modal.classList.contains('hidden') || modal.style.display === 'none' || slot.hidden || slot.classList.contains('hidden')) return false;
    const r = pill.getBoundingClientRect();
    return r.width >= 4 && r.height >= 4;
  }, null, { timeout: 6000 });
  await settle(page, 250);
}

async function settle(page, ms) { await page.waitForTimeout(ms || 250); }
async function showEverywhere(page, id) {
  await page.evaluate(() => { switchMainTab('feed'); renderFeed(); renderProfile(); });
  await settle(page, 200);
  const feed = await labelsOnScreen(page, id);
  await page.evaluate(() => { switchMainTab('profile'); renderProfile(); });
  await settle(page, 200);
  const grid = await labelsOnScreen(page, id);
  await page.evaluate((pid) => openPostDetailModal(pid), id);
  await settle(page, 200);
  const modal = await labelsOnScreen(page, id);
  await page.evaluate(() => { if (typeof closePostDetailModal === 'function') closePostDetailModal(); });
  return { feed: feed.feed, grid: grid.grid, modal: modal.modal };
}

module.exports = {
  name: 'AI-generated photo label (automatic)',
  tests: [
    {
      name: 'AI label: the composer has no AI checkbox or any control for it (the poster cannot choose or clear the label)',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        await installFakeFirebase(page);
        await page.evaluate(() => openCreatePostModal('post'));
        await page.waitForSelector('#modal-create-post:not(.hidden)', { timeout: 4000 });
        const ui = await page.evaluate(() => {
          const root = document.getElementById('modal-create-post');
          const controls = Array.from(root.querySelectorAll('input, select, textarea, button, label')).map((el) => ((el.id || '') + ' ' + (el.name || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.textContent || '')).toLowerCase());
          return { aiControls: controls.filter((t) => /\bai\b|artificial|generated|synthetic/.test(t)), checkboxes: Array.from(root.querySelectorAll('input[type=checkbox]')).map((el) => el.id) };
        });
        a.ok(same(ui.aiControls.filter((t) => !/pixai|pixly ai|caption/.test(t)), []), 'no AI / generated control in the composer: ' + JSON.stringify(ui.aiControls));
        a.ok(ui.checkboxes.every((id) => /cf|close|friends/i.test(id)), 'only the existing Close Friends checkbox: ' + JSON.stringify(ui.checkboxes));
        await page.evaluate(() => closeCreatePostModal());
      }
    },
    {
      name: 'AI label: a photo whose file data says AI is saved, labeled "AI-generated" by the system (no vision scan), and the label shows on feed, profile grid and the post pop-up',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        await installFakeFirebase(page);
        const server = makeServer(); server.vision = 'clean';
        await installScanRoute(page, server);
        await openComposerWith(page, file('from-an-ai-tool.jpg', marked));
        require('fs').mkdirSync(SHOTS, { recursive: true });
        await settle(page, 300);
        await page.screenshot({ path: path.join(SHOTS, 'composer-no-ai-checkbox-phone-390.png') }); // composer with a photo picked: nothing about AI to tick
        const id = await postIt(page);
        await page.waitForFunction((pid) => window._pixlyAiLabels && window._pixlyAiLabels.get(pid) === 'ai', id, { timeout: 8000 });
        // What the app really sent: the post document has no label/scan field of its own, and the header carried the marker.
        const doc = await page.evaluate((pid) => window.__fakeDocs[pid], id);
        a.ok(doc && doc.image && doc.image.indexOf('data:image/') === 0, 'post saved to the posts collection with its photo');
        a.ok(same(Object.keys(doc).filter((k) => /^ai[A-Z]/.test(k)), []), 'the app never writes any AI field itself');
        a.equal(server.requests.length, 1, 'one scan request for the one upload');
        a.ok(Buffer.from(server.requests[0].head, 'base64').toString('latin1').indexOf('trainedAlgorithmicMedia') > -1, 'original file header (with the IPTC marker) was sent');
        a.equal(server.visionCalls, 0, 'no vision call when metadata already says AI');
        a.equal(server.fields[id].aiLabel, 'ai'); a.equal(server.fields[id].aiLabelSource, 'metadata');
        // Another device would receive the Worker-written fields through the posts collection
        await page.evaluate(({ pid, f }) => window.applyCustomPostsFromRemote([Object.assign({}, window.__fakeDocs[pid], f)], { fromPostDocs: true }), { pid: id, f: server.fields[id] });
        const where = await showEverywhere(page, id);
        a.equal(where.feed, 'AI-generated', 'label on the feed card');
        a.equal(where.grid, 'AI-generated', 'label on the profile grid tile');
        a.equal(where.modal, 'AI-generated', 'label on the post pop-up');
        require('fs').mkdirSync(SHOTS, { recursive: true });
        await h.hideToasts(page);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => { try { closePostDetailModal(); } catch (e) {} switchMainTab('feed'); renderFeed(); });
        await settle(page, 300);
        const card = page.locator('.post-card[data-post-id="' + id + '"]');
        await card.evaluate((el) => el.scrollIntoView({ block: 'center' })).catch(() => {});
        await page.screenshot({ path: path.join(SHOTS, 'labeled-post-feed-phone-390.png') });
        await page.evaluate(() => { switchMainTab('profile'); renderProfile(); });
        await settle(page, 300);
        await page.screenshot({ path: path.join(SHOTS, 'labeled-post-profile-grid-phone-390.png') });
        await openLabeledPopup(page, id);
        await h.hideToasts(page);
        await assertPillClearsModalButtons(page, a, 'AI-generated pop-up at 390px');
        await page.screenshot({ path: path.join(SHOTS, 'labeled-post-popup-phone-390.png') });
        await page.setViewportSize({ width: 1280, height: 800 });
        await openLabeledPopup(page, id);
        await assertPillClearsModalButtons(page, a, 'AI-generated pop-up at 1280px');
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => { try { closePostDetailModal(); } catch (e) {} });
      }
    },
    {
      name: 'AI label: a clean photo with no markers goes to the vision scan once; a low score means NO label anywhere',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        await installFakeFirebase(page);
        const server = makeServer(); server.vision = 'clean';
        await installScanRoute(page, server);
        await openComposerWith(page, file('holiday.jpg', clean));
        const id = await postIt(page);
        for (let i = 0; i < 40 && !server.responses.length; i++) await settle(page, 100);
        a.equal(server.responses.length, 1, 'scan finished'); a.equal(server.visionCalls, 1, 'scanned exactly once');
        a.equal(server.responses[0].body.label, null, 'no label returned');
        a.ok(server.fields[id].aiScannedAt > 0 && server.fields[id].aiLabel === undefined, 'marked as scanned, no label field');
        await page.evaluate(({ pid, f }) => window.applyCustomPostsFromRemote([Object.assign({}, window.__fakeDocs[pid], f)], { fromPostDocs: true }), { pid: id, f: server.fields[id] });
        const where = await showEverywhere(page, id);
        a.equal(where.feed, null, 'no label on the feed'); a.equal(where.grid, null, 'no label on the grid'); a.equal(where.modal, null, 'no label on the pop-up');
        a.equal((await labelsOnScreen(page, id)).total, 0, 'no label element anywhere');
      }
    },
    {
      name: 'AI label: a clean-looking photo the vision scan flags is labeled "Likely AI-generated" (never plain "AI-generated")',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        await installFakeFirebase(page);
        const server = makeServer(); server.vision = 'ai';
        await installScanRoute(page, server);
        await openComposerWith(page, file('looks-real.jpg', clean));
        const id = await postIt(page);
        await page.waitForFunction((pid) => window._pixlyAiLabels && window._pixlyAiLabels.get(pid) === 'likely', id, { timeout: 8000 });
        a.equal(server.visionCalls, 1); a.equal(server.fields[id].aiLabelSource, 'scan');
        await page.evaluate(({ pid, f }) => window.applyCustomPostsFromRemote([Object.assign({}, window.__fakeDocs[pid], f)], { fromPostDocs: true }), { pid: id, f: server.fields[id] });
        const where = await showEverywhere(page, id);
        a.equal(where.feed, 'Likely AI-generated'); a.equal(where.grid, 'Likely AI-generated'); a.equal(where.modal, 'Likely AI-generated');
        await h.hideToasts(page);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => { try { closePostDetailModal(); } catch (e) {} switchMainTab('feed'); renderFeed(); });
        await settle(page, 300);
        require('fs').mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, 'likely-ai-label-feed-phone-390.png') });
        await page.evaluate(() => { switchMainTab('profile'); renderProfile(); });
        await settle(page, 300);
        await page.screenshot({ path: path.join(SHOTS, 'likely-ai-label-profile-grid-phone-390.png') });
        await openLabeledPopup(page, id);
        await h.hideToasts(page);
        await assertPillClearsModalButtons(page, a, 'Likely AI-generated pop-up at 390px');
        await page.screenshot({ path: path.join(SHOTS, 'likely-ai-label-popup-phone-390.png') });
        await page.setViewportSize({ width: 1280, height: 800 });
        await openLabeledPopup(page, id);
        await assertPillClearsModalButtons(page, a, 'Likely AI-generated pop-up at 1280px');
        await page.setViewportSize({ width: 390, height: 844 });
        const title = await page.evaluate(() => { const el = document.querySelector('#modal-ai-label-slot .pixly-ai-label'); return el ? el.getAttribute('title') : ''; });
        a.ok(/can be wrong/i.test(title), 'the tooltip says the check can be wrong: ' + title);
        await page.evaluate(() => { try { closePostDetailModal(); } catch (e) {} });
      }
    },
    {
      name: 'AI label FAILURE: when the scan service is down or unreachable the post is still saved and visible, with no label, no error toast and no false success',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        await installFakeFirebase(page);
        const server = makeServer();
        await installScanRoute(page, server);
        const ids = [];
        for (const mode of ['down', 'abort']) {
          server.mode = mode;
          await openComposerWith(page, file('marked-' + mode + '.jpg', marked));
          const id = await postIt(page); ids.push(id);
          for (let i = 0; i < 30 && server.requests.length < ids.length; i++) await settle(page, 100);
          await settle(page, 300);
          const doc = await page.evaluate((pid) => window.__fakeDocs[pid], id);
          a.ok(doc && doc.image, mode + ': the post was saved');
          const inState = await page.evaluate((pid) => state.posts.some((p) => String(p.id) === pid), id);
          a.ok(inState, mode + ': the post is in the app');
          // wait out the duplicate-post guard before the next upload
          await page.waitForTimeout(2600);
        }
        const out = await page.evaluate(() => ({ labels: window._pixlyAiLabels.size, pills: document.querySelectorAll('.pixly-ai-label').length, toast: (document.getElementById('toast') || {}).textContent || '' }));
        a.equal(out.labels, 0, 'no label stored'); a.equal(out.pills, 0, 'no label shown');
        a.ok(!/error|fail|AI/i.test(out.toast), 'no scary toast: ' + out.toast);
        const where = await showEverywhere(page, ids[0]);
        a.equal(where.feed, null); a.equal(where.grid, null);
      }
    },
    {
      name: 'AI label FAILURE: when the post itself fails to save, no scan is requested and no label or success is shown',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        await installFakeFirebase(page);
        await page.evaluate(() => { window.__failSave = true; });
        const server = makeServer();
        await installScanRoute(page, server);
        await openComposerWith(page, file('marked-nosave.jpg', marked));
        const id = await postIt(page);
        await settle(page, 800);
        a.equal(server.requests.length, 0, 'no scan request for a post that was never saved to the cloud');
        a.equal(await page.evaluate(() => window._pixlyAiLabels.size), 0, 'no label stored');
        a.equal((await labelsOnScreen(page, id)).total, 0, 'no label shown');
        a.equal(await page.evaluate((pid) => !!window.__fakeDocs[pid], id), false, 'nothing was saved, so nothing claims to be');
      }
    },
    {
      name: 'AI label: the poster cannot fake or hide a label from the app: aiLabel on a local post object or in users/{u}.customPosts is ignored; only a posts-collection document counts',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        const AV = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        const r = await page.evaluate((av) => {
          const me = state.currentUser.username;
          const mk = (id, extra) => Object.assign({ id, author: me, authorName: 'x', caption: 'p' + id, image: av, likes: 0, comments: [], tags: [], timestamp: 'JUST NOW', location: '' }, extra || {});
          // 1. forged on a local post object
          state.posts.unshift(mk(1795100000001, { aiLabel: 'ai' }));
          // 2. forged in the customPosts mirror on the user document
          window.applyCustomPostsFromRemote([mk(1795100000002, { aiLabel: 'likely', aiScannedAt: 1 })]);
          // 3. a real label from the posts collection
          window.applyCustomPostsFromRemote([mk(1795100000003, { aiLabel: 'likely' })], { fromPostDocs: true });
          // 4. the posts-collection document later loses the label (admin removed it): it disappears
          window.applyCustomPostsFromRemote([mk(1795100000004, { aiLabel: 'ai' })], { fromPostDocs: true });
          const before4 = window.pixlyAiLabelOf({ id: 1795100000004 });
          window.applyCustomPostsFromRemote([mk(1795100000004, {})], { fromPostDocs: true });
          renderFeed(); renderProfile(); pixlyPaintAiLabels();
          return {
            forgedLocal: window.pixlyAiLabelOf({ id: 1795100000001 }), forgedMirror: window.pixlyAiLabelOf({ id: 1795100000002 }), real: window.pixlyAiLabelOf({ id: 1795100000003 }),
            before4, after4: window.pixlyAiLabelOf({ id: 1795100000004 })
          };
        }, AV);
        a.equal(r.forgedLocal, '', 'a label on a local post object is not shown');
        a.equal(r.forgedMirror, '', 'a label in customPosts is not shown');
        a.equal(r.real, 'likely', 'a label from the posts collection is shown');
        a.equal(r.before4, 'ai'); a.equal(r.after4, '', 'a label removed from the posts document disappears from the app');
      }
    },
    {
      name: 'AI label: the label also shows on another account\'s profile grid (visitor view) and tolerates junk values',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        const AV = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        const r = await page.evaluate((av) => {
          window.pixlyRecordAiLabels([{ id: 1795200000001, aiLabel: 'ai' }, { id: 1795200000002, aiLabel: 'likely' }, { id: 1795200000003, aiLabel: '<img src=x onerror=alert(1)>' }, { id: 1795200000004, aiLabel: true }, null, {}]);
          const posts = [1795200000001, 1795200000002, 1795200000003, 1795200000004].map((id) => ({ id, author: 'someone_else', caption: 'c', image: av, comments: [], likes: 0, tags: [] }));
          document.getElementById('user-profile-grid').innerHTML = '';
          paintViewedProfilePosts(posts);
          pixlyPaintAiLabels();
          const o = {}; document.querySelectorAll('#user-profile-grid .user-grid-item').forEach((el) => { const p = el.querySelector('.pixly-ai-label'); o[el.getAttribute('data-post-id')] = p ? p.textContent.trim() : null; }); return [1795200000001, 1795200000002, 1795200000003, 1795200000004].map((id) => o[id]);
        }, AV);
        a.ok(same(r, ['AI-generated', 'Likely AI-generated', null, null]), 'visitor grid shows only valid labels; junk values never render: ' + JSON.stringify(r));
      }
    },
    {
      name: 'AI label: the label (and the "preset picture" case) never breaks posting: a preset-picture post is saved with no scan request',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        await page.setViewportSize({ width: 390, height: 844 });
        await h.gotoMainTab(page, 'feed');
        await installFakeFirebase(page);
        const server = makeServer();
        await installScanRoute(page, server);
        await page.evaluate(() => { openCreatePostModal('post'); clearCreateWizardImage(); });
        await page.waitForSelector('#modal-create-post:not(.hidden)', { timeout: 4000 });
        const id = await postIt(page);
        await settle(page, 600);
        a.equal(server.requests.length, 0, 'a preset picture is not an upload: no scan request');
        a.ok(await page.evaluate((pid) => !!window.__fakeDocs[pid], id), 'the post was saved normally');
      }
    }
  ]
};
