'use strict';

/**
 * Pixlynote AI (the bottom-bar / desktop / header chat assistant, powered by
 * Gemini via /ai/chat) is only for signed-in users whose saved birthday
 * (users/{u}/birthday/profile, also mirrored on state.currentUser.birthday)
 * says they are 18 or older today. Signed-out, under-18, no-birthday, and
 * failed birthday-doc reads must not see the tab or entry points, must not
 * open the chat (including programmatic / last-tab attempts), and must not
 * call /ai/chat or the personal Gemini fallback. Reuses ageInFullYears from
 * the caption 18+ gate. User-visible text says "Pixlynote AI", not "Pixai".
 */

const nf = require('../helpers/net-fail');
const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

function isoFromToday(yearsAgo, dayOffset) {
  const t = new Date();
  t.setFullYear(t.getFullYear() - yearsAgo);
  if (dayOffset) t.setDate(t.getDate() + dayOffset);
  const y = t.getFullYear();
  const m = String(t.getMonth() + 1).padStart(2, '0');
  const d = String(t.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + d;
}

async function setBirthdayState(page, birthdayIso) {
  await page.evaluate((birthdayIso) => {
    window._pixlyBirthdayDocReadFailed = false;
    if (state.currentUser) {
      if (birthdayIso) state.currentUser.birthday = birthdayIso;
      else if (Object.prototype.hasOwnProperty.call(state.currentUser, 'birthday')) delete state.currentUser.birthday;
    }
    try { localStorage.removeItem('pixai_gemini_key'); } catch (e) {}
    if (typeof updateGeminiCaptionButtonVisibility === 'function') updateGeminiCaptionButtonVisibility();
    else if (typeof updatePixlynoteAiVisibility === 'function') updatePixlynoteAiVisibility();
  }, birthdayIso || '');
}

function entryState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return { present: false, gatedHidden: true, visible: false };
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const gatedHidden = el.classList.contains('hidden') || cs.display === 'none';
      return {
        present: true,
        gatedHidden,
        visible: !gatedHidden && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0
      };
    };
    const modal = document.getElementById('modal-pixai');
    const modalOpen = !!(modal && !modal.classList.contains('hidden') && modal.style.display !== 'none');
    return {
      nav: vis(document.getElementById('nav-btn-pixai')),
      desk: vis(document.getElementById('desk-nav-ai')),
      header: vis(document.getElementById('btn-header-pixai')),
      caption: vis(document.getElementById('btn-caption-gemini')),
      bodyClass: document.body.classList.contains('pixly-ai-18plus'),
      eligible: typeof canUsePixlynoteAi === 'function' ? canUsePixlynoteAi() : null,
      modalOpen,
      activeTab: (window.state && state.activeTab) || ''
    };
  });
}

async function captureAiRequests(page, fn) {
  const chat = await nf.routeWorker(page, '/ai/chat', { status: 200, body: { reply: 'Should not be used' } });
  const caption = await nf.routeWorker(page, '/ai/caption', { status: 200, body: { captions: ['Should not be used'] } });
  const gemini = [];
  const geminiHandler = async (route) => {
    gemini.push({ url: route.request().url(), method: route.request().method() });
    return route.abort('failed');
  };
  await page.route(/generativelanguage\.googleapis\.com/, geminiHandler);
  try {
    await fn();
  } finally {
    await chat.restore();
    await caption.restore();
    await page.unroute(/generativelanguage\.googleapis\.com/, geminiHandler).catch(() => {});
  }
  return { chatCalls: chat.calls.length, captionCalls: caption.calls.length, geminiCalls: gemini.length };
}

async function cleanup(page) {
  await page.evaluate(() => {
    try { if (typeof closePixaiModal === 'function') closePixaiModal(); } catch (e) {}
    const modal = document.getElementById('modal-pixai');
    if (modal) { modal.classList.add('hidden'); modal.style.display = 'none'; }
    window._pixlyBirthdayDocReadFailed = false;
    try {
      if (window.state && window.state.currentUser && Object.prototype.hasOwnProperty.call(window.state.currentUser, 'birthday')) {
        delete window.state.currentUser.birthday;
      }
    } catch (e) {}
    try { if (typeof updateGeminiCaptionButtonVisibility === 'function') updateGeminiCaptionButtonVisibility(); } catch (e) {}
  });
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
}

function leftoverPixaiScan(page) {
  return page.evaluate(() => {
    const hits = [];
    const re = /(^|[^A-Za-z])Pixai([^A-Za-z]|$)/;
    const push = (s, where) => {
      const v = String(s || '').trim();
      if (v && re.test(v)) hits.push(where + ': ' + v.slice(0, 160));
    };
    const modal = document.getElementById('modal-pixai');
    push(modal && (modal.innerText || ''), 'modal text');
    document.querySelectorAll('#modal-pixai [title], #modal-pixai [placeholder], #modal-pixai [aria-label], #nav-btn-pixai, #desk-nav-ai, #btn-header-pixai').forEach((el) => {
      push(el.getAttribute('title'), (el.id || el.tagName) + ' title');
      push(el.getAttribute('placeholder'), (el.id || el.tagName) + ' placeholder');
      push(el.getAttribute('aria-label'), (el.id || el.tagName) + ' aria');
    });
    const seed = (window.state && Array.isArray(state.messages))
      ? state.messages.find((m) => m && m.user === 'pixai')
      : null;
    if (seed) {
      push(seed.name, 'dm seed name');
      push(seed.chat && seed.chat[0] && seed.chat[0].text, 'dm seed text');
    }
    return hits;
  });
}

module.exports = {
  name: 'Pixlynote AI tab and chat are 18+ only and named Pixlynote AI',
  tests: [
    {
      name: '18+ signed-in user sees the AI tab and caption button, and a successful /ai/chat reply appears in the thread',
      accounts: ['personal'],
      covers: ['el:#nav-btn-pixai', 'el:#desk-nav-ai', 'el:#btn-header-pixai', 'el:#btn-caption-gemini', 'el:#btn-pixai-send', 'handler:openPixaiModal', 'handler:handlePixaiSendMessage', 'handler:canUsePixlynoteAi', 'handler:updatePixlynoteAiVisibility'],
      async run({ page, a, h }) {
        try {
          await h.gotoMainTab(page, 'feed');
          await setBirthdayState(page, isoFromToday(18, 0));
          const ui = await entryState(page);
          a.equal(ui.eligible, true, 'canUsePixlynoteAi is true for 18+ today');
          a.equal(ui.bodyClass, true, 'body has pixly-ai-18plus');
          a.equal(ui.nav.visible, true, 'bottom-bar AI tab is visible');
          a.equal(ui.header.visible, true, 'header AI button is visible');
          a.equal(ui.nav.gatedHidden, false, 'bottom-bar AI tab is not gated hidden');

          await page.evaluate(() => { if (typeof openCreatePostModal === 'function') openCreatePostModal(); });
          await page.waitForTimeout(120);
          const cap = await entryState(page);
          a.equal(cap.caption.visible, true, '18+ today: Suggest with Gemini is visible in Create');
          await page.evaluate(() => { if (typeof closeCreatePostModal === 'function') closeCreatePostModal(); });

          await page.click('#nav-btn-pixai');
          await page.waitForTimeout(250);
          a.ok((await entryState(page)).modalOpen, 'clicking the AI tab opens the chat');

          const leftovers = await leftoverPixaiScan(page);
          a.equal(leftovers.length, 0, 'no user-visible "Pixai" leftovers: ' + JSON.stringify(leftovers));
          const brand = await page.evaluate(() => {
            const modal = document.getElementById('modal-pixai');
            const t = modal ? (modal.innerText || '') : '';
            const title = (document.querySelector('#modal-pixai [title*="Close"]') || {}).getAttribute?.('title') || '';
            return { hasName: /Pixlynote AI/.test(t), close: title };
          });
          a.ok(brand.hasName, 'chat UI says Pixlynote AI');
          a.equal(brand.close, 'Close Pixlynote AI', 'close button title is Close Pixlynote AI');

          const before = await page.evaluate(() => document.querySelectorAll('#pixai-messages-container > div').length);
          await nf.setValue(page, 'pixai-chat-input', 'Give me a beach caption');
          await nf.withWorker(page, '/ai/chat', { status: 200, body: { reply: 'Sun, salt, and a quiet tide.' } }, async (r) => {
            await nf.tap(page, 'btn-pixai-send', 800);
            a.equal(r.calls.length, 1, 'one /ai/chat request');
          });
          const ok = await page.evaluate((before) => {
            const kids = Array.from(document.querySelectorAll('#pixai-messages-container > div')).slice(before);
            const last = kids[kids.length - 1];
            return {
              added: kids.length,
              text: last ? (last.textContent || '').trim() : '',
              err: !!(last && last.classList.contains('pixai-error-bubble'))
            };
          }, before);
          a.ok(ok.added >= 2, 'user bubble and reply were added, got ' + ok.added);
          a.ok(!ok.err && /quiet tide/.test(ok.text), 'successful reply is shown: ' + ok.text);
        } finally {
          await cleanup(page);
        }
      }
    },
    {
      name: '17 years and 364 days, no birthday, and signed-out: the AI tab and caption button stay hidden and no /ai/chat, /ai/caption, or Gemini request is made',
      accounts: ['personal', 'signed-out'],
      covers: ['el:#nav-btn-pixai', 'el:#desk-nav-ai', 'el:#btn-header-pixai', 'el:#btn-caption-gemini', 'handler:openPixaiModal', 'handler:handlePixaiSendMessage', 'handler:suggestCaptionsWithGemini', 'handler:canUsePixlynoteAi'],
      async run({ page, a, account, h }) {
        try {
          const isSignedOut = !account || account.key === 'signed-out' || !account.username;
          const cases = isSignedOut
            ? [{ label: 'signed-out', iso: '' }]
            : [
                { label: '17y364d', iso: isoFromToday(18, 1) },
                { label: 'no birthday', iso: '' }
              ];
          for (const c of cases) {
            if (!isSignedOut) {
              await h.gotoMainTab(page, 'feed');
              await setBirthdayState(page, c.iso);
            } else {
              await page.evaluate(() => {
                window._pixlyBirthdayDocReadFailed = false;
                if (typeof updateGeminiCaptionButtonVisibility === 'function') updateGeminiCaptionButtonVisibility();
                else if (typeof updatePixlynoteAiVisibility === 'function') updatePixlynoteAiVisibility();
              });
            }
            const ui = await entryState(page);
            a.equal(ui.eligible, false, c.label + ': canUsePixlynoteAi is false');
            a.equal(ui.bodyClass, false, c.label + ': body does not have pixly-ai-18plus');
            a.equal(ui.nav.visible, false, c.label + ': bottom-bar AI tab is not visible');
            a.equal(ui.header.visible, false, c.label + ': header AI button is not visible');
            a.equal(ui.desk.visible, false, c.label + ': desktop AI nav is not visible');
            a.equal(ui.modalOpen, false, c.label + ': chat is not open');

            const reqs = await captureAiRequests(page, async () => {
              await page.evaluate(async () => {
                try { if (typeof openPixaiModal === 'function') openPixaiModal(); } catch (e) {}
                try { if (typeof openPixaiWithContent === 'function') openPixaiWithContent({ kind: 'post', id: 'x', author: 'a', text: 'hi' }); } catch (e) {}
                try { if (typeof submitPixaiMessage === 'function') submitPixaiMessage(); } catch (e) {}
                try { if (typeof handlePixaiSendMessage === 'function') await handlePixaiSendMessage('Give me a caption'); } catch (e) {}
                try { if (typeof suggestCaptionsWithGemini === 'function') await suggestCaptionsWithGemini(); } catch (e) {}
                const btn = document.getElementById('nav-btn-pixai');
                if (btn) btn.click();
                const desk = document.getElementById('desk-nav-ai');
                if (desk) desk.click();
                const header = document.getElementById('btn-header-pixai');
                if (header) header.click();
              });
              await page.waitForTimeout(250);
            });
            a.equal(reqs.chatCalls, 0, c.label + ': no /ai/chat request, got ' + reqs.chatCalls);
            a.equal(reqs.captionCalls, 0, c.label + ': no /ai/caption request, got ' + reqs.captionCalls);
            a.equal(reqs.geminiCalls, 0, c.label + ': no personal Gemini request, got ' + reqs.geminiCalls);
            a.equal((await entryState(page)).modalOpen, false, c.label + ': direct open attempts did not open the chat');
          }
        } finally {
          await cleanup(page);
        }
      }
    },
    {
      name: 'If the chat is open and the user becomes ineligible (cleared birthday or a failed birthday read), it closes immediately and switches to Feed',
      accounts: ['personal'],
      covers: ['el:#modal-pixai', 'handler:updatePixlynoteAiVisibility', 'handler:closePixaiModal', 'handler:refreshGeminiCaptionAccess'],
      async run({ page, a, h, account }) {
        try {
          await h.gotoMainTab(page, 'explore');
          await setBirthdayState(page, '1990-01-15');
          await page.evaluate(() => { if (typeof openPixaiModal === 'function') openPixaiModal(); });
          await page.waitForTimeout(200);
          a.equal((await entryState(page)).modalOpen, true, 'chat opened for an 18+ user');

          await setBirthdayState(page, '');
          const afterClear = await entryState(page);
          a.equal(afterClear.modalOpen, false, 'clearing the birthday closes the chat immediately');
          a.equal(afterClear.nav.visible, false, 'tab is hidden after birthday is cleared');
          a.equal(afterClear.activeTab, 'feed', 'switches to Feed when the open chat is closed for ineligibility');

          await setBirthdayState(page, '1990-01-15');
          await page.evaluate(() => { if (typeof openPixaiModal === 'function') openPixaiModal(); });
          await page.waitForTimeout(200);
          const reqs = await captureAiRequests(page, async () => {
            await page.evaluate(async () => {
              window._pixlyBirthdayDocReadFailed = true;
              if (typeof updatePixlynoteAiVisibility === 'function') updatePixlynoteAiVisibility();
              try { if (typeof handlePixaiSendMessage === 'function') await handlePixaiSendMessage('hello'); } catch (e) {}
            });
            await page.waitForTimeout(50);
          });
          const afterFail = await entryState(page);
          a.equal(afterFail.eligible, false, 'a failed birthday read is not eligible');
          a.equal(afterFail.modalOpen, false, 'a failed birthday read closes the open chat immediately');
          a.equal(reqs.chatCalls, 0, 'failed read: no /ai/chat request');
          a.equal(reqs.geminiCalls, 0, 'failed read: no personal Gemini request');

          const u = account.username;
          const iso17 = isoFromToday(18, 1);
          await page.evaluate(() => { window._pixlyBirthdayDocReadFailed = false; if (state.currentUser) state.currentUser.birthday = '1990-01-15'; });
          await page.evaluate(installPixlyMockFirestore, { ['users/' + u + '/birthday/profile']: { birthday: iso17 } });
          await setBirthdayState(page, '1990-01-15');
          await page.evaluate(() => { if (typeof openPixaiModal === 'function') openPixaiModal(); });
          await page.waitForTimeout(150);
          await page.evaluate(async () => { if (typeof refreshGeminiCaptionAccess === 'function') await refreshGeminiCaptionAccess(); });
          const afterDoc = await entryState(page);
          a.equal(afterDoc.eligible, false, 'private under-18 birthday doc wins over a stale 18+ state date');
          a.equal(afterDoc.nav.visible, false, 'under-18 birthday doc hides the tab');
          a.equal(afterDoc.modalOpen, false, 'under-18 birthday doc closes the open chat');
        } finally {
          await cleanup(page);
        }
      }
    }
  ]
};
