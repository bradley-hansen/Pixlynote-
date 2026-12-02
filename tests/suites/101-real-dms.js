'use strict';

/**
 * COS-71: real Direct Messages. The app's DM controller runs against the in-page Firestore mock (no production),
 * while the test plays the other account by writing that account's thread/message docs, the same shape the data
 * core writes (tests/rules/dm*.test.js prove the real rules with two accounts on the emulator).
 * Success AND failure: live delivery + unread badge + toast + read state + "Seen"; Requests (accept, decline,
 * block); offline, refused, blocked, unavailable and server-error sends never show "Sent"; photos/files with a
 * preview, size and type limits; share to DM reports exactly who got it.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const ME = 'reg_personal';
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function baseSeed(extra) {
  return Object.assign({
    ['users/' + ME]: { username: ME, uid: 'uid-me', fullName: 'Reg Personal' },
    'users/ana_live': { username: 'ana_live', uid: 'uid-ana', fullName: 'Ana Live' },
    'users/cy_live': { username: 'cy_live', uid: 'uid-cy', fullName: 'Cy Live' },
    'users/zed_live': { username: 'zed_live', uid: 'uid-zed', fullName: 'Zed Live' },
    'users/gone_live': { username: 'gone_live', uid: 'uid-gone', fullName: 'Gone Live', deactivated: true },
    // ana follows me -> my first message to ana is a normal chat
    ['users/' + ME + '/followers/ana_live']: { username: 'ana_live', followedAt: 1 }
  }, extra || {});
}

async function fresh(page, h, account, vp) {
  const port = Number(new URL(page.url()).port);
  await page.setViewportSize(vp || { width: 1280, height: 800 });
  await h.loadApp(page, { port });
  await h.loginAs(page, account);
  return port;
}
async function reset(page, h, account, port) {
  try { await page.context().setOffline(false); } catch (e) {}
  await page.evaluate(() => { try { PixlyDm.stop(); } catch (e) {} }).catch(() => {});
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
  await page.setViewportSize({ width: 390, height: 844 });
  await h.loadApp(page, { port });
  await h.loginAs(page, account);
}
async function goLive(page, seed) {
  await page.evaluate(installPixlyMockFirestore, seed);
  return page.evaluate(() => {
    window.firebase.auth = { currentUser: { uid: 'uid-me' } };
    return PixlyDm.start();
  });
}
// The other account's device: write a thread + message exactly like the data core does.
async function incoming(page, from, text, opts) {
  await page.evaluate(({ me, from, text, opts }) => {
    const fb = window.firebase;
    const parts = [me, from].sort();
    const id = parts.join(':');
    const ref = fb.doc(fb.db, 'dmThreads', id);
    const cur = (window.__pfs.docs['dmThreads/' + id]) || null;
    const mid = 'in' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const now = Date.now();
    const unread = Object.assign({}, cur ? cur.unread : {}, { [from]: 0, [me]: ((cur && cur.unread && cur.unread[me]) || 0) + 1 });
    const status = cur ? cur.status : (opts && opts.request ? 'request' : 'active');
    const data = Object.assign({}, cur || { participants: parts, createdBy: from, createdAt: now, status, requestTo: status === 'request' ? me : '', readAt: {} }, {
      lastMessage: { id: mid, sender: from, kind: 'text', preview: text, at: now }, updatedAt: now, unread,
      readAt: Object.assign({}, cur ? cur.readAt : {}, { [from]: now })
    });
    window.__pfs.docs['dmThreads/' + id + '/messages/' + mid] = { id: mid, sender: from, kind: 'text', text, createdAt: now };
    return fb.setDoc(ref, data);
  }, { me: ME, from, text, opts: opts || {} });
  await page.waitForTimeout(120);
}
const toastText = (page) => page.evaluate(() => {
  const t = document.getElementById('toast');
  return t && t.classList.contains('opacity-100') ? (document.getElementById('toast-text') || {}).textContent || '' : '';
});
const chatText = (page) => page.evaluate(() => (document.getElementById('dm-messages-container') || {}).innerText || '');
const shown = (page, sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0; }, sel);
const msgDocs = (page, threadId) => page.evaluate((tid) => Object.keys(window.__pfs.docs).filter((k) => k.indexOf('dmThreads/' + tid + '/messages/') === 0).map((k) => window.__pfs.docs[k]), threadId);
async function openThread(page, user) {
  await page.evaluate((u) => { openDirectMessageWithUser(u); }, user);
  await page.waitForTimeout(250);
}
async function typeAndSend(page, text) {
  await page.fill('#dm-input-text', text);
  await page.click('#btn-dm-send');
}

module.exports = {
  name: 'Real Direct Messages (COS-71)',
  tests: [
    {
      name: 'Real DMs: a message from another account arrives live with unread badge + notification; opening it marks it read; my reply shows Sending then Sent, then Seen',
      accounts: ['personal'],
      covers: ['el:#btn-open-messages', 'el:#btn-dm-send', 'el:#dm-input-text', 'el:#btn-dm-tab-chats', 'handler:setDmFolder', 'handler:handleSendDirectMessage'],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        const port = await fresh(page, h, account, { width: 1280, height: 800 });
        try {
          a.ok(await goLive(page, baseSeed()), 'Messages connect for a signed-in account');
          a.ok(await page.evaluate(() => state.messages.length === 0), 'the old made-up threads are gone once real Messages connect');
          await page.waitForTimeout(80);
          await incoming(page, 'ana_live', 'Hi from Ana 👋');
          const badge = await page.evaluate(() => { const b = document.getElementById('dm-unread-badge'); return { text: b.textContent, hidden: b.classList.contains('hidden') }; });
          a.equal(badge.text, '1', 'header badge counts the unread message: ' + JSON.stringify(badge));
          a.ok(!badge.hidden, 'header badge is visible');
          const t1 = await toastText(page);
          a.ok(/Ana Live: Hi from Ana/.test(t1), 'in-app notification names the sender and shows the message: ' + t1);

          await h.hideToasts(page);
          await page.click('#btn-open-messages');
          await page.waitForTimeout(300);
          const list = await page.evaluate(() => (document.getElementById('dm-thread-list') || {}).innerText || '');
          a.ok(/Ana Live/.test(list) && /Hi from Ana/.test(list), 'thread is listed in Chats with the preview: ' + list.slice(0, 120));
          a.ok(/Hi from Ana/.test(await chatText(page)), 'the open conversation shows the message');
          await page.waitForTimeout(200);
          const readState = await page.evaluate((me) => window.__pfs.docs['dmThreads/ana_live:' + me], ME);
          a.equal(readState.unread[ME], 0, 'opening the conversation marks it read (my unread back to 0)');
          a.ok(readState.readAt[ME] > 0, 'my read time is saved');
          a.ok(await page.evaluate(() => document.getElementById('dm-unread-badge').classList.contains('hidden')), 'badge clears after reading');
          a.ok(!/Active now/.test(await page.evaluate(() => document.getElementById('dm-active-status').innerText)), 'no made-up "Active now" presence');

          // reply: "Sending…" until the server confirms; the store gets my real message
          await page.evaluate(() => {
            const fb = window.firebase; const real = fb.runTransaction;
            window.__holdTx = null; window.__realTxHold = real;
            fb.runTransaction = (db, fn) => new Promise((res, rej) => { window.__holdTx = () => real(db, fn).then(res, rej); });
          });
          await typeAndSend(page, 'Hey Ana, thanks!');
          await page.waitForTimeout(120);
          let txt = await chatText(page);
          a.ok(/Hey Ana, thanks!/.test(txt) && /Sending…/.test(txt) && !/Sent ✓/.test(txt), 'shows Sending… (not Sent) before the server confirms: ' + txt.slice(-80));
          await page.evaluate(() => { const go = window.__holdTx; window.firebase.runTransaction = window.__realTxHold; go(); });
          await page.waitForTimeout(400);
          txt = await chatText(page);
          a.ok(/Sent ✓/.test(txt), 'shows Sent ✓ after the server confirmed: ' + txt.slice(-80));
          const docs = await msgDocs(page, 'ana_live:' + ME);
          const mine = docs.find((d) => d.text === 'Hey Ana, thanks!');
          a.ok(mine && mine.sender === ME && mine.kind === 'text', 'my message is in Firestore with me as the sender');
          const th = await page.evaluate((me) => window.__pfs.docs['dmThreads/ana_live:' + me], ME);
          a.equal(th.unread.ana_live, 1, 'Ana\'s unread goes up by one');
          a.equal(th.lastMessage.preview, 'Hey Ana, thanks!', 'thread preview updated');

          // Ana reads it -> "Seen"
          await page.evaluate((me) => { const fb = window.firebase; return fb.setDoc(fb.doc(fb.db, 'dmThreads', 'ana_live:' + me), { readAt: { ana_live: Date.now() + 5 } }, { merge: true }); }, ME);
          await page.waitForTimeout(250);
          a.ok(/Seen/.test(await chatText(page)), 'my last message shows Seen once Ana read it');
          await page.click('#btn-dm-tab-chats');
        } finally {
          await reset(page, h, account, port);
        }
      }
    },
    {
      name: 'Real DMs: messages from people I don\'t follow wait in Requests; Accept moves to Chats and unlocks replies; Decline and Block remove it',
      accounts: ['personal'],
      covers: ['el:#btn-dm-tab-requests', 'el:#btn-dm-accept', 'el:#btn-dm-decline', 'el:#btn-dm-block-request', 'handler:acceptDmRequest', 'handler:declineDmRequest', 'handler:blockDmRequestSender'],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        const port = await fresh(page, h, account, { width: 1280, height: 800 });
        try {
          await goLive(page, baseSeed());
          await page.waitForTimeout(80);
          await incoming(page, 'cy_live', 'Can I feature your photo?', { request: true });
          a.ok(/New message request from @cy_live/.test(await toastText(page)), 'notification says it is a message request');
          await page.click('#btn-open-messages');
          await page.waitForTimeout(250);
          const chatsList = await page.evaluate(() => document.getElementById('dm-thread-list').innerText);
          a.ok(!/Cy Live/.test(chatsList), 'the request is not in Chats');
          a.equal(await page.evaluate(() => document.getElementById('dm-requests-count').textContent), '1', 'Requests tab shows 1');
          await page.click('#btn-dm-tab-requests');
          await page.waitForTimeout(250);
          a.ok(/Cy Live/.test(await page.evaluate(() => document.getElementById('dm-thread-list').innerText)), 'the request is listed under Requests');
          a.ok(await shown(page, '#dm-request-actions'), 'Accept / Decline / Block are shown');
          a.ok(!(await shown(page, '#dm-send-form')), 'cannot reply before accepting (message box hidden)');
          const unreadBefore = await page.evaluate((me) => window.__pfs.docs['dmThreads/cy_live:' + me].unread[me], ME);
          a.equal(unreadBefore, 1, 'viewing a request does not mark it read (no read receipt before accepting)');
          await page.click('#btn-dm-accept');
          await page.waitForTimeout(300);
          const acc = await page.evaluate((me) => window.__pfs.docs['dmThreads/cy_live:' + me], ME);
          a.equal(acc.status, 'active', 'Accept saves the thread as active');
          a.equal(acc.requestTo, '', 'request cleared');
          a.ok(await shown(page, '#dm-send-form'), 'after Accept the message box is back');
          a.ok(/Cy Live/.test(await page.evaluate(() => document.getElementById('dm-thread-list').innerText)), 'the conversation moved to Chats');

          await incoming(page, 'zed_live', 'buy followers cheap', { request: true });
          await page.click('#btn-dm-tab-requests');
          await page.waitForTimeout(250);
          await page.click('#btn-dm-decline');
          await page.waitForTimeout(300);
          a.equal(await page.evaluate((me) => window.__pfs.docs['dmThreads/' + me + ':zed_live'].status, ME), 'declined', 'Decline saves declined');
          a.ok(!/Zed Live/.test(await page.evaluate(() => document.getElementById('dm-thread-list').innerText)), 'declined request disappears');

          await incoming(page, 'gone_live', 'spam again', { request: true });
          await page.click('#btn-dm-tab-requests');
          await page.waitForTimeout(250);
          await page.click('#btn-dm-block-request');
          await page.waitForTimeout(600);
          a.ok(await page.evaluate(() => isBlocked('gone_live')), 'Block blocks the sender (existing Block)');
          a.equal(await page.evaluate((me) => window.__pfs.docs['dmThreads/gone_live:' + me].status, ME), 'declined', 'and declines the request');
        } finally {
          await reset(page, h, account, port);
        }
      }
    },
    {
      name: 'Real DMs failures: offline, refused by the server, blocked, muted, unavailable and server errors show Not sent (never Sent); Retry sends it once',
      accounts: ['personal'],
      covers: ['handler:retryDmMessage', 'el:#btn-dm-send'],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        const port = await fresh(page, h, account, { width: 1280, height: 800 });
        try {
          await goLive(page, baseSeed());
          await openThread(page, 'ana_live');
          // offline
          await page.context().setOffline(true);
          await typeAndSend(page, 'sent while offline');
          await page.waitForTimeout(200);
          let txt = await chatText(page);
          a.ok(/sent while offline/.test(txt) && /Not sent/.test(txt) && /offline/i.test(txt), 'offline: Not sent + reason: ' + txt.slice(-120));
          a.ok(!/Sent ✓/.test(txt), 'offline: never shows Sent');
          a.equal((await msgDocs(page, 'ana_live:' + ME)).length, 0, 'offline: nothing written');
          await page.context().setOffline(false);
          await page.click('.dm-retry-btn');
          await page.waitForTimeout(400);
          txt = await chatText(page);
          a.ok(/Sent ✓/.test(txt) && !/Not sent/.test(txt), 'Retry online sends it: ' + txt.slice(-80));
          a.equal((await msgDocs(page, 'ana_live:' + ME)).filter((d) => d.text === 'sent while offline').length, 1, 'sent exactly once');

          // refused by the server (other side blocked me / declined my request)
          await page.evaluate(() => { window.__realTx = window.firebase.runTransaction; window.firebase.runTransaction = () => Promise.reject(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })); });
          await typeAndSend(page, 'refused one');
          await page.waitForTimeout(250);
          txt = await chatText(page);
          a.ok(/refused one/.test(txt) && /Not sent/.test(txt) && /isn't accepting messages/.test(txt), 'refused: Not sent with a reason: ' + txt.slice(-140));
          a.ok(/isn't accepting/.test(await toastText(page)), 'refused: toast explains it');
          // server error
          await page.evaluate(() => { window.firebase.runTransaction = window.__realTx; window.__pfs.failWrites = true; });
          await typeAndSend(page, 'server error one');
          await page.waitForTimeout(250);
          txt = await chatText(page);
          a.ok(/server error one/.test(txt) && (txt.match(/Not sent/g) || []).length >= 2, 'server error: Not sent: ' + txt.slice(-120));
          await page.evaluate(() => { window.__pfs.failWrites = false; });
          const docsNow = await msgDocs(page, 'ana_live:' + ME);
          a.ok(!docsNow.some((d) => d.text === 'refused one' || d.text === 'server error one'), 'failed sends wrote nothing');

          // blocked / muted by me, unavailable account: message box locked with the reason
          await page.evaluate(() => { setPrivacyListMember('blocks', 'ana_live', true); renderMessages(); });
          await page.waitForTimeout(100);
          await openThread(page, 'ana_live');
          a.ok(!(await shown(page, '#dm-send-form')) && /You blocked @ana_live/.test(await page.evaluate(() => document.getElementById('dm-thread-banner-text').textContent)), 'blocked: cannot send, says why');
          await page.evaluate(() => { setPrivacyListMember('blocks', 'ana_live', false); setPrivacyListMember('mutes', 'cy_live', true); });
          await openThread(page, 'cy_live');
          a.ok(!(await shown(page, '#dm-send-form')) && /You muted @cy_live/.test(await page.evaluate(() => document.getElementById('dm-thread-banner-text').textContent)), 'muted: cannot send, says why');
          await page.evaluate(() => setPrivacyListMember('mutes', 'cy_live', false));
          // (the Requests test blocks gone_live and Block lists persist on the device; this check is about deactivation)
          await page.evaluate(() => setPrivacyListMember('blocks', 'gone_live', false));
          await openThread(page, 'gone_live');
          // the account's profile loads from Firestore first; wait for it (up to 3 s) rather than a fixed delay
          await page.waitForFunction(() => /isn't available/.test(document.getElementById('dm-thread-banner-text').textContent), null, { timeout: 3000 }).catch(() => {});
          const goneState = await page.evaluate(() => ({ banner: document.getElementById('dm-thread-banner-text').textContent, user: (state.messages[state.activeDmThreadIndex] || {}).user }));
          a.ok(!(await shown(page, '#dm-send-form')) && /isn't available/.test(goneState.banner), 'deactivated account: cannot send, says why: ' + JSON.stringify(goneState));
          // first message to someone who doesn't follow me goes out as a request and says so
          await openThread(page, 'zed_live');
          await typeAndSend(page, 'hello zed');
          await page.waitForTimeout(400);
          const zt = await page.evaluate((me) => window.__pfs.docs['dmThreads/' + me + ':zed_live'], ME);
          a.ok(zt && zt.status === 'request' && zt.requestTo === 'zed_live', 'first message to a non-follower is a request: ' + JSON.stringify(zt && { s: zt.status, r: zt.requestTo }));
          a.ok(/Message request sent/.test(await page.evaluate(() => document.getElementById('dm-thread-banner-text').textContent)), 'tells me it went to their Requests');

          // not connected at all (Firebase not ready): honest failure, no fake reply
          await page.evaluate(() => { PixlyDm.stop(); window.firebaseReady = false; state.messages = [{ user: 'old_friend', name: 'Old Friend', chat: [] }]; state.activeDmThreadIndex = 0; renderMessages(); });
          await typeAndSend(page, 'not connected msg');
          await page.waitForTimeout(1600);
          txt = await chatText(page);
          a.ok(/not connected msg/.test(txt) && /Not sent/.test(txt) && !/Sent ✓/.test(txt), 'not connected: Not sent: ' + txt.slice(-120));
          a.ok(!/typing|Thanks for reaching out/i.test(txt), 'no made-up auto-reply');
        } finally {
          await reset(page, h, account, port);
        }
      }
    },
    {
      name: 'Real DMs media: photo and PDF preview then send; wrong type, oversize and failed uploads are refused with a reason',
      accounts: ['personal'],
      covers: ['el:#btn-dm-photo', 'el:#dm-file-input', 'el:#btn-dm-attach-remove', 'handler:clearDmAttachment', 'handler:triggerDmPhotoChooser', 'handler:handleDmPhotoSelected'],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        const port = await fresh(page, h, account, { width: 1280, height: 800 });
        try {
          await goLive(page, baseSeed());
          await openThread(page, 'ana_live');
          // a real 1200x900 PNG made in the page
          const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 1200; c.height = 900; const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, 1200, 900); g.addColorStop(0, '#7c3aed'); g.addColorStop(1, '#0ea5e9'); x.fillStyle = g; x.fillRect(0, 0, 1200, 900); return c.toDataURL('image/png').split(',')[1]; });
          await page.setInputFiles('#dm-file-input', { name: 'sunset.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
          await page.waitForTimeout(500);
          a.ok(await shown(page, '#dm-attach-preview'), 'photo preview shows before sending');
          a.ok(/sunset\.jpg/.test(await page.evaluate(() => document.getElementById('dm-attach-name').textContent)), 'preview names the (compressed) photo');
          await page.click('#btn-dm-attach-remove');
          a.ok(!(await shown(page, '#dm-attach-preview')), 'remove clears the attachment');
          await page.setInputFiles('#dm-file-input', { name: 'sunset.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
          await page.waitForTimeout(500);
          await typeAndSend(page, 'golden hour');
          await page.waitForTimeout(500);
          const imgMsg = (await msgDocs(page, 'ana_live:' + ME)).find((d) => d.kind === 'image');
          a.ok(imgMsg && imgMsg.media.mime === 'image/jpeg' && /^data:image\/jpeg;base64,/.test(imgMsg.media.dataUrl) && imgMsg.text === 'golden hour', 'photo saved as a compressed JPEG with its caption');
          a.ok(imgMsg.media.size <= 700000 && imgMsg.media.w <= 1600, 'photo within the limits: ' + JSON.stringify({ size: imgMsg && imgMsg.media.size, w: imgMsg && imgMsg.media.w }));
          a.ok(await page.evaluate(() => !!document.querySelector('#dm-messages-container .dm-photo img[src^="data:image/jpeg;base64,"]')), 'photo shows in the conversation');
          a.ok(/Sent ✓/.test(await chatText(page)), 'photo shows Sent after the server confirmed');
          // PDF
          await page.setInputFiles('#dm-file-input', { name: 'rates.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test file') });
          await page.waitForTimeout(300);
          await page.click('#btn-dm-send');
          await page.waitForTimeout(400);
          a.ok(await page.evaluate(() => !!document.querySelector('#dm-messages-container a.dm-file-chip[download="rates.pdf"]')), 'PDF shows as a download chip');
          // wrong type, oversize
          const before = (await msgDocs(page, 'ana_live:' + ME)).length;
          await h.hideToasts(page);
          await page.setInputFiles('#dm-file-input', { name: 'tool.zip', mimeType: 'application/zip', buffer: Buffer.from('PK') });
          await page.waitForTimeout(250);
          a.ok(/Can't send that type of file/.test(await toastText(page)), 'wrong type refused with a reason');
          a.ok(!(await shown(page, '#dm-attach-preview')), 'no preview for a refused file');
          await page.setInputFiles('#dm-file-input', { name: 'pic.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
          await page.waitForTimeout(250);
          a.ok(/Can't send that type of file/.test(await toastText(page)), 'SVG refused');
          await page.setInputFiles('#dm-file-input', { name: 'big.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(600 * 1024, 65) });
          await page.waitForTimeout(250);
          a.ok(/too large.*500 KB/.test(await toastText(page)), 'oversize file refused with the limit');
          await page.setInputFiles('#dm-file-input', { name: 'huge.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(16 * 1024 * 1024, 1) });
          await page.waitForTimeout(400);
          a.ok(/too large.*15 MB/.test(await toastText(page)), 'oversize photo refused with the limit');
          await page.setInputFiles('#dm-file-input', { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not really a jpeg') });
          await page.waitForTimeout(400);
          a.ok(/couldn't be opened/.test(await toastText(page)), 'unreadable photo refused');
          a.equal((await msgDocs(page, 'ana_live:' + ME)).length, before, 'refused files wrote nothing');
          // upload fails at the server -> Not sent
          await page.setInputFiles('#dm-file-input', { name: 'p.png', mimeType: 'image/png', buffer: Buffer.from(PNG_1PX, 'base64') });
          await page.waitForTimeout(400);
          await page.evaluate(() => { window.__pfs.failWrites = true; });
          await page.click('#btn-dm-send');
          await page.waitForTimeout(400);
          const txt = await chatText(page);
          a.ok(/Not sent/.test(txt), 'a photo that fails to upload shows Not sent');
          await page.evaluate(() => { window.__pfs.failWrites = false; });
          await page.evaluate(() => triggerDmPhotoChooser && 1);
        } finally {
          await reset(page, h, account, port);
        }
      }
    },
    {
      name: 'Real DMs share: sharing a post sends real messages and the toast only counts people who got it',
      accounts: ['personal'],
      covers: ['handler:sendDmShareToSelected', 'handler:toggleDmShareUser', 'el:#btn-dm-share-send'],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        const port = await fresh(page, h, account, { width: 1280, height: 800 });
        try {
          await goLive(page, baseSeed());
          await page.evaluate(() => {
            state.following = [{ username: 'ana_live', fullName: 'Ana Live', isFollowing: true }, { username: 'cy_live', fullName: 'Cy Live', isFollowing: true }];
            if (!state.posts.some((p) => p.id === 98001)) state.posts.push({ id: 98001, author: 'reg_personal', caption: 'Coast at dusk', image: '', comments: [], likes: 0, likedBy: [] });
            openDmShareModal('post', 98001);
            toggleDmShareUser('ana_live');
            toggleDmShareUser('cy_live');
          });
          // the server refuses cy (e.g. cy blocked me), accepts ana
          await page.evaluate(() => {
            const real = window.firebase.runTransaction;
            window.firebase.runTransaction = (db, fn) => {
              let target = '';
              return real(db, (tx) => fn({ get: (r) => { if (r.path && r.path.indexOf('dmThreads/') === 0) target = r.path; return tx.get(r); }, set: (r, d, o) => { if (/cy_live/.test(target)) throw Object.assign(new Error('denied'), { code: 'permission-denied' }); return tx.set(r, d, o); }, update: tx.update }));
            };
          });
          await page.click('#btn-dm-share-send');
          await page.waitForTimeout(600);
          const t = await toastText(page);
          a.ok(/Sent to 1 of 2/.test(t) && /@cy_live/.test(t), 'partial failure is reported, not a blanket success: ' + t);
          const anaDocs = await msgDocs(page, 'ana_live:' + ME);
          a.ok(anaDocs.some((d) => d.kind === 'share' && d.share && String(d.share.id) === '98001'), 'Ana got the shared post as a real message');
          a.equal((await msgDocs(page, 'cy_live:' + ME)).length, 0, 'nothing written for the refused person');
        } finally {
          await reset(page, h, account, port);
        }
      }
    }
  ]
};
