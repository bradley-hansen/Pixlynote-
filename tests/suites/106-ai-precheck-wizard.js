'use strict';

/**
 * COS-86 follow-up: the AI check result shows in the Create post wizard BEFORE posting.
 *  - after a photo is chosen (upload and camera inputs, and a draft photo) the wizard shows "Checking..." and then one of:
 *    "No AI detected" / "This photo will be labeled AI-generated (metadata)" / "Likely AI-generated: this photo will be labeled"
 *    or, when the check cannot run, "Couldn't check, it will be checked after posting" (never blocks posting)
 *  - the answer comes from the REAL pre-check decision code (tools/ai-scan/ai_check_module.js) run on what the app really sent,
 *    and it equals what the after-posting scan then decides for the same photo; the label then shows in the post viewer
 *  - Story and Highlight tabs share the preview but those are not labeled, so the result is hidden there
 */
const fs = require('fs');
const path = require('path');

const strip = (s) => s.slice(0, s.indexOf('// <test-exports>')) + s.slice(s.indexOf('// </test-exports>') + '// </test-exports>'.length);
const TOOLS = path.join(__dirname, '..', '..', 'tools', 'ai-scan');
const M = new Function('GEMINI_MODELS', 'DAY', 'HOUR', 'fsVal', 'fsGetDocAdmin', 'fsPatchExisting', 'fsAdminToken', 'fsBase', 'json', 'verifyFirebaseIdToken',
  strip(fs.readFileSync(path.join(TOOLS, 'ai_scan_module.js'), 'utf8')) + '\n' + strip(fs.readFileSync(path.join(TOOLS, 'ai_check_module.js'), 'utf8')) + '\nreturn { aiScanCore, aiCheckCore };')(['m'], 86400, 3600);
const FIX = path.join(__dirname, '..', 'fixtures', 'ai-scan');
const clean = fs.readFileSync(path.join(FIX, 'clean.jpg'));
const marked = fs.readFileSync(path.join(FIX, 'ai-marked.jpg'));
const SHOTS = path.join(__dirname, '..', '..', 'shots', 'ai-precheck');
const file = (name, buf, mime) => ({ name, mimeType: mime || 'image/jpeg', buffer: buf });
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const settle = (page, ms) => page.waitForTimeout(ms || 250);

async function installFakeFirebase(page) {
  await page.evaluate(() => {
    window.__fakeDocs = {}; window.__failSave = false;
    if (window._pixlyAiLabels) window._pixlyAiLabels.clear();
    window.firebase = Object.assign({}, window.firebase || {}, {
      db: {}, doc: (db, col, id) => ({ col, id }), serverTimestamp: () => 'SERVER_TS',
      setDoc: async (ref, data) => { if (window.__failSave) throw new Error('permission-denied'); if (ref && ref.col === 'posts') window.__fakeDocs[String(ref.id)] = Object.assign(window.__fakeDocs[String(ref.id)] || {}, JSON.parse(JSON.stringify(data))); },
      auth: { currentUser: { uid: 'reg-uid', getIdToken: async () => 'test-id-token' } }
    });
  });
}
// stands in for both Worker routes; both run the REAL decision code
function makeServer() { return { mode: 'ok', vision: 'clean', check: [], scan: [], fields: {}, gate: null, visionCalls: 0 }; }
async function installRoutes(page, server) {
  await page.unroute('**/ai/check-image').catch(() => {});
  await page.unroute('**/ai/scan-post').catch(() => {});
  const visionFor = () => async () => { server.visionCalls++; return server.vision === 'fail' ? { ok: false, reason: 'upstream' } : { ok: true, score: server.vision === 'ai' ? 0.93 : 0.05 }; };
  await page.route('**/ai/check-image', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const body = JSON.parse(req.postData() || '{}'); server.check.push(body);
    if (server.gate) await server.gate; // lets a test hold the request open to see "checking"
    if (server.mode === 'abort') return route.abort();
    if (server.mode === 'down') return route.fulfill({ status: 502, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'ai_failed' }) });
    if (server.mode === 'html') return route.fulfill({ status: 200, headers: CORS, contentType: 'text/html', body: '<html>oops</html>' });
    if (body.idToken !== 'test-id-token') return route.fulfill({ status: 401, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'sign_in_required' }) });
    const head = body.head ? new Uint8Array(Buffer.from(body.head, 'base64')) : null;
    const r = await M.aiCheckCore({ vision: visionFor(), log() {} }, { image: body.image, head });
    return route.fulfill({ status: r.status, headers: CORS, contentType: 'application/json', body: JSON.stringify(r.body) });
  });
  await page.route('**/ai/scan-post', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const body = JSON.parse(req.postData() || '{}'); server.scan.push(body);
    const doc = (await page.evaluate(() => window.__fakeDocs))[body.postId];
    const deps = { now: () => Date.now(), getPost: async (id) => (doc ? Object.assign({ author: doc.author, image: doc.image, aiScannedAt: 0 }, server.fields[id] || {}) : null),
      mayScan: async () => true, patchPost: async (id, f) => { server.fields[id] = Object.assign(server.fields[id] || {}, f); return true; }, vision: visionFor() };
    const head = body.head ? new Uint8Array(Buffer.from(body.head, 'base64')) : null;
    const r = await M.aiScanCore(deps, { uid: 'reg-uid', postId: body.postId, head, system: false });
    return route.fulfill({ status: r.status, headers: CORS, contentType: 'application/json', body: JSON.stringify(r.body) });
  });
}
async function openWizard(page) {
  await page.evaluate(() => { openCreatePostModal('post'); if (typeof clearCreateWizardImage === 'function') clearCreateWizardImage(); });
  await page.waitForSelector('#modal-create-post:not(.hidden)', { timeout: 4000 });
}
async function pickUpload(page, fixture, input) {
  await page.setInputFiles(input || '#create-file-upload', fixture);
  await page.waitForSelector('#photo-review-overlay:not(.hidden)', { timeout: 6000 });
  await page.click('#btn-photo-review-next');
  await page.waitForFunction(() => /^data:image\//.test(state.selectedCreateImage || ''), null, { timeout: 5000 });
}
const pre = (page) => page.evaluate(() => {
  const el = document.getElementById('create-ai-precheck'); if (!el) return { missing: true };
  const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
  return { hidden: el.hidden || cs.display === 'none' || r.width < 4, state: el.getAttribute('data-state'), text: el.textContent.trim().replace(/\s+/g, ' '), head: (el.querySelector('[data-ai-pre-head]') || {}).textContent || '', box: { x: r.x, y: r.y, w: r.width, h: r.height } };
});
async function waitState(page, st) { await page.waitForFunction((s) => { const el = document.getElementById('create-ai-precheck'); return el && !el.hidden && el.getAttribute('data-state') === s; }, st, { timeout: 8000 }); }
async function shot(h, page, name) {
  await h.hideToasts(page);
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => { const el = document.getElementById('create-ai-precheck'); const sc = document.querySelector('#modal-create-post .overflow-y-auto') ; if (el) el.scrollIntoView({ block: 'center' }); });
  await settle(page, 200);
  await page.screenshot({ path: path.join(SHOTS, name) });
}
async function postIt(page) {
  // Wait out a post made in the last 2.7s (ids are timestamps; a seeded post from another suite can carry a FUTURE id, which must not count).
  // The AI result sits under the photo and can push Post below the modal fold in a reused full-suite page, so click
  // in-page after scrolling it into the modal (no dependence on Playwright visibility), and say why if no post appears.
  await page.waitForFunction(() => !state.posts.some((p) => typeof p.id === 'number' && Date.now() - p.id >= 0 && Date.now() - p.id < 2700), null, { timeout: 12000 });
  // The app refuses a post within 2.5s of any of the author's posts (now - id < 2500), which a FUTURE id (seeded by another suite) trips
  // forever and silently closes the wizard. Set those aside for this one post and put them back after, so nothing else changes.
  await page.evaluate(() => { const now = Date.now(); window.__aiPreFuture = state.posts.filter((p) => typeof p.id === 'number' && p.id > now); state.posts = state.posts.filter((p) => !(typeof p.id === 'number' && p.id > now)); });
  const before = await page.evaluate(() => state.posts.map((p) => p.id));
  const clicked = await page.evaluate(() => {
    const toast = document.getElementById('toast');
    if (toast) { toast.classList.remove('opacity-100'); toast.classList.add('opacity-0', 'pointer-events-none'); }
    const btn = document.getElementById('btn-submit-post');
    if (!btn) return 'no Post button';
    btn.scrollIntoView({ block: 'center' });
    if (btn.disabled) return 'Post button disabled (isCreatingPost=' + (typeof isCreatingPost !== 'undefined' ? isCreatingPost : '?') + ')';
    btn.click();
    return 'clicked';
  });
  if (clicked !== 'clicked') { await page.evaluate(() => { (window.__aiPreFuture || []).forEach((p) => state.posts.push(p)); window.__aiPreFuture = null; }); throw new Error('postIt: ' + clicked); }
  const id = await page.waitForFunction((b) => { const p = state.posts.find((x) => b.indexOf(x.id) < 0 && typeof x.id === 'number'); return p ? p.id : false; }, before, { timeout: 12000 }).then((hnd) => hnd.jsonValue()).catch(async (e) => {
    const why = await page.evaluate(() => ({ toast: (document.getElementById('toast') || {}).textContent || '', creating: typeof isCreatingPost !== 'undefined' ? isCreatingPost : '?', modalHidden: document.getElementById('modal-create-post').classList.contains('hidden'), bodyClass: document.body.className.slice(0, 120), img: (state.selectedCreateImage || '').slice(0, 20), user: state.currentUser && state.currentUser.username }));
    throw new Error('postIt: Post clicked but no new post appeared: ' + JSON.stringify(why));
  });
  await page.evaluate(() => { const back = window.__aiPreFuture || []; window.__aiPreFuture = null; back.forEach((p) => { if (!state.posts.some((x) => x.id === p.id)) state.posts.push(p); }); });
  return String(id);
}
async function viewerPill(page, id) {
  await page.evaluate((pid) => {
    if (typeof closePostDetailModal === 'function') { try { closePostDetailModal(); } catch (e) {} }
    const modal = document.getElementById('modal-post-detail');
    if (modal) modal.querySelectorAll('[id^="modal-"]').forEach((el) => { el.classList.remove('hidden'); if (el.style && el.style.display === 'none') el.style.display = ''; });
    openPostDetailModal(pid); if (typeof pixlyPaintAiLabels === 'function') pixlyPaintAiLabels();
  }, id);
  await page.waitForFunction(() => { const s = document.getElementById('modal-ai-label-slot'); const p = s && s.querySelector('.pixly-ai-label'); return !!p && p.getBoundingClientRect().width > 4; }, null, { timeout: 6000 });
  return page.evaluate(() => document.querySelector('#modal-ai-label-slot .pixly-ai-label').textContent.trim());
}
async function setup(page, h, vp) {
  await page.setViewportSize(vp || { width: 390, height: 844 });
  await h.gotoMainTab(page, 'feed');
  await installFakeFirebase(page);
  await page.evaluate(() => { if (window._pixlyAiPreCache) window._pixlyAiPreCache.length = 0; window._pixlyAiPre = null; });
  const server = makeServer(); await installRoutes(page, server); return server;
}

const T = {
  checking: 'Checking this photo for AI\u2026', clear: 'No AI detected', ai: 'This photo will be labeled AI-generated (metadata)',
  likely: 'Likely AI-generated: this photo will be labeled', unavailable: 'Couldn\u2019t check, it will be checked after posting'
};

module.exports = {
  name: 'AI check in the Create post wizard (before posting)',
  tests: [
    {
      name: 'AI pre-check: nothing is shown until a photo is chosen; presets and the placeholder show no result',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const server = await setup(page, h);
        await openWizard(page);
        a.ok((await pre(page)).hidden, 'hidden with no photo');
        await page.evaluate(() => { const t = document.querySelector('#preset-thumbs .select-preset-img'); if (t) t.click(); });
        await settle(page, 200);
        a.ok((await pre(page)).hidden, 'hidden for a preset picture');
        a.equal(server.check.length, 0, 'no check request for presets');
        await page.evaluate(() => closeCreatePostModal());
      }
    },
    {
      name: 'AI pre-check: an ordinary photo shows "Checking..." and then "No AI detected" (upload path), request carries the photo + original header + token only',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const server = await setup(page, h);
        let release; server.gate = new Promise((r) => { release = r; });
        await openWizard(page);
        await pickUpload(page, file('holiday.jpg', clean));
        await waitState(page, 'checking');
        a.equal((await pre(page)).head, T.checking, 'checking text');
        await shot(h, page, 'wizard-checking-phone-390.png');
        a.ok((await page.locator('#btn-submit-post').isEnabled()), 'Post button is usable while checking');
        release(); server.gate = null;
        await waitState(page, 'clear');
        a.equal((await pre(page)).head, T.clear);
        a.equal(server.check.length, 1, 'one check for one photo');
        const req = server.check[0], sel = await page.evaluate(() => state.selectedCreateImage);
        a.equal(req.image, sel, 'the checked image is exactly the photo that will be posted');
        a.ok(req.head && Buffer.from(req.head, 'base64').length > 100, 'original file header sent for the metadata check');
        a.equal(req.idToken, 'test-id-token');
        a.ok(Object.keys(req).sort().join() === 'head,idToken,image', 'nothing else is sent: ' + Object.keys(req).join());
        await shot(h, page, 'wizard-no-ai-phone-390.png');
        await page.setViewportSize({ width: 1366, height: 800 });
        await settle(page, 200); await shot(h, page, 'wizard-no-ai-laptop-1366.png');
        await page.evaluate(() => closeCreatePostModal());
      }
    },
    {
      name: 'AI pre-check: a photo whose file data says AI shows "will be labeled AI-generated (metadata)" with no vision call; the same label then shows in the post viewer',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const server = await setup(page, h);
        await openWizard(page);
        await pickUpload(page, file('from-an-ai-tool.jpg', marked));
        await waitState(page, 'ai');
        a.equal((await pre(page)).head, T.ai);
        a.equal(server.visionCalls, 0, 'metadata decides, no vision call');
        await shot(h, page, 'wizard-ai-metadata-phone-390.png');
        await page.setViewportSize({ width: 1366, height: 800 }); await settle(page, 200);
        await shot(h, page, 'wizard-ai-metadata-laptop-1366.png');
        await page.setViewportSize({ width: 390, height: 844 });
        const id = await postIt(page);
        await page.waitForFunction((pid) => window._pixlyAiLabels && window._pixlyAiLabels.get(pid) === 'ai', id, { timeout: 8000 });
        a.equal(server.fields[id].aiLabel, 'ai', 'the post scan agrees with the pre-check');
        await page.evaluate(({ pid, f }) => window.applyCustomPostsFromRemote([Object.assign({}, window.__fakeDocs[pid], f)], { fromPostDocs: true }), { pid: id, f: server.fields[id] });
        a.equal(await viewerPill(page, id), 'AI-generated', 'the viewer shows the label for this post');
        await h.hideToasts(page); await settle(page, 250);
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, 'viewer-ai-generated-phone-390.png') });
        await page.setViewportSize({ width: 1366, height: 800 }); await viewerPill(page, id);
        await page.screenshot({ path: path.join(SHOTS, 'viewer-ai-generated-laptop-1366.png') });
        await page.evaluate(() => { try { closePostDetailModal(); } catch (e) {} });
      }
    },
    {
      name: 'AI pre-check: a clean photo the vision check scores high shows "Likely AI-generated: this photo will be labeled"; after posting the scan agrees and the viewer shows "Likely AI-generated"',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const server = await setup(page, h); server.vision = 'ai';
        await openWizard(page);
        await pickUpload(page, file('looks-generated.jpg', clean));
        await waitState(page, 'likely');
        a.equal((await pre(page)).head, T.likely);
        await shot(h, page, 'wizard-likely-ai-phone-390.png');
        await page.setViewportSize({ width: 1366, height: 800 }); await settle(page, 200); await shot(h, page, 'wizard-likely-ai-laptop-1366.png');
        await page.setViewportSize({ width: 390, height: 844 });
        const id = await postIt(page);
        await page.waitForFunction((pid) => window._pixlyAiLabels && window._pixlyAiLabels.get(pid) === 'likely', id, { timeout: 8000 });
        await page.evaluate(({ pid, f }) => window.applyCustomPostsFromRemote([Object.assign({}, window.__fakeDocs[pid], f)], { fromPostDocs: true }), { pid: id, f: server.fields[id] });
        a.equal(await viewerPill(page, id), 'Likely AI-generated');
        await h.hideToasts(page); await settle(page, 250);
        await page.screenshot({ path: path.join(SHOTS, 'viewer-likely-ai-phone-390.png') });
        await page.evaluate(() => { try { closePostDetailModal(); } catch (e) {} });
      }
    },
    {
      name: 'AI pre-check: the camera input uses the same check',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const server = await setup(page, h);
        await openWizard(page);
        await pickUpload(page, file('camera-shot.jpg', marked), '#create-camera-upload');
        await waitState(page, 'ai');
        a.equal(server.check.length, 1);
        await page.evaluate(() => closeCreatePostModal());
      }
    },
    {
      name: 'AI pre-check FAILURE: unreachable / error / non-JSON / vision down / not signed in => "Couldn\'t check, it will be checked after posting", the post still goes through and the after-posting scan still runs',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const server = await setup(page, h);
        let idx = 0;
        for (const mode of ['abort', 'down', 'html', 'visionfail', 'notoken']) {
          server.mode = mode === 'visionfail' ? 'ok' : (mode === 'notoken' ? 'ok' : mode);
          server.vision = mode === 'visionfail' ? 'fail' : 'clean';
          if (mode === 'notoken') await page.evaluate(() => { window.firebase.auth.currentUser.getIdToken = async () => { throw new Error('offline'); }; });
          else await page.evaluate(() => { window.firebase.auth.currentUser.getIdToken = async () => 'test-id-token'; });
          await openWizard(page);
          await pickUpload(page, file('f-' + mode + '.jpg', clean));
          await waitState(page, 'unavailable');
          const p = await pre(page);
          a.equal(p.head, T.unavailable, mode + ': failure text');
          a.ok(/You can still post/.test(p.text), mode + ': says posting is fine');
          if (mode === 'abort') await shot(h, page, 'wizard-could-not-check-phone-390.png');
          if (mode === 'down') { await page.setViewportSize({ width: 1366, height: 800 }); await settle(page, 200); await shot(h, page, 'wizard-could-not-check-laptop-1366.png'); await page.setViewportSize({ width: 390, height: 844 }); }
          const id = await postIt(page); idx++;
          const doc = await page.evaluate((pid) => window.__fakeDocs[pid], id);
          a.ok(doc && doc.image, mode + ': post saved despite the failed pre-check');
          if (mode !== 'notoken') { for (let i = 0; i < 30 && server.scan.length < idx; i++) await settle(page, 100); a.ok(server.scan.length >= 1, mode + ': after-posting scan still requested'); }
          const toast = await page.evaluate(() => (document.getElementById('toast') || {}).textContent || '');
          a.ok(!/error|fail/i.test(toast), mode + ': no scary toast: ' + toast);
          await page.waitForTimeout(2600);
        }
      }
    },
    {
      name: 'AI pre-check: choosing another photo replaces the result; a stale answer for the old photo never shows on the new one',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const server = await setup(page, h);
        let release; server.gate = new Promise((r) => { release = r; });
        await openWizard(page);
        await pickUpload(page, file('first-marked.jpg', marked));
        await waitState(page, 'checking');
        // second photo while the first answer is still pending
        server.gate = null; release();
        await pickUpload(page, file('second-clean.jpg', clean));
        await waitState(page, 'clear');
        await settle(page, 500);
        a.equal((await pre(page)).state, 'clear', 'shows the answer for the photo that is on screen');
        a.equal((await pre(page)).head, T.clear);
        await page.evaluate(() => closeCreatePostModal());
      }
    },
    {
      name: 'AI pre-check: Story and Highlight tabs share the preview but are not labeled, so no result there; it returns on the Post tab',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const server = await setup(page, h);
        await openWizard(page);
        await pickUpload(page, file('x.jpg', marked));
        await waitState(page, 'ai');
        for (const mode of ['story', 'highlight']) {
          await page.evaluate((m) => setCreateWizardMode(m), mode); await settle(page, 150);
          a.ok((await pre(page)).hidden, mode + ' tab: hidden');
        }
        a.equal(server.check.length, 1, 'switching tabs does not re-check');
        await page.evaluate(() => setCreateWizardMode('post')); await settle(page, 150);
        a.equal((await pre(page)).state, 'ai', 'back on Post: result is back');
        await page.evaluate(() => closeCreatePostModal());
      }
    },
    {
      name: 'AI pre-check: a draft photo is checked too, and a repeat of the same photo does not call the Worker again',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const server = await setup(page, h);
        await openWizard(page);
        const url = 'data:image/jpeg;base64,' + marked.toString('base64');
        await page.evaluate((u) => applyDraftImageToWizard(u), url);
        await waitState(page, 'ai');
        a.equal(server.check.length, 1);
        a.ok(!server.check[0].head, 'a draft photo has no original header, same as when it is posted');
        await page.evaluate((u) => { clearCreateWizardImage(); applyDraftImageToWizard(u); }, url);
        await waitState(page, 'ai'); await settle(page, 300);
        a.equal(server.check.length, 1, 'cached: same photo, no second request');
        await page.evaluate(() => closeCreatePostModal());
      }
    },
    {
      name: 'AI pre-check: a file the browser cannot decode never shows a result and never breaks the wizard',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const server = await setup(page, h);
        await openWizard(page);
        await page.setInputFiles('#create-file-upload', file('broken.jpg', Buffer.from('this is not an image at all')));
        await settle(page, 1500);
        a.ok((await pre(page)).hidden, 'no result for an undecodable file');
        a.equal(server.check.length, 0, 'nothing was sent');
        await page.evaluate(() => closeCreatePostModal());
      }
    },
    {
      name: 'AI pre-check: closing and reopening the wizard, or posting, leaves no stale result',
      accounts: ['personal'],
      covers: [],
      async run({ page, h, a }) {
        const server = await setup(page, h);
        await openWizard(page);
        await pickUpload(page, file('x.jpg', marked)); await waitState(page, 'ai');
        await postIt(page); await page.waitForTimeout(600);
        await openWizard(page); await settle(page, 200);
        a.ok((await pre(page)).hidden, 'fresh wizard shows no result');
        await page.evaluate(() => closeCreatePostModal());
      }
    }
  ]
};
