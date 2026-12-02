'use strict';

/**
 * COS-70: Direct Messages on a laptop/desktop first looks normal, then flashes
 * into a broken left list (cut-off names, missing avatars/previews) after the
 * message box is focused. The list + chat were wider than the card, and focus()
 * scrolled the overflow container. Phone layout must stay as it was.
 */

const { ALL_ACCOUNT_KEYS } = require('../helpers/harness');

const THREADS = [
  {
    id: 't1',
    user: 'amalfi_dreaming',
    name: 'Amalfi Dreaming',
    avatar: '',
    lastMsg: 'Would love to plan a trip along the coast next month',
    time: '1m',
    unread: 1,
    chat: [{ sender: 'them', text: 'Would love to plan a trip along the coast next month', time: '10:00 AM', timestamp: Date.now() - 60000 }]
  },
  {
    id: 't2',
    user: 'nordic_trails',
    name: 'Nordic Trails',
    avatar: '',
    lastMsg: 'The light on the lake this morning was unreal',
    time: '2h',
    unread: 0,
    chat: [{ sender: 'me', text: 'The light on the lake this morning was unreal', time: '8:00 AM', timestamp: Date.now() - 7200000 }]
  }
];

const MALFORMED = [
  { id: 'bad', user: undefined, name: undefined, lastMsg: null, chat: [] },
  THREADS[0]
];

async function fresh(page, h, account, vp) {
  const port = Number(new URL(page.url()).port);
  await page.setViewportSize(vp || { width: 1280, height: 800 });
  await h.loadApp(page, { port });
  await h.loginAs(page, account);
  return port;
}

async function reset(page, h, account, port) {
  await page.setViewportSize({ width: 390, height: 844 });
  await h.loadApp(page, { port });
  await h.loginAs(page, account);
}

async function seedThreads(page, threads) {
  await page.evaluate((list) => {
    state.messages = JSON.parse(JSON.stringify(list));
    state.activeDmThreadIndex = 0;
  }, threads);
}

function dmLayout() {
  const card = document.querySelector('#modal-messages > div');
  const pane = document.getElementById('dm-sidebar') && document.getElementById('dm-sidebar').parentElement;
  const sidebar = document.getElementById('dm-sidebar');
  const chat = document.getElementById('dm-chat-panel');
  const item = document.querySelector('#dm-thread-list .dm-thread-item');
  const img = item && item.querySelector('img');
  const name = item && item.querySelector('.font-bold');
  const preview = item && item.querySelector('.text-\\[11px\\]');
  const r = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      x: +b.x.toFixed(1),
      y: +b.y.toFixed(1),
      w: +b.width.toFixed(1),
      h: +b.height.toFixed(1),
      right: +b.right.toFixed(1),
      display: cs.display
    };
  };
  const cardR = r(card);
  const sideR = r(sidebar);
  const chatR = r(chat);
  const imgR = r(img);
  const nameR = r(name);
  const visible = (el, box) => {
    if (!el || !box) return false;
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || b.width < 1 || b.height < 1) return false;
    return b.x >= box.x - 1 && b.right <= box.right + 1;
  };
  return {
    vw: window.innerWidth,
    scrollLeft: pane ? pane.scrollLeft : null,
    activeId: document.activeElement && document.activeElement.id,
    card: cardR,
    sidebar: sideR,
    chat: chatR,
    img: imgR,
    name: nameR,
    nameText: name ? name.textContent.trim() : '',
    previewText: preview ? preview.textContent.replace(/\s+/g, ' ').trim() : '',
    listText: (document.getElementById('dm-thread-list') || {}).innerText || '',
    imgClipped: !!(img && card && img.getBoundingClientRect().x < card.getBoundingClientRect().x + 1),
    nameClippedLeft: !!(name && card && name.getBoundingClientRect().x < card.getBoundingClientRect().x + 1),
    sidebarOverflowsLeft: !!(sideR && cardR && sideR.x < cardR.x - 1),
    chatOverflowsRight: !!(chatR && cardR && chatR.right > cardR.right + 2),
    sidebarShown: !!(sideR && sideR.display !== 'none' && sideR.w > 0 && sideR.h > 0),
    chatShown: !!(chatR && chatR.display !== 'none' && chatR.w > 0 && chatR.h > 0),
    imgFullyInCard: !!(img && card && visible(img, card.getBoundingClientRect())),
    nameFullyInCard: !!(name && card && visible(name, card.getBoundingClientRect()))
  };
}

async function shown(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }, sel);
}

module.exports = {
  name: 'Direct Messages desktop flash',
  tests: [
    {
      name: 'Desktop DMs: after the message box is focused, the thread list stays fully visible (no late clip/flash)',
      accounts: ALL_ACCOUNT_KEYS,
      covers: ['el:#modal-messages', 'el:#dm-sidebar', 'el:#dm-chat-panel', 'el:#dm-thread-list', 'el:#dm-input-text', 'el:#btn-open-messages', 'handler:openMessagesModal', 'handler:renderMessages', 'handler:renderActiveChat'],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        const port = await fresh(page, h, account, { width: 1280, height: 800 });
        try {
          await seedThreads(page, THREADS);
          const beforeFocus = await page.evaluate(() => {
            openMessagesModal();
            return (function dmLayout() {
              const card = document.querySelector('#modal-messages > div');
              const pane = document.getElementById('dm-sidebar') && document.getElementById('dm-sidebar').parentElement;
              const sidebar = document.getElementById('dm-sidebar');
              const chat = document.getElementById('dm-chat-panel');
              const item = document.querySelector('#dm-thread-list .dm-thread-item');
              const img = item && item.querySelector('img');
              const name = item && item.querySelector('.font-bold');
              const r = (el) => {
                if (!el) return null;
                const b = el.getBoundingClientRect();
                const cs = getComputedStyle(el);
                return { x: +b.x.toFixed(1), w: +b.width.toFixed(1), right: +b.right.toFixed(1), display: cs.display };
              };
              const cardR = r(card);
              return {
                scrollLeft: pane ? pane.scrollLeft : null,
                sidebarShown: !!(sidebar && getComputedStyle(sidebar).display !== 'none' && sidebar.getBoundingClientRect().width > 0),
                chatShown: !!(chat && getComputedStyle(chat).display !== 'none' && chat.getBoundingClientRect().width > 0),
                imgClipped: !!(img && card && img.getBoundingClientRect().x < card.getBoundingClientRect().x + 1),
                nameClippedLeft: !!(name && card && name.getBoundingClientRect().x < card.getBoundingClientRect().x + 1),
                nameText: name ? name.textContent.trim() : '',
                img: r(img),
                name: r(name)
              };
            })();
          });
          a.ok(beforeFocus.sidebarShown, 'Desktop: thread list is visible as the window opens: ' + JSON.stringify(beforeFocus));
          a.ok(beforeFocus.chatShown, 'Desktop: chat panel is visible next to the list as the window opens');
          a.ok(!beforeFocus.imgClipped && !beforeFocus.nameClippedLeft, 'Desktop: names and avatars are not clipped on first paint: ' + JSON.stringify({ name: beforeFocus.nameText, img: beforeFocus.img, nameBox: beforeFocus.name }));

          // The flash happened ~150ms later, when the composer was focused and the overflow pane scrolled.
          await page.waitForTimeout(250);
          const after = await page.evaluate(dmLayout);
          a.equal(after.scrollLeft, 0, 'Desktop: focusing the message box must not scroll the list sideways (scrollLeft=' + after.scrollLeft + ')');
          a.ok(after.sidebarShown && after.chatShown, 'Desktop: both panes stay visible after focus');
          a.ok(!after.sidebarOverflowsLeft, 'Desktop: the thread list must not overflow the left of the card: ' + JSON.stringify(after));
          a.ok(!after.chatOverflowsRight, 'Desktop: the chat panel must not overflow the right of the card: ' + JSON.stringify({ chat: after.chat, card: after.card }));
          a.ok(!after.imgClipped && after.imgFullyInCard, 'Desktop: thread avatars stay fully visible after focus: ' + JSON.stringify(after.img));
          a.ok(!after.nameClippedLeft && after.nameFullyInCard, 'Desktop: thread names stay fully visible after focus: ' + JSON.stringify({ name: after.name, text: after.nameText }));
          a.ok(after.nameText.indexOf('Amalfi') === 0, 'Desktop: the full start of the name is visible, not a clipped tail: ' + JSON.stringify(after.nameText));
          a.ok(/coast|trip|plan/i.test(after.previewText) || /coast|trip|plan/i.test(after.listText), 'Desktop: the last-message preview stays visible: ' + JSON.stringify(after.previewText));
          a.ok(after.sidebar.w >= 150 && after.chat.w >= 150, 'Desktop: neither pane is squeezed under 150px: ' + JSON.stringify({ side: after.sidebar.w, chat: after.chat.w }));

          // Same check at a 1366 laptop width.
          await page.click('#btn-close-messages').catch(() => {});
          await page.setViewportSize({ width: 1366, height: 768 });
          await page.waitForTimeout(80);
          await seedThreads(page, THREADS);
          await page.click('#btn-open-messages');
          await page.waitForTimeout(300);
          const at1366 = await page.evaluate(dmLayout);
          a.equal(at1366.scrollLeft, 0, '1366: no sideways scroll after focus (scrollLeft=' + at1366.scrollLeft + ')');
          a.ok(!at1366.imgClipped && !at1366.nameClippedLeft && at1366.nameFullyInCard, '1366: names and avatars stay fully visible after focus: ' + JSON.stringify(at1366));
          a.ok(!at1366.chatOverflowsRight, '1366: chat panel stays inside the card');
        } finally {
          await page.evaluate((u) => { try { state.messages = []; localStorage.removeItem('pixly_dms_' + u); } catch (e) {} }, account.username.toLowerCase()).catch(() => {});
          await reset(page, h, account, port);
        }
      }
    },
    {
      name: 'Desktop DMs failure path: empty inbox, malformed threads, and phone width stay stable after open',
      accounts: ALL_ACCOUNT_KEYS,
      covers: ['el:#modal-messages', 'el:#dm-sidebar', 'el:#dm-chat-panel', 'el:#dm-thread-list', 'el:#dm-input-text', 'el:#btn-dm-back-threads', 'handler:openMessagesModal', 'handler:renderMessages', 'handler:handleDmMobileBack', 'handler:openDirectMessageWithUser', 'handler:filterDmThreads'],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        const port = await fresh(page, h, account, { width: 1280, height: 800 });
        try {
          // Empty inbox: open still works; the late focus must not throw or break the modal.
          await page.evaluate(() => { state.messages = []; state.activeDmThreadIndex = 0; });
          const emptyOpen = await page.evaluate(() => {
            try {
              openMessagesModal();
              return { ok: true };
            } catch (e) {
              return { ok: false, error: String(e) };
            }
          });
          a.ok(emptyOpen.ok, 'Empty inbox: openMessagesModal does not throw: ' + JSON.stringify(emptyOpen));
          await page.waitForTimeout(300);
          const empty = await page.evaluate(() => {
            const list = document.getElementById('dm-thread-list');
            const errs = (window.__pixlyTestErrors || []).slice();
            const pane = document.getElementById('dm-sidebar') && document.getElementById('dm-sidebar').parentElement;
            return {
              text: list ? list.innerText.replace(/\s+/g, ' ').trim() : '',
              modalOpen: !!(document.getElementById('modal-messages') && !document.getElementById('modal-messages').classList.contains('hidden')),
              scrollLeft: pane ? pane.scrollLeft : null
            };
          });
          a.ok(empty.modalOpen, 'Empty inbox: modal stays open after the focus timeout');
          a.ok(/no messages yet/i.test(empty.text), 'Empty inbox: empty-state copy is shown: ' + JSON.stringify(empty.text));
          a.equal(empty.scrollLeft, 0, 'Empty inbox: no sideways scroll after focus');

          // Malformed thread records plus one real conversation: render and the late focus must keep the real row readable.
          const badErr = await page.evaluate((list) => {
            try {
              state.messages = JSON.parse(JSON.stringify(list));
              state.activeDmThreadIndex = 0;
              renderMessages();
              try { filterDmThreads('amalfi'); filterDmThreads(''); } catch (e) { return 'filter:' + String(e); }
              return '';
            } catch (e) {
              return String(e);
            }
          }, MALFORMED);
          a.equal(badErr, '', 'Malformed threads: renderMessages / filterDmThreads do not throw: ' + badErr);
          await page.waitForTimeout(250);
          const mixed = await page.evaluate(dmLayout);
          a.ok(mixed.sidebarShown, 'Malformed threads: list still visible');
          a.ok(!mixed.imgClipped && !mixed.nameClippedLeft, 'Malformed threads: the real conversation row is not clipped after focus: ' + JSON.stringify(mixed));
          a.ok(/Amalfi/i.test(mixed.listText), 'Malformed threads: the real name is still in the list: ' + JSON.stringify(mixed.listText));

          // Phone width: list stays full-width and unclipped; the chat panel stays hidden until a row is opened.
          await page.evaluate(() => { try { closeMessagesModal(); } catch (e) {} });
          await page.setViewportSize({ width: 390, height: 844 });
          await page.waitForTimeout(100);
          await seedThreads(page, THREADS);
          await page.click('#btn-open-messages');
          await page.waitForTimeout(300);
          const phone = await page.evaluate(dmLayout);
          a.ok(phone.sidebarShown, 'Phone: thread list visible');
          a.ok(!phone.chatShown, 'Phone: chat panel stays hidden until a thread is opened: ' + JSON.stringify(phone.chat));
          a.ok(!phone.imgClipped && !phone.nameClippedLeft && phone.nameFullyInCard, 'Phone: names and avatars are not clipped: ' + JSON.stringify(phone));
          a.ok(phone.nameText.indexOf('Amalfi') === 0, 'Phone: full name is visible: ' + JSON.stringify(phone.nameText));
          await page.locator('#dm-thread-list .dm-thread-item').first().click();
          await page.waitForTimeout(150);
          a.ok(await shown(page, '#dm-input-text'), 'Phone: opening a row still shows the thread');
          a.ok(!(await shown(page, '#dm-sidebar')), 'Phone: list is hidden while a thread is open');
          await page.evaluate(() => handleDmMobileBack());
          await page.waitForTimeout(80);
          a.ok(await shown(page, '#dm-sidebar'), 'Phone: Back still returns to the list');
          a.ok(!(await shown(page, '#dm-chat-panel')), 'Phone: Back still hides the chat panel');

          // Missing composer: a later open / focus path must not throw. Done last so earlier phone checks still have the input.
          const missingInput = await page.evaluate(() => {
            const input = document.getElementById('dm-input-text');
            if (input && input.parentNode) input.parentNode.removeChild(input);
            try {
              openMessagesModal();
              if (typeof openDirectMessageWithUser === 'function') {
                openDirectMessageWithUser('fresh_creator', 'Fresh Creator', '');
              }
              return { ok: true };
            } catch (e) {
              return { ok: false, error: String(e) };
            }
          });
          a.ok(missingInput.ok, 'Missing #dm-input-text: open paths do not throw: ' + JSON.stringify(missingInput));
          await page.waitForTimeout(250);
        } finally {
          await page.evaluate((u) => { try { state.messages = []; localStorage.removeItem('pixly_dms_' + u); } catch (e) {} }, account.username.toLowerCase()).catch(() => {});
          await reset(page, h, account, port);
        }
      }
    }
  ]
};
