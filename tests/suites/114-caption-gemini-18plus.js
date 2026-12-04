'use strict';

/**
 * "Suggest with Gemini" caption button is only for signed-in users whose saved
 * birthday (users/{u}/birthday/profile) says they are 18 or older today.
 * Under 18, no birthday, and signed-out users must not see the button, and
 * nothing may send their photo to /ai/caption or the personal Gemini fallback.
 * Client-side gate only; the Worker is unchanged.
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

async function tinyJpeg(page) {
  return page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 8; c.height = 8;
    const g = c.getContext('2d'); g.fillStyle = '#c84'; g.fillRect(0, 0, 8, 8);
    return c.toDataURL('image/jpeg', 0.8);
  });
}

async function openCreateWithImage(page, birthdayIso) {
  const src = await tinyJpeg(page);
  await page.evaluate(({ src, birthdayIso }) => {
    if (state.currentUser) {
      if (birthdayIso) state.currentUser.birthday = birthdayIso;
      else if (Object.prototype.hasOwnProperty.call(state.currentUser, 'birthday')) delete state.currentUser.birthday;
    }
    try { localStorage.removeItem(typeof aiCaptionUsageKey === 'function' ? aiCaptionUsageKey() : 'pixly_ai_caption_usage_guest'); } catch (e) {}
    try { localStorage.removeItem('pixai_gemini_key'); } catch (e) {}
    if (typeof openCreatePostModal === 'function') { try { openCreatePostModal(); } catch (e) {} }
    state.selectedCreateImage = src;
    const inp = document.getElementById('create-caption-input'); if (inp) inp.value = '';
    if (typeof updateGeminiCaptionButtonVisibility === 'function') updateGeminiCaptionButtonVisibility();
  }, { src, birthdayIso: birthdayIso || '' });
}

function buttonState(page) {
  return page.evaluate(() => {
    const btn = document.getElementById('btn-caption-gemini');
    if (!btn) return { present: false, gatedHidden: true, visible: false };
    const cs = getComputedStyle(btn);
    const gatedHidden = btn.classList.contains('hidden');
    return {
      present: true,
      gatedHidden,
      visible: !gatedHidden && cs.display !== 'none' && cs.visibility !== 'hidden',
      text: (btn.textContent || '').trim(),
      eligible: typeof canUseGeminiCaption === 'function' ? canUseGeminiCaption() : null
    };
  });
}

async function captureCaptionRequests(page, fn) {
  const caption = await nf.routeWorker(page, '/ai/caption', { status: 200, body: { captions: ['Should not be used'] } });
  const gemini = [];
  const geminiHandler = async (route) => {
    gemini.push({ url: route.request().url(), method: route.request().method() });
    return route.abort('failed');
  };
  await page.route(/generativelanguage\.googleapis\.com/, geminiHandler);
  try {
    await fn({ caption, gemini });
  } finally {
    await caption.restore();
    await page.unroute(/generativelanguage\.googleapis\.com/, geminiHandler).catch(() => {});
  }
  return { captionCalls: caption.calls.length, geminiCalls: gemini.length };
}

async function cleanupCreate(page) {
  await page.evaluate(() => {
    try { if (typeof closeCreatePostModal === 'function') closeCreatePostModal(); } catch (e) {}
    try { if (window.state && window.state.currentUser && Object.prototype.hasOwnProperty.call(window.state.currentUser, 'birthday')) delete window.state.currentUser.birthday; } catch (e) {}
    try { if (typeof updateGeminiCaptionButtonVisibility === 'function') updateGeminiCaptionButtonVisibility(); } catch (e) {}
  });
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
}

module.exports = {
  name: 'Suggest with Gemini caption button is 18+ only',
  tests: [
    {
      name: 'Age helper: 18 today and older are eligible; 17 years 364 days, under 18, missing, and invalid dates are not',
      accounts: ['personal'],
      covers: ['handler:ageInFullYears', 'handler:canUseGeminiCaption'],
      async run({ page, a }) {
        const out = await page.evaluate(() => {
          const t = new Date(2026, 11, 4); // Dec 4, 2026 local
          return {
            exactly18: ageInFullYears('2008-12-04', t),
            older: ageInFullYears('1990-01-15', t),
            y17d364: ageInFullYears('2008-12-05', t),
            seventeen: ageInFullYears('2009-12-04', t),
            missing: ageInFullYears('', t),
            invalid: ageInFullYears('not-a-date', t)
          };
        });
        a.equal(out.exactly18, 18, 'exactly 18 today is 18');
        a.ok(out.older >= 18, '1990-01-15 is 18+');
        a.equal(out.y17d364, 17, 'birthday tomorrow is still 17');
        a.equal(out.seventeen, 17, '18th birthday next year is 17');
        a.equal(out.missing, null, 'missing birthday is null');
        a.equal(out.invalid, null, 'invalid birthday is null');
      }
    },
    {
      name: '18+ signed-in user sees Suggest with Gemini and a successful /ai/caption reply fills a chip they can tap',
      accounts: ['personal'],
      covers: ['el:#btn-caption-gemini', 'handler:suggestCaptionsWithGemini', 'handler:updateGeminiCaptionButtonVisibility', 'handler:canUseGeminiCaption'],
      async run({ page, a }) {
        try {
          const iso18 = isoFromToday(18, 0);
          await openCreateWithImage(page, iso18);
          const ui = await buttonState(page);
          a.equal(ui.present, true, 'button is in the DOM');
          a.equal(ui.gatedHidden, false, '18+ today: button is not gated hidden');
          a.equal(ui.visible, true, '18+ today: button is visible in the open Create modal');
          a.ok(/Suggest with Gemini/.test(ui.text), 'label is Suggest with Gemini: ' + ui.text);
          a.equal(ui.eligible, true, 'canUseGeminiCaption is true');

          await nf.withWorker(page, '/ai/caption', { status: 200, body: { captions: ['Golden hour on the pier #sunset #pier'] } }, async (r) => {
            await nf.tap(page, 'btn-caption-gemini', 900);
            a.equal(r.calls.length, 1, 'one /ai/caption request');
            const body = r.calls[0] && r.calls[0].body;
            a.ok(body && typeof body.imageBase64 === 'string' && body.imageBase64.length > 0, 'request includes the photo');
          });
          const ok = await page.evaluate(() => ({
            chips: Array.from(document.querySelectorAll('#create-caption-ai-chips button')).map((b) => b.textContent.trim()),
            status: ((document.getElementById('create-caption-ai-status') || {}).textContent || '').trim()
          }));
          a.ok(ok.chips.length === 1 && /tap one/i.test(ok.status), 'a real reply shows the suggestion chip: ' + ok.status);
          await page.evaluate(() => { const b = document.querySelector('#create-caption-ai-chips button'); if (b) b.click(); });
          const caption = await page.evaluate(() => ((document.getElementById('create-caption-input') || {}).value || ''));
          a.equal(caption, 'Golden hour on the pier #sunset #pier', 'tapping the chip fills the caption');
        } finally {
          await cleanupCreate(page);
        }
      }
    },
    {
      name: '17 years and 364 days, no birthday, and signed-out: the button stays hidden and no /ai/caption or Gemini request is made',
      accounts: ['personal', 'signed-out'],
      covers: ['el:#btn-caption-gemini', 'handler:suggestCaptionsWithGemini', 'handler:refreshGeminiCaptionAccess'],
      async run({ page, a, account }) {
        try {
          const isSignedOut = !account || account.key === 'signed-out' || !account.username;
          const cases = isSignedOut
            ? [{ label: 'signed-out', iso: '' }]
            : [
                { label: '17y364d', iso: isoFromToday(18, 1) },
                { label: 'no birthday', iso: '' }
              ];
          for (const c of cases) {
            await openCreateWithImage(page, c.iso);
            const ui = await buttonState(page);
            a.equal(ui.present, true, c.label + ': button is still in the DOM');
            a.equal(ui.gatedHidden, true, c.label + ': button has the hidden gate class');
            a.equal(ui.visible, false, c.label + ': button is not visible');
            a.equal(ui.eligible, false, c.label + ': canUseGeminiCaption is false');
            const reqs = await captureCaptionRequests(page, async () => {
              await page.evaluate(async () => {
                if (typeof suggestCaptionsWithGemini === 'function') {
                  try { await suggestCaptionsWithGemini(); } catch (e) {}
                }
                const btn = document.getElementById('btn-caption-gemini');
                if (btn) btn.click();
              });
              await page.waitForTimeout(250);
            });
            a.equal(reqs.captionCalls, 0, c.label + ': no /ai/caption request, got ' + reqs.captionCalls);
            a.equal(reqs.geminiCalls, 0, c.label + ': no personal Gemini request, got ' + reqs.geminiCalls);
            const status = await page.evaluate(() => ((document.getElementById('create-caption-ai-status') || {}).textContent || '').trim());
            a.equal(status, '', c.label + ': no AI status was shown');
          }
        } finally {
          await cleanupCreate(page);
        }
      }
    },
    {
      name: 'The private birthday doc is what counts: a saved 18+ date shows the button, a saved under-18 date hides it even if state had an older date',
      accounts: ['personal'],
      covers: ['handler:refreshGeminiCaptionAccess', 'el:#btn-caption-gemini'],
      async run({ page, a, account }) {
        const u = account.username;
        const iso18 = isoFromToday(25, 0);
        const iso17 = isoFromToday(18, 1);
        try {
          await page.evaluate(installPixlyMockFirestore, { ['users/' + u + '/birthday/profile']: { birthday: iso18 } });
          await page.evaluate(() => {
            if (state.currentUser && Object.prototype.hasOwnProperty.call(state.currentUser, 'birthday')) delete state.currentUser.birthday;
          });
          const src = await tinyJpeg(page);
          await page.evaluate((src) => {
            state.selectedCreateImage = src;
            if (typeof openCreatePostModal === 'function') openCreatePostModal();
          }, src);
          await page.waitForFunction(() => !!(state.currentUser && state.currentUser.birthday), null, { timeout: 4000 });
          const shown = await buttonState(page);
          a.equal(shown.gatedHidden, false, 'birthday doc 18+: button is shown');
          a.equal(shown.eligible, true, 'birthday doc 18+: eligible');

          await page.evaluate((iso17) => {
            if (window.__pfs && state.currentUser) {
              window.__pfs.docs['users/' + state.currentUser.username + '/birthday/profile'] = { birthday: iso17 };
            }
            // Stale in-memory date must not win over the saved doc.
            if (state.currentUser) state.currentUser.birthday = '1990-01-15';
          }, iso17);
          await page.evaluate(async () => { if (typeof refreshGeminiCaptionAccess === 'function') await refreshGeminiCaptionAccess(); });
          const hidden = await buttonState(page);
          a.equal(hidden.gatedHidden, true, 'birthday doc under 18: button is hidden even if state had 1990-01-15');
          a.equal(hidden.eligible, false, 'birthday doc under 18: not eligible');
          const reqs = await captureCaptionRequests(page, async () => {
            await page.evaluate(async () => { try { await suggestCaptionsWithGemini(); } catch (e) {} });
            await page.waitForTimeout(200);
          });
          a.equal(reqs.captionCalls, 0, 'under-18 doc: no /ai/caption request');
          a.equal(reqs.geminiCalls, 0, 'under-18 doc: no personal Gemini request');
        } finally {
          await cleanupCreate(page);
        }
      }
    }
  ]
};
