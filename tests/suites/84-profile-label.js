'use strict';

/**
 * Account Info > Tags > "Parody, commentary and fan account" > Profile label (to-do #17).
 *  - Tags is the last Account Info tab on every account; Business History stays Business-only.
 *  - Profile label: None, Parody, Commentary, Fan. Saved to users/{u}.profileLabel only after the write succeeds.
 *  - A plain grey pill (no emoji) next to the name: "Fan account" / "Parody" / "Commentary"; None shows nothing.
 *  - Shown on the profile header, feed posts, feed notes, the Explore post pop-up and the profile Notes tab.
 * Firestore is the in-page mock only, installed around the save tests and removed in finally.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
const TEXT = { fan: 'Fan account', parody: 'Parody', commentary: 'Commentary' };

const COVERS = [
  'el:#btn-ac-info-tab-tags', 'el:#ac-info-panel-tags', 'el:#btn-ac-tags-open-label', 'el:#ac-profile-label-section',
  'el:#ac-profile-label-options', 'el:#btn-ac-profile-label-none', 'el:#btn-ac-profile-label-parody',
  'el:#btn-ac-profile-label-commentary', 'el:#btn-ac-profile-label-fan', 'el:#ac-profile-label-msg',
  'el:#ac-tags-open-label-chevron',
  'el:#profile-label-pill', 'el:#user-profile-label-pill', 'el:#modal-post-author-label', 'el:#ac-info-tab-row',
  'handler:setAccountInfoTab', 'handler:toggleProfileLabelSection', 'handler:saveProfileLabel'
];

async function openTags(page, h) {
  await h.closeOverlays(page);
  await page.evaluate(() => {
    window._profileLabelSectionOpen = false;
    openAccountCenterModal();
    setAccountCenterView('accountInfo');
  });
  await page.waitForTimeout(120);
  await page.click('#btn-ac-info-tab-tags');
  await page.waitForTimeout(80);
}

async function captureToasts(page) {
  await page.evaluate(() => {
    window.__t84 = [];
    if (!window.__t84orig) window.__t84orig = window.showToast;
    const orig = window.__t84orig;
    window.showToast = function (m) { window.__t84.push(String(m || '')); try { return orig && orig.apply(this, arguments); } catch (e) {} };
  });
  return () => page.evaluate(() => (window.__t84 || []).slice());
}

async function restore(page) {
  await page.evaluate(() => {
    if (window.__t84orig) { window.showToast = window.__t84orig; window.__t84orig = null; }
    window._profileLabelSaving = false;
    window._profileLabelSectionOpen = false;
    window.PROFILE_LABEL_SAVE_TIMEOUT_MS = 12000;
    try { PROFILE_LABEL_SAVE_TIMEOUT_MS = 12000; } catch (e) {}
    if (state.currentUser) delete state.currentUser.profileLabel;
    try { closeAccountCenterModal(); } catch (e) {}
    try { closePostDetailModal(); } catch (e) {}
  });
  await page.evaluate(uninstallPixlyMockFirestore).catch(() => {});
}

function choices(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('#ac-profile-label-options .ac-profile-label-opt')).map((b) => ({
    text: b.textContent.trim(), label: b.getAttribute('data-label'), checked: b.getAttribute('aria-checked') === 'true', disabled: b.disabled
  })));
}

function ownPill(page) {
  return page.evaluate(() => {
    const p = document.getElementById('profile-label-pill');
    return { shown: !!(p && !p.classList.contains('hidden') && p.style.display !== 'none'), text: p ? p.textContent : '' };
  });
}

const AUTHORS = ['labeled_fan', 'labeled_comm', 'plain_author', 'junk_label'];

// Other accounts the viewer can see: Fan + green check (approved Business+), Commentary, no label, junk stored value.
async function seedAuthors(page) {
  await page.evaluate((PNG) => {
    const now = Date.now();
    const authors = {
      labeled_fan: { username: 'labeled_fan', fullName: 'Labeled Fan', accountType: 'business', isBusinessPlus: true, businessVerificationStatus: 'approved', isVerified: true, profileLabel: 'fan', avatar: PNG },
      labeled_comm: { username: 'labeled_comm', fullName: 'Labeled Comm', accountType: 'personal', profileLabel: 'commentary', avatar: PNG },
      plain_author: { username: 'plain_author', fullName: 'Plain Author', accountType: 'personal', avatar: PNG },
      junk_label: { username: 'junk_label', fullName: 'Junk Label', accountType: 'personal', profileLabel: 'Fan \u{1F44B}<b>', avatar: PNG }
    };
    window._remoteUserProfilesCache = window._remoteUserProfilesCache || {};
    Object.keys(authors).forEach((u) => { window._remoteUserProfilesCache[u] = Object.assign({}, window._remoteUserProfilesCache[u] || {}, authors[u]); });
    const posts = Object.keys(authors).map((u, i) => ({ id: 984100 + i, author: u, authorName: authors[u].fullName, authorAvatar: PNG, image: PNG, caption: 'Label test ' + u, likes: 0, comments: [], timestamp: now - i * 1000, createdAt: now - i * 1000, time: 'Just now' }));
    window.__p84 = posts.map((p) => p.id);
    posts.forEach((p) => { if (!state.posts.some((x) => String(x.id) === String(p.id))) state.posts.unshift(p); });
    const notes = Object.keys(authors).map((u, i) => ({ id: 984200 + i, author: u, authorName: authors[u].fullName, authorAvatar: PNG, text: 'Note by ' + u, timestamp: now - i * 1000, likes: 0, replies: [] }));
    state.exploreNotes = (state.exploreNotes || []).filter((n) => !String(n.id).startsWith('9842')).concat(notes);
  }, PNG);
}
async function unseedAuthors(page, h) {
  await page.evaluate((AUTHORS) => {
    state.posts = state.posts.filter((p) => !(window.__p84 || []).includes(p.id));
    state.exploreNotes = (state.exploreNotes || []).filter((n) => !String(n.id).startsWith('9842'));
    AUTHORS.forEach((u) => { if (window._remoteUserProfilesCache) delete window._remoteUserProfilesCache[u]; });
    try { closePostDetailModal(); } catch (e) {}
  }, AUTHORS);
  if (h) await h.closeOverlays(page);
}

async function surfacesFor(page, h, username) {
  await h.closeOverlays(page);
  await page.evaluate(() => { renderFeed(); });
  const r = await page.evaluate((u) => {
    const out = {};
    const pid = (window.__p84 || []).find((id) => { const p = state.posts.find((x) => x.id === id); return p && p.author === u; });
    const card = document.querySelector('.post-card[data-post-id="' + pid + '"]');
    const pill = card ? card.querySelector('.profile-label-pill') : null;
    out.feedPost = { found: !!card, pill: pill ? pill.textContent : '' };
    if (pill) {
      const head = pill.parentElement;
      const svg = head.querySelector('svg');
      out.feedPost.hasCheck = !!svg;
      out.feedPost.checkBeforePill = !!(svg && (svg.compareDocumentPosition(pill) & Node.DOCUMENT_POSITION_FOLLOWING));
      out.feedPost.nameBeforePill = !!(head.textContent.indexOf(u) > -1 && head.textContent.indexOf(u) < head.textContent.indexOf(pill.textContent));
    }
    // Feed note: notes reach the newsfeed as Promoted note cards.
    const n = (state.exploreNotes || []).find((x) => x.author === u);
    window._pixlyPromos = window._pixlyPromos || new Map();
    window._pixlyPromos.set('t84', { key: 't84', author: u, kind: 'note', promotionTier: 'feed' });
    const div = document.createElement('div');
    div.innerHTML = promotedNoteCardHtml({ __promoNote: n, __promoKey: 't84' });
    const np = div.querySelector('.profile-label-pill');
    out.feedNote = { found: !!div.querySelector('.promoted-note-card'), pill: np ? np.textContent : '' };
    window._pixlyPromos.delete('t84');
    // Explore post pop-up
    openPostDetailModal(pid);
    const lab = document.getElementById('modal-post-author-label');
    const mp = lab ? lab.querySelector('.profile-label-pill') : null;
    out.popup = { pill: mp ? mp.textContent : '', name: ((document.getElementById('modal-post-author') || {}).textContent || '').trim() };
    try { closePostDetailModal(); } catch (e) {}
    return out;
  }, username);
  await page.evaluate((u) => { viewUserProfile(u); }, username);
  await page.waitForTimeout(250);
  r.profile = await page.evaluate((u) => {
    const p = document.getElementById('user-profile-label-pill');
    const shown = !!(p && !p.classList.contains('hidden') && p.style.display !== 'none');
    const list = document.getElementById('user-profile-notes-list');
    const notes = Array.from(list.querySelectorAll('.profile-label-pill')).map((x) => x.textContent);
    const badge = document.getElementById('user-profile-verified-badge');
    return { header: shown ? p.textContent : '', notes, hasNote: (list.textContent || '').includes('Note by ' + u), headerCheck: !!(badge && !badge.classList.contains('hidden')) };
  }, username);
  return r;
}

module.exports = {
  name: 'Profile label (Tags)',
  tests: [
    {
      name: 'Tags is the last Account Info tab on personal and business; Business History only on business; row fits 360/375/390; option shows the four choices',
      accounts: ['personal', 'business', 'pixlynote'],
      covers: COVERS,
      async run({ page, h, a, account }) {
        const vp = page.viewportSize();
        try {
          for (const w of [360, 375, 390]) {
            await page.setViewportSize({ width: w, height: 760 });
            await openTags(page, h);
            const r = await page.evaluate(() => {
              const row = document.getElementById('ac-info-tab-row');
              const rr = row.getBoundingClientRect();
              const btns = Array.from(row.querySelectorAll('button')).filter((b) => !b.classList.contains('hidden'));
              return {
                labels: btns.map((b) => b.textContent.trim()),
                vw: window.innerWidth, rowRight: rr.right, rowLeft: rr.left, rowOver: row.scrollWidth - row.clientWidth,
                btns: btns.map((b) => { const q = b.getBoundingClientRect(); return { t: b.textContent.trim(), over: b.scrollWidth - b.clientWidth, right: q.right, top: q.top }; }),
                tagsSelected: document.getElementById('btn-ac-info-tab-tags').getAttribute('aria-selected'),
                panel: !document.getElementById('ac-info-panel-tags').classList.contains('hidden'),
                option: document.getElementById('btn-ac-tags-open-label').textContent.trim(),
                sectionHidden: document.getElementById('ac-profile-label-section').classList.contains('hidden'),
                biz: typeof businessHistoryTabAllowed === 'function' ? !!businessHistoryTabAllowed() : (state.currentUser.accountType === 'business')
              };
            });
            const want = r.biz ? ['Details', 'Contact Preferences', 'Profile History', 'Business History', 'Tags'] : ['Details', 'Contact Preferences', 'Profile History', 'Tags'];
            if (account.accountType === 'business') a.ok(r.biz, 'Business account gets Business History');
            if (account.accountType === 'personal' && account.key !== 'pixlynote') a.ok(!r.biz, 'Personal account has no Business History');
            a.equal(JSON.stringify(r.labels), JSON.stringify(want), w + 'px: tabs in order with Tags last');
            a.ok(r.rowLeft >= 0 && r.rowRight <= r.vw + 0.5 && r.rowOver <= 1, w + 'px: tab row inside the screen, no overflow');
            r.btns.forEach((b) => {
              a.ok(b.over <= 1, w + 'px: ' + b.t + ' label not clipped');
              a.ok(b.right <= r.rowRight + 0.5, w + 'px: ' + b.t + ' inside the row');
            });
            a.ok(new Set(r.btns.map((b) => Math.round(b.top))).size === 1, w + 'px: one row of tabs');
            a.ok(r.tagsSelected === 'true' && r.panel, w + 'px: Tags opens its panel');
            a.equal(r.option, 'Parody, commentary and fan account', 'Option title is exact');
            a.ok(r.sectionHidden, 'Profile label choices start closed');
          }
          await page.click('#btn-ac-tags-open-label');
          await page.waitForTimeout(60);
          const c = await choices(page);
          const sec = await page.evaluate(() => {
            const s = document.getElementById('ac-profile-label-section');
            return { hidden: s.classList.contains('hidden'), text: s.textContent.replace(/\s+/g, ' ').trim(), exp: document.getElementById('btn-ac-tags-open-label').getAttribute('aria-expanded') };
          });
          a.ok(!sec.hidden && sec.exp === 'true', 'Selecting the option shows the Profile label section');
          a.ok(sec.text.startsWith('Profile label'), 'Section title "Profile label": ' + sec.text);
          a.equal(JSON.stringify(c.map((x) => x.text)), JSON.stringify(['None', 'Parody', 'Commentary', 'Fan']), 'Exactly None, Parody, Commentary, Fan');
          a.ok(c[0].checked && !c.slice(1).some((x) => x.checked), 'No label yet: None is selected');
          await page.click('#btn-ac-tags-open-label');
          a.ok(await page.evaluate(() => document.getElementById('ac-profile-label-section').classList.contains('hidden')), 'Tapping again closes it');
        } finally {
          if (vp) await page.setViewportSize(vp);
          await restore(page);
        }
      }
    },
    {
      name: 'Success: saving Fan, Parody, Commentary writes users/{u}.profileLabel, then shows the exact pill (no emoji); None removes it',
      accounts: ['personal', 'business'],
      covers: COVERS,
      async run({ page, h, a }) {
        const toasts = await captureToasts(page);
        try {
          await page.evaluate(installPixlyMockFirestore, {});
          const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
          await openTags(page, h);
          await page.click('#btn-ac-tags-open-label');
          for (const k of ['fan', 'parody', 'commentary']) {
            await page.click('#btn-ac-profile-label-' + k);
            await page.waitForTimeout(150);
            const st = await page.evaluate((me) => ({ doc: (window.__pfs.docs['users/' + me] || {}).profileLabel, mine: state.currentUser.profileLabel, msg: document.getElementById('ac-profile-label-msg').textContent }), me);
            const c = await choices(page);
            a.equal(st.doc, k, k + ': written to users/' + me + '.profileLabel');
            a.equal(st.mine, k, k + ': account updated after the write');
            a.ok(c.find((x) => x.label === k).checked && c.filter((x) => x.checked).length === 1, k + ': that choice is selected');
            a.equal(st.msg, 'Saved', k + ': says Saved');
            await page.evaluate(() => { if (typeof renderProfile === 'function') renderProfile(); });
            const pill = await ownPill(page);
            a.ok(pill.shown && pill.text === TEXT[k], k + ': own profile header pill reads "' + TEXT[k] + '": ' + JSON.stringify(pill));
            a.ok(!EMOJI.test(pill.text), k + ': no emoji');
            const html = await page.evaluate((me) => profileLabelPillHtml(me), me);
            a.ok(html.includes('>' + TEXT[k] + '<') && !EMOJI.test(html), k + ': pill text exact, no emoji');
          }
          const msgs = await toasts();
          a.equal(msgs.filter((m) => m === 'Profile label saved').length, 3, 'One saved toast per successful save');
          await page.click('#btn-ac-profile-label-none');
          await page.waitForTimeout(150);
          const none = await page.evaluate((me) => ({ doc: (window.__pfs.docs['users/' + me] || {}).profileLabel, html: profileLabelPillHtml(me) }), me);
          const pill = await ownPill(page);
          a.equal(none.doc, '', 'None writes an empty label');
          a.ok(!pill.shown && none.html === '', 'None removes the pill');
          const writes = await page.evaluate((me) => window.__pfs.writes.filter((w) => w.path === 'users/' + me).map((w) => Object.keys(w.data || {}).join(',')), me);
          a.ok(writes.length === 4 && writes.every((k) => k === 'profileLabel'), 'Each save writes only profileLabel: ' + JSON.stringify(writes));
        } finally {
          await restore(page);
        }
      }
    },
    {
      name: 'Failure: rejected write, timeout or offline: no success, the old label stays, retry works',
      accounts: ['personal', 'business'],
      covers: ['handler:saveProfileLabel', 'el:#ac-profile-label-msg'],
      async run({ page, h, a }) {
        const toasts = await captureToasts(page);
        try {
          await page.evaluate(installPixlyMockFirestore, {});
          const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
          await openTags(page, h);
          await page.click('#btn-ac-tags-open-label');
          await page.click('#btn-ac-profile-label-parody');
          await page.waitForTimeout(150);
          await page.evaluate(() => { window.__pfs.failWrites = true; });
          await page.click('#btn-ac-profile-label-fan');
          await page.waitForTimeout(150);
          let st = await page.evaluate((me) => ({ doc: (window.__pfs.docs['users/' + me] || {}).profileLabel, mine: state.currentUser.profileLabel, msg: document.getElementById('ac-profile-label-msg').textContent, html: profileLabelPillHtml(me) }), me);
          let c = await choices(page);
          let msgs = await toasts();
          a.equal(st.doc, 'parody', 'Store keeps the old label');
          a.equal(st.mine, 'parody', 'Account keeps the old label');
          a.ok(c.find((x) => x.label === 'parody').checked && !c.find((x) => x.label === 'fan').checked, 'UI goes back to the saved choice');
          a.ok(/not saved/i.test(st.msg), 'Says it was not saved: ' + st.msg);
          a.ok(st.html.includes('>Parody<') && !st.html.includes('Fan account'), 'Pill still shows the saved label');
          a.ok(msgs.some((m) => /profile label not saved/i.test(m)) && msgs.filter((m) => m === 'Profile label saved').length === 1, 'No success toast for the failed save: ' + JSON.stringify(msgs));
          a.ok(c.every((x) => !x.disabled), 'Choices usable again');
          await page.evaluate(() => { window.__pfs.failWrites = false; });
          await page.click('#btn-ac-profile-label-fan');
          await page.waitForTimeout(150);
          st = await page.evaluate((me) => ({ doc: (window.__pfs.docs['users/' + me] || {}).profileLabel, mine: state.currentUser.profileLabel }), me);
          a.ok(st.doc === 'fan' && st.mine === 'fan', 'Retry saves');
          await page.evaluate(() => { window.__pfs.failWrites = true; });
          await page.click('#btn-ac-profile-label-none');
          await page.waitForTimeout(150);
          st = await page.evaluate((me) => ({ doc: (window.__pfs.docs['users/' + me] || {}).profileLabel, mine: state.currentUser.profileLabel, html: profileLabelPillHtml(me), msg: document.getElementById('ac-profile-label-msg').textContent }), me);
          a.ok(st.doc === 'fan' && st.mine === 'fan' && st.html.includes('Fan account') && /not saved/i.test(st.msg), 'A failed switch to None keeps Fan and says not saved');
          await page.evaluate(() => { window.__pfs.failWrites = false; });
          // Timeout: the write never answers.
          await page.evaluate(() => { try { PROFILE_LABEL_SAVE_TIMEOUT_MS = 300; } catch (e) {} window.PROFILE_LABEL_SAVE_TIMEOUT_MS = 300; window.__keepSet = window.firebase.setDoc; window.firebase.setDoc = () => new Promise(() => {}); });
          await page.click('#btn-ac-profile-label-commentary');
          await page.waitForTimeout(60);
          const during = await choices(page);
          a.ok(during.every((x) => x.disabled), 'Choices locked while saving');
          await page.waitForTimeout(600);
          st = await page.evaluate(() => ({ mine: state.currentUser.profileLabel, msg: document.getElementById('ac-profile-label-msg').textContent }));
          a.ok(st.mine === 'fan' && /not saved/i.test(st.msg), 'Timeout: not saved, Fan kept: ' + JSON.stringify(st));
          await page.evaluate(() => { window.firebase.setDoc = window.__keepSet; try { PROFILE_LABEL_SAVE_TIMEOUT_MS = 12000; } catch (e) {} window.PROFILE_LABEL_SAVE_TIMEOUT_MS = 12000; });
          // Offline
          await page.evaluate(() => { window.firebaseReady = false; });
          await page.click('#btn-ac-profile-label-parody');
          await page.waitForTimeout(100);
          st = await page.evaluate(() => ({ mine: state.currentUser.profileLabel, msg: document.getElementById('ac-profile-label-msg').textContent }));
          a.ok(st.mine === 'fan' && /not saved/i.test(st.msg), 'Offline: not saved, Fan kept');
          await page.evaluate(() => { window.firebaseReady = true; });
          msgs = await toasts();
          a.equal(msgs.filter((m) => m === 'Profile label saved').length, 2, 'Only the two real saves said saved: ' + JSON.stringify(msgs));
          a.ok(!msgs.some((m) => /saved/i.test(m) && /commentary/i.test(m)), 'Never claims Commentary');
        } finally {
          await restore(page);
        }
      }
    },
    {
      name: 'Unknown or junk stored values show no pill; text never carries markup or emoji',
      accounts: ['personal'],
      covers: ['handler:saveProfileLabel'],
      async run({ page, a }) {
        const r = await page.evaluate(() => {
          window._remoteUserProfilesCache = window._remoteUserProfilesCache || {};
          const vals = ['Fan \u{1F44B}', 'wave', '<img src=x>', 'none', 'NONE', '', null, 42, ' FAN ', 'Parody'];
          const out = vals.map((v) => { window._remoteUserProfilesCache.junk_t84 = { username: 'junk_t84', profileLabel: v }; return profileLabelPillHtml('junk_t84'); });
          delete window._remoteUserProfilesCache.junk_t84;
          return out;
        });
        a.ok(r.slice(0, 8).every((x) => x === ''), 'Unknown values show nothing: ' + JSON.stringify(r.slice(0, 8)));
        a.ok(r[8].includes('>Fan account<') && r[9].includes('>Parody<'), 'Known values in any case/spacing map to the exact text: ' + JSON.stringify(r.slice(8)));
        a.ok(r.every((x) => !EMOJI.test(x) && !/<img/.test(x)), 'No emoji and no markup');
      }
    },
    {
      name: 'Another viewer sees the pill on profile header, feed post, feed note, Explore post pop-up and Notes tab; no label shows none; checks still show',
      accounts: ['personal', 'business'],
      covers: COVERS,
      async run({ page, h, a }) {
        await seedAuthors(page);
        try {
          const fan = await surfacesFor(page, h, 'labeled_fan');
          a.ok(fan.feedPost.found && fan.feedPost.pill === 'Fan account', 'Feed post: "Fan account": ' + JSON.stringify(fan.feedPost));
          a.ok(fan.feedPost.nameBeforePill, 'Feed post: pill after the name');
          a.ok(fan.feedPost.hasCheck && fan.feedPost.checkBeforePill, 'Feed post: the check stays and the pill follows it');
          a.ok(fan.feedNote.found && fan.feedNote.pill === 'Fan account', 'Feed note: "Fan account"');
          a.ok(fan.popup.pill === 'Fan account' && fan.popup.name === 'labeled_fan', 'Explore post pop-up: "Fan account" by the name: ' + JSON.stringify(fan.popup));
          a.equal(fan.profile.header, 'Fan account', 'Profile header: "Fan account"');
          a.ok(fan.profile.headerCheck, 'Profile header: the check still shows');
          a.ok(fan.profile.hasNote && fan.profile.notes.length >= 1 && fan.profile.notes.every((t) => t === 'Fan account'), 'Notes tab: "Fan account": ' + JSON.stringify(fan.profile));
          await unseedAuthors(page, h); await seedAuthors(page);

          const comm = await surfacesFor(page, h, 'labeled_comm');
          a.ok(comm.feedPost.pill === 'Commentary' && comm.feedNote.pill === 'Commentary' && comm.popup.pill === 'Commentary' && comm.profile.header === 'Commentary' && comm.profile.notes.length >= 1 && comm.profile.notes.every((t) => t === 'Commentary'), 'Commentary shows on all five: ' + JSON.stringify(comm));
          await unseedAuthors(page, h); await seedAuthors(page);

          for (const u of ['plain_author', 'junk_label']) {
            const none = await surfacesFor(page, h, u);
            a.ok(none.feedPost.found && none.feedPost.pill === '' && none.feedNote.found && none.feedNote.pill === '' && none.popup.pill === '' && none.profile.header === '' && none.profile.hasNote && none.profile.notes.length === 0, u + ': no pill anywhere: ' + JSON.stringify(none));
            await unseedAuthors(page, h); await seedAuthors(page);
          }
        } finally {
          await unseedAuthors(page, h);
          await restore(page);
        }
      }
    },
    {
      name: 'Owner sees their own label on their feed post and Notes tab after saving',
      accounts: ['business'],
      covers: ['handler:saveProfileLabel', 'el:#profile-label-pill'],
      async run({ page, a }) {
        try {
          await page.evaluate(installPixlyMockFirestore, {});
          const ok = await page.evaluate(() => saveProfileLabel('fan'));
          a.ok(ok === true, 'Saved');
          const r = await page.evaluate(() => {
            const me = state.currentUser.username;
            const now = Date.now();
            state.posts.unshift({ id: 984300, author: me, image: state.currentUser.avatar || '', caption: 'mine', likes: 0, comments: [], timestamp: now, createdAt: now, time: 'Just now' });
            state.notes = state.notes || [];
            state.notes.unshift({ id: 984301, author: me, authorName: state.currentUser.fullName, text: 'my note 84', timestamp: now, likes: 0, replies: [] });
            renderFeed();
            renderNotes();
            const card = document.querySelector('.post-card[data-post-id="984300"] .profile-label-pill');
            const notesPills = Array.from(document.querySelectorAll('#notes-list .profile-label-pill')).map((p) => p.textContent);
            return { feed: card ? card.textContent : '', notesPills };
          });
          a.equal(r.feed, 'Fan account', 'Own feed post shows "Fan account"');
          a.ok(r.notesPills.length >= 1 && r.notesPills.every((t) => t === 'Fan account'), 'Own Notes tab shows "Fan account": ' + JSON.stringify(r.notesPills));
        } finally {
          await page.evaluate(() => {
            state.posts = state.posts.filter((p) => p.id !== 984300);
            state.notes = (state.notes || []).filter((n) => n.id !== 984301);
            try { renderFeed(); renderNotes(); } catch (e) {}
          });
          await restore(page);
        }
      }
    },
    {
      name: 'Stale Fan from a previous account or localStorage is cleared when the cloud user doc has no profileLabel',
      accounts: ['personal'],
      covers: ['handler:applyActiveUserDocData', 'handler:lookupCreatorFlags', 'handler:resetProfileStateForAccountSwitch', 'el:#profile-label-pill'],
      async run({ page, a }) {
        try {
          const r = await page.evaluate(() => {
            const me = normalizeUsername(state.currentUser.username);
            state.currentUser.profileLabel = 'fan';
            window._remoteUserProfilesCache = window._remoteUserProfilesCache || {};
            window._remoteUserProfilesCache[me] = Object.assign({}, window._remoteUserProfilesCache[me] || {}, { username: me, profileLabel: 'fan' });
            try {
              const key = (typeof getAccountStorageKey === 'function') ? getAccountStorageKey('pixlynote_user', me) : ('pixlynote_user_' + me);
              const prev = JSON.parse(localStorage.getItem(key) || '{}') || {};
              localStorage.setItem(key, JSON.stringify(Object.assign({}, prev, { username: me, profileLabel: 'fan' })));
              if (me === 'bradley_hansen') localStorage.setItem('pixlynote_user', JSON.stringify(Object.assign({}, prev, { username: me, profileLabel: 'fan' })));
            } catch (e) {}
            if (typeof renderProfile === 'function') renderProfile();
            const before = {
              mine: state.currentUser.profileLabel,
              flags: lookupCreatorFlags(me).profileLabel,
              pill: (() => { const p = document.getElementById('profile-label-pill'); return { shown: !!(p && !p.classList.contains('hidden') && p.style.display !== 'none'), text: p ? p.textContent : '' }; })()
            };
            if (typeof resetProfileStateForAccountSwitch === 'function') resetProfileStateForAccountSwitch(me);
            state.currentUser.username = me;
            state.isLoggedIn = true;
            window._lastLocalProfileWriteTs = 0;
            window._profileLabelSaving = false;
            // Leftover still on the in-memory user (simulating a pre-fix carry-over) plus a stale cache entry.
            state.currentUser.profileLabel = 'fan';
            window._remoteUserProfilesCache[me] = Object.assign({}, window._remoteUserProfilesCache[me] || {}, { username: me, profileLabel: 'fan' });
            if (typeof applyActiveUserDocData === 'function') {
              applyActiveUserDocData(me, { username: me, fullName: state.currentUser.fullName || me }, false);
            }
            if (typeof renderProfile === 'function') renderProfile();
            const after = {
              mine: state.currentUser.profileLabel,
              flags: lookupCreatorFlags(me).profileLabel,
              pill: (() => { const p = document.getElementById('profile-label-pill'); return { shown: !!(p && !p.classList.contains('hidden') && p.style.display !== 'none'), text: p ? p.textContent : '' }; })()
            };
            return { me, before, after };
          });
          a.equal(r.before.mine, 'fan', 'setup: stale Fan is on the signed-in user');
          a.ok(r.before.pill.shown && r.before.pill.text === 'Fan account', 'setup: own header shows Fan account: ' + JSON.stringify(r.before.pill));
          a.equal(r.after.mine, '', 'cloud doc with no profileLabel clears the signed-in user to None');
          a.ok(!r.after.flags || r.after.flags === '', 'lookupCreatorFlags does not keep stale Fan: ' + JSON.stringify(r.after.flags));
          a.ok(!r.after.pill.shown && !r.after.pill.text, 'own header pill is gone: ' + JSON.stringify(r.after.pill));
        } finally {
          await page.evaluate(() => {
            try {
              const me = normalizeUsername((state.currentUser && state.currentUser.username) || '');
              const key = (typeof getAccountStorageKey === 'function') ? getAccountStorageKey('pixlynote_user', me) : ('pixlynote_user_' + me);
              const raw = localStorage.getItem(key);
              if (raw) {
                const rec = JSON.parse(raw);
                if (rec && rec.profileLabel === 'fan') { delete rec.profileLabel; localStorage.setItem(key, JSON.stringify(rec)); }
              }
              if (me === 'bradley_hansen') {
                const legacy = localStorage.getItem('pixlynote_user');
                if (legacy) {
                  const rec = JSON.parse(legacy);
                  if (rec && rec.profileLabel === 'fan') { delete rec.profileLabel; localStorage.setItem('pixlynote_user', JSON.stringify(rec)); }
                }
              }
            } catch (e) {}
          });
          await restore(page);
        }
      }
    },
    {
      name: 'Account switch: setting Fan on the second account does not put the pill on the first; only the second keeps Fan',
      accounts: ['personal'],
      covers: ['handler:saveProfileLabel', 'handler:performLogin', 'handler:applyActiveUserDocData', 'handler:resetProfileStateForAccountSwitch', 'el:#profile-label-pill'],
      async run({ page, a, account }) {
        const accA = {
          username: account.username,
          fullName: account.fullName || account.username,
          email: account.email || '',
          phone: account.phone || '',
          accountType: account.accountType || 'personal'
        };
        const accB = { username: 'usd_daily_t84', fullName: 'USD Daily T84', email: '', phone: '', accountType: 'personal' };
        const pill = () => page.evaluate(() => {
          const p = document.getElementById('profile-label-pill');
          return { shown: !!(p && !p.classList.contains('hidden') && p.style.display !== 'none' && p.textContent), text: p ? p.textContent : '', mine: state.currentUser && state.currentUser.profileLabel, who: state.currentUser && state.currentUser.username };
        });
        const switchTo = async (acc, doc) => {
          await page.evaluate(({ acc, doc }) => {
            window._lastLocalProfileWriteTs = 0;
            window._profileLabelSaving = false;
            performLogin(acc.username, acc.fullName, acc.email, null, acc.phone, acc.accountType, acc);
            const u = normalizeUsername(acc.username);
            if (typeof applyActiveUserDocData === 'function') applyActiveUserDocData(u, Object.assign({ username: u, fullName: acc.fullName }, doc || {}), false);
            if (typeof renderProfile === 'function') renderProfile();
          }, { acc, doc: doc || {} });
        };
        try {
          await page.evaluate(installPixlyMockFirestore, {
            ['users/' + accA.username]: { username: accA.username, fullName: accA.fullName, accountType: accA.accountType },
            ['users/' + accB.username]: { username: accB.username, fullName: accB.fullName, accountType: accB.accountType }
          });
          await switchTo(accA, {});
          const start = await pill();
          a.ok(!start.shown && !start.mine, 'start on the first account with no label: ' + JSON.stringify(start));

          await switchTo(accB, {});
          const mid = await page.evaluate(() => normalizeUsername(state.currentUser.username));
          a.equal(mid, accB.username, 'switched to the second account');
          const saved = await page.evaluate(() => saveProfileLabel('fan'));
          a.ok(saved === true, 'Fan saved on the second account');
          await page.evaluate((b) => {
            window._lastLocalProfileWriteTs = 0;
            if (typeof applyActiveUserDocData === 'function') {
              applyActiveUserDocData(b, { username: b, fullName: 'USD Daily T84', profileLabel: 'fan' }, false);
            }
            try { if (typeof persistState === 'function') persistState(); } catch (e) {}
            if (typeof renderProfile === 'function') renderProfile();
          }, accB.username);
          const onB = await pill();
          a.ok(onB.shown && onB.text === 'Fan account' && onB.mine === 'fan', 'second account shows Fan account: ' + JSON.stringify(onB));
          const writes = await page.evaluate(({ a, b }) => {
            const users = (window.__pfs.writes || []).filter((w) => String(w.path || '').startsWith('users/'));
            const labelOf = (w) => w && w.data && Object.prototype.hasOwnProperty.call(w.data, 'profileLabel') ? w.data.profileLabel : undefined;
            return {
              aDoc: (window.__pfs.docs['users/' + a] || {}).profileLabel,
              bDoc: (window.__pfs.docs['users/' + b] || {}).profileLabel,
              aLabelWrites: users.filter((w) => w.path === 'users/' + a).map(labelOf).filter((v) => v !== undefined),
              bLabelWrites: users.filter((w) => w.path === 'users/' + b).map(labelOf).filter((v) => v !== undefined)
            };
          }, { a: accA.username, b: accB.username });
          a.ok(writes.aDoc === undefined, 'first account cloud doc was not given a profileLabel: ' + JSON.stringify(writes.aDoc));
          a.equal(writes.bDoc, 'fan', 'second account cloud doc is fan');
          a.ok(!writes.aLabelWrites.length, 'no write set a profileLabel on users/{first}: ' + JSON.stringify(writes.aLabelWrites));
          a.ok(writes.bLabelWrites.includes('fan'), 'saveProfileLabel wrote fan only to users/{second}: ' + JSON.stringify(writes.bLabelWrites));

          // Same sequence as Bradley: set Fan on usd.daily, then switch back to the first account.
          await switchTo(accA, {});
          const back = await pill();
          const flags = await page.evaluate(({ a, b }) => ({
            a: lookupCreatorFlags(a).profileLabel,
            b: lookupCreatorFlags(b).profileLabel,
            who: normalizeUsername(state.currentUser.username),
            aStore: (() => { try { const raw = localStorage.getItem(getAccountStorageKey('pixlynote_user', a)); return raw ? JSON.parse(raw).profileLabel : undefined; } catch (e) { return 'err'; } })(),
            bStore: (() => { try { const raw = localStorage.getItem(getAccountStorageKey('pixlynote_user', b)); return raw ? JSON.parse(raw).profileLabel : undefined; } catch (e) { return 'err'; } })()
          }), { a: accA.username, b: accB.username });
          a.equal(flags.who, accA.username, 'switched back to the first account');
          a.ok(!back.shown && !back.text && !back.mine, 'first account does not show Fan after the switch back: ' + JSON.stringify(back));
          a.ok(!flags.a, 'lookupCreatorFlags(first) is empty');
          a.equal(flags.b, 'fan', 'lookupCreatorFlags(second) is still fan');
          a.ok(!flags.aStore, 'first account localStorage is not Fan: ' + JSON.stringify(flags.aStore));
          a.equal(flags.bStore, 'fan', 'second account localStorage keeps fan');

          await switchTo(accB, { profileLabel: 'fan' });
          const again = await pill();
          a.ok(again.shown && again.text === 'Fan account' && again.mine === 'fan', 'switching back to the second account still shows Fan account: ' + JSON.stringify(again));
        } finally {
          await page.evaluate(({ b }) => {
            try { localStorage.removeItem(getAccountStorageKey('pixlynote_user', b)); } catch (e) {}
            try { localStorage.removeItem('pixly_profile_history_' + b); } catch (e) {}
          }, { b: accB.username });
          await restore(page);
        }
      }
    },
    {
      name: 'Profile History: Show dropdown has Profile label; a successful save is recorded newest first; a failed save records nothing; last 20 kept',
      accounts: ['personal'],
      covers: ['handler:saveProfileLabel', 'el:#ac-history-field', 'el:#btn-ac-info-tab-history'],
      async run({ page, h, a }) {
        const me = await page.evaluate(() => normalizeUsername(state.currentUser.username));
        await page.evaluate((me) => { try { localStorage.removeItem('pixly_profile_history_' + me); } catch (e) {} window._profileHistory = null; }, me);
        try {
          await page.evaluate(installPixlyMockFirestore, {});
          const opts = await page.evaluate(() => {
            if (typeof openAccountCenterModal === 'function') openAccountCenterModal();
            if (typeof setAccountCenterView === 'function') setAccountCenterView('accountInfo');
            if (typeof setAccountInfoTab === 'function') setAccountInfoTab('history');
            const sel = document.getElementById('ac-history-field');
            return Array.from(sel.options).map((o) => [o.value, o.textContent.trim(), o.id || '']);
          });
          const pl = opts.find((o) => o[0] === 'profileLabel');
          a.ok(pl && pl[1] === 'Profile label', 'Show dropdown has a Profile label option: ' + JSON.stringify(opts));
          a.ok(opts.some((o) => o[0] === 'name' && o[1] === 'Name changes'), 'existing options kept');
          a.ok(opts.some((o) => o[0] === 'status' && o[1] === 'Profile status'), 'Profile status kept');

          const empty = await page.evaluate(() => {
            const sel = document.getElementById('ac-history-field');
            sel.value = 'profileLabel';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            const list = document.getElementById('ac-history-list');
            return { text: list.innerText.trim(), rows: list.querySelectorAll('.ac-history-entry').length };
          });
          a.equal(empty.rows, 0, 'no entries yet');
          a.equal(empty.text, 'No changes yet', 'empty state');

          const savedFan = await page.evaluate(() => saveProfileLabel('fan'));
          a.ok(savedFan === true, 'Fan saved');
          const savedParody = await page.evaluate(() => saveProfileLabel('parody'));
          a.ok(savedParody === true, 'Parody saved');

          const okHist = await page.evaluate((me) => {
            if (typeof setAccountInfoTab === 'function') setAccountInfoTab('history');
            const sel = document.getElementById('ac-history-field');
            sel.value = 'profileLabel';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            const rows = Array.from(document.querySelectorAll('#ac-history-list .ac-history-entry')).map((row) => ({
              from: row.querySelector('.ac-history-from').textContent,
              to: row.querySelector('.ac-history-to').textContent,
              at: Number(row.querySelector('.ac-history-at').getAttribute('data-at')),
              when: row.querySelector('.ac-history-at').textContent
            }));
            const doc = window.__pfs.docs['profileHistory/' + me];
            sel.value = 'name';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            const nameRows = document.querySelectorAll('#ac-history-list .ac-history-entry').length;
            return { rows, cloud: doc && doc.fields && doc.fields.profileLabel, nameRows, mine: state.currentUser.profileLabel };
          }, me);
          a.equal(okHist.mine, 'parody', 'label save itself succeeded');
          a.equal(okHist.rows.length, 2, 'two profile label changes listed');
          a.equal(okHist.rows[0].from + '>' + okHist.rows[0].to, 'Fan account>Parody', 'newest first: Fan account to Parody');
          a.equal(okHist.rows[1].from + '>' + okHist.rows[1].to, 'None>Fan account', 'then None to Fan account');
          a.ok(okHist.rows[0].at >= okHist.rows[1].at, 'ordered by time');
          a.ok(/\d{1,2}:\d{2}/.test(okHist.rows[0].when) && /\d{4}/.test(okHist.rows[0].when), 'shows date and time: ' + okHist.rows[0].when);
          a.ok(Array.isArray(okHist.cloud) && okHist.cloud.length === 2, 'saved to the owner-only profileHistory doc');
          a.equal(okHist.nameRows, 0, 'profile label changes do not show under Name changes');

          const beforeFail = okHist.cloud.length;
          await page.evaluate(() => { window.__pfs.failWrites = true; });
          const savedFail = await page.evaluate(() => saveProfileLabel('commentary'));
          a.ok(savedFail === false, 'Commentary save rejected');
          const failed = await page.evaluate((me) => ({
            mine: state.currentUser.profileLabel,
            cloudUsers: (window.__pfs.docs['users/' + me] || {}).profileLabel,
            hist: ((window.__pfs.docs['profileHistory/' + me] || {}).fields || {}).profileLabel,
            local: (typeof getLocalProfileHistory === 'function') ? (getLocalProfileHistory(me).profileLabel || []).length : -1
          }), me);
          a.equal(failed.mine, 'parody', 'failed save keeps the old label');
          a.equal(failed.cloudUsers, 'parody', 'users doc unchanged after failed save');
          a.equal((failed.hist || []).length, beforeFail, 'failed save records nothing in Profile History');
          a.equal(failed.local, beforeFail, 'local history unchanged after failed save');

          const cap = await page.evaluate(() => {
            const changes = [];
            for (let i = 0; i < 25; i++) changes.push({ field: 'profileLabel', from: i % 2 ? 'Fan account' : 'None', to: i % 2 ? 'None' : 'Fan account', at: 1000 + i });
            const merged = mergeProfileHistory({}, changes);
            return { capped: merged.profileLabel.length, newest: merged.profileLabel[0].at };
          });
          a.equal(cap.capped, 20, 'keeps last 20');
          a.equal(cap.newest, 1024, 'newest kept first');
        } finally {
          await page.evaluate((me) => { try { localStorage.removeItem('pixly_profile_history_' + me); } catch (e) {} window._profileHistory = null; }, me);
          await restore(page);
        }
      }
    }
  ]
};
