'use strict';

/**
 * Optional private birthday and gender in Account Info (preview, COS-91).
 * Stored at users/{u}/birthday/profile and users/{u}/gender/profile. Mock Firestore only; never production.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

const TEXT = (page, sel) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '';
}, sel);

const mockDoc = (page, p) => page.evaluate((p) => JSON.parse(JSON.stringify((window.__pfs && window.__pfs.docs[p]) || null)), p);

async function waitFor(page, fn, arg, ms) {
  try { await page.waitForFunction(fn, arg, { timeout: ms || 8000 }); return true; } catch (e) { return false; }
}

async function openAccountInfo(page) {
  await page.evaluate(() => {
    if (typeof openAccountCenterModal === 'function') openAccountCenterModal();
    if (typeof setAccountCenterView === 'function') setAccountCenterView('accountInfo');
    if (typeof setAccountInfoTab === 'function') setAccountInfoTab('details');
  });
  await page.waitForSelector('#ac-info-birthday-block', { timeout: 4000 });
  await waitFor(page, () => {
    const b = document.getElementById('ac-info-birthday-block');
    return !!(b && !b.classList.contains('hidden'));
  }, null, 4000);
}

async function prep(page, account, seed) {
  await page.evaluate(installPixlyMockFirestore, seed || {});
  await page.evaluate(() => {
    window.__t112toasts = [];
    if (!window.__t112origToast) window.__t112origToast = window.showToast;
    const orig = window.__t112origToast;
    window.showToast = function (m) { window.__t112toasts.push(String(m || '')); try { return orig.apply(this, arguments); } catch (e) {} };
    try { showToast = window.showToast; } catch (e) {}
  });
}

async function cleanup(page, h, account) {
  await page.evaluate((u) => {
    try { if (typeof closeAccountCenterModal === 'function') closeAccountCenterModal(); } catch (e) {}
    try {
      if (window.__t112origToast) {
        window.showToast = window.__t112origToast;
        try { showToast = window.__t112origToast; } catch (e) {}
      }
    } catch (e) {}
    try {
      if (window.state && window.state.currentUser && Object.prototype.hasOwnProperty.call(window.state.currentUser, 'birthday')) {
        delete window.state.currentUser.birthday;
      }
    } catch (e) {}
    try { document.body.classList.remove('privileged-read-only', 'priv-owner-preview'); } catch (e) {}
    try { if (window.state) { window.state.privilegedReadOnly = false; window.state.privilegedOwnerPreview = false; } } catch (e) {}
  }, account && account.username);
  await page.evaluate(uninstallPixlyMockFirestore);
  if (h && h.loginAs && account) { try { await h.loginAs(page, account); await h.installAppStubs(page); } catch (e) {} }
}

function toasts(page) {
  return page.evaluate(() => (window.__t112toasts || []).slice());
}

async function refuse(page, re, methods) {
  await page.evaluate(({ re, methods }) => {
    const fb = window.firebase;
    const rx = new RegExp(re);
    (methods || ['setDoc', 'deleteDoc']).forEach((m) => {
      const orig = fb[m];
      fb[m] = function (r) {
        if (r && rx.test(String(r.path || ''))) {
          const e = new Error('Missing or insufficient permissions.');
          e.code = 'permission-denied';
          return Promise.reject(e);
        }
        return orig.apply(this, arguments);
      };
    });
  }, { re, methods: methods || ['setDoc', 'deleteDoc'] });
}

async function pickDate(page, month, day, year) {
  await page.evaluate(({ month, day, year }) => {
    const m = document.getElementById('ac-info-birthday-month');
    const d = document.getElementById('ac-info-birthday-day');
    const y = document.getElementById('ac-info-birthday-year');
    if (m) m.value = String(month);
    if (d) d.value = String(day);
    if (y) y.value = String(year);
  }, { month, day, year });
}

module.exports = {
  name: 'Optional birthday, gender, and pronouns in Account Info',
  tests: [
    {
      name: 'Birthday and gender stay private; pronouns can be saved and show next to the profile name when public',
      accounts: ['personal'],
      covers: [
        'el:#ac-info-birthday-block', 'el:#ac-info-birthday-value', 'el:#ac-info-birthday-editor',
        'el:#ac-info-birthday-month', 'el:#ac-info-birthday-day', 'el:#ac-info-birthday-year',
        'el:#ac-info-birthday-error', 'el:#ac-info-birthday-note',
        'el:#btn-ac-info-birthday-save', 'el:#btn-ac-info-birthday-clear',
        'handler:loadAccountInfoBirthday', 'handler:saveAccountInfoBirthday', 'handler:clearAccountInfoBirthday',
        'handler:renderAccountInfoBirthday', 'handler:validateBirthdayParts', 'handler:formatBirthdayDisplay',
        'el:#ac-info-gender-block', 'el:#ac-info-gender-value', 'el:#ac-info-gender-editor',
        'el:#ac-info-gender-select', 'el:#ac-info-gender-error', 'el:#ac-info-gender-note',
        'el:#btn-ac-info-gender-save', 'el:#btn-ac-info-gender-clear',
        'handler:loadAccountInfoGender', 'handler:saveAccountInfoGender', 'handler:clearAccountInfoGender',
        'handler:renderAccountInfoGender', 'handler:validateGenderValue', 'handler:formatGenderDisplay',
        'el:#ac-info-pronouns-block', 'el:#ac-info-pronouns-value', 'el:#ac-info-pronouns-editor',
        'el:#ac-info-pronouns-select', 'el:#ac-info-pronouns-error', 'el:#ac-info-pronouns-note',
        'el:#btn-ac-info-pronouns-save', 'el:#btn-ac-info-pronouns-clear', 'el:#profile-pronouns',
        'handler:loadAccountInfoPronouns', 'handler:saveAccountInfoPronouns', 'handler:clearAccountInfoPronouns',
        'handler:renderAccountInfoPronouns', 'handler:validatePronounsValue', 'handler:paintProfilePronouns',
        'handler:visiblePronounsText'
      ],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        const u = account.username;
        const bdayPath = 'users/' + u + '/birthday/profile';
        try {
          await prep(page, account, {});
          await openAccountInfo(page);
          const value0 = await TEXT(page, '#ac-info-birthday-value');
          a.equal(value0, 'Not set', 'default display is Not set: ' + value0);
          const note = await TEXT(page, '#ac-info-birthday-note');
          a.ok(/only you can see this/i.test(note), 'privacy note is visible: ' + note);
          a.equal(await mockDoc(page, bdayPath), null, 'no birthday doc until saved');

          const invalid = await page.evaluate(() => {
            const out = {};
            out.empty = validateBirthdayParts('', '', '');
            out.feb31 = validateBirthdayParts(2, 31, 2000);
            out.future = validateBirthdayParts(12, 31, 2099);
            out.old = validateBirthdayParts(1, 1, 1899);
            out.ok = validateBirthdayParts(1, 15, 1990);
            out.under13 = validateBirthdayParts(6, 1, (new Date()).getFullYear() - 8);
            out.fmt = formatBirthdayDisplay('1990-01-15');
            return out;
          });
          a.equal(invalid.empty.ok, false, 'empty date is rejected');
          a.equal(invalid.feb31.ok, false, 'Feb 31 is rejected');
          a.equal(invalid.future.ok, false, 'future date is rejected');
          a.equal(invalid.old.ok, false, 'year before 1900 is rejected');
          a.equal(invalid.ok.ok, true, 'real date is accepted');
          a.equal(invalid.ok.iso, '1990-01-15', 'iso format');
          a.equal(invalid.under13.ok, true, 'under-13 date is still accepted (no invented gate)');
          a.equal(invalid.fmt, 'January 15, 1990', 'display format');

          await pickDate(page, 2, 31, 2000);
          await page.click('#btn-ac-info-birthday-save');
          await waitFor(page, () => {
            const el = document.getElementById('ac-info-birthday-error');
            return el && !el.classList.contains('hidden') && /real birthday/i.test(el.textContent || '');
          });
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'Not set', 'invalid date does not change Not set');
          a.equal(await mockDoc(page, bdayPath), null, 'invalid date is not written');

          await pickDate(page, 1, 15, 1990);
          await page.click('#btn-ac-info-birthday-save');
          await waitFor(page, () => (document.getElementById('ac-info-birthday-value') || {}).textContent === 'January 15, 1990');
          const saved = await mockDoc(page, bdayPath);
          a.ok(saved && saved.birthday === '1990-01-15', 'saved to birthday/profile: ' + JSON.stringify(saved));
          a.ok(!(await mockDoc(page, 'users/' + u)) || (await mockDoc(page, 'users/' + u)).birthday === undefined, 'not written on the public user doc');
          a.ok(!(await mockDoc(page, 'users/' + u + '/private/account')) || (await mockDoc(page, 'users/' + u + '/private/account')).birthday === undefined, 'not written on private/account');
          const savedToasts = await toasts(page);
          a.ok(savedToasts.some((t) => /birthday saved/i.test(t)), 'success toast after save: ' + savedToasts.join(' | '));

          await page.evaluate(() => {
            if (state.currentUser) delete state.currentUser.birthday;
            const el = document.getElementById('ac-info-birthday-value');
            if (el) el.textContent = 'Not set';
          });
          await page.evaluate(() => loadAccountInfoBirthday());
          await waitFor(page, () => (document.getElementById('ac-info-birthday-value') || {}).textContent === 'January 15, 1990');
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'January 15, 1990', 'reload reads the saved birthday');

          const leak = await page.evaluate(() => {
            const dirty = Object.assign({}, state.currentUser, { birthday: '1990-01-15', birthDate: '1990-01-15' });
            const pub = publicSafeUserFields(dirty);
            if (typeof closeAccountCenterModal === 'function') closeAccountCenterModal();
            const profile = ((document.getElementById('tab-profile') || {}).innerText || '');
            return { pubHas: Object.prototype.hasOwnProperty.call(pub, 'birthday') || Object.prototype.hasOwnProperty.call(pub, 'birthDate'), pub, profile };
          });
          a.equal(leak.pubHas, false, 'publicSafeUserFields omits birthday');
          a.ok(!/January 15, 1990/.test(leak.profile), 'profile tab does not show the birthday');
          a.ok(!/Birthday/.test(leak.profile), 'profile tab has no Birthday label: ' + leak.profile.slice(0, 200));

          await openAccountInfo(page);
          await waitFor(page, () => (document.getElementById('ac-info-birthday-value') || {}).textContent === 'January 15, 1990');
          await page.click('#btn-ac-info-birthday-clear');
          await waitFor(page, () => (document.getElementById('ac-info-birthday-value') || {}).textContent === 'Not set');
          a.equal(await mockDoc(page, bdayPath), null, 'clear deletes the birthday doc');
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'Not set', 'display returns to Not set after clear');
          const clearToasts = await toasts(page);
          a.ok(clearToasts.some((t) => /birthday cleared/i.test(t)), 'success toast after clear');

          await page.evaluate(() => { if (state.currentUser) delete state.currentUser.birthday; });
          await page.evaluate(() => loadAccountInfoBirthday());
          await waitFor(page, () => (document.getElementById('ac-info-birthday-value') || {}).textContent === 'Not set');
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'Not set', 'reload after clear stays Not set');

          const gPath = 'users/' + u + '/gender/profile';
          a.equal(await TEXT(page, '#ac-info-gender-value'), 'Not set', 'gender defaults to Not set');
          const gNote = await TEXT(page, '#ac-info-gender-note');
          a.ok(/only you can see this/i.test(gNote), 'gender privacy note is visible: ' + gNote);
          const gInvalid = await page.evaluate(() => {
            return {
              empty: validateGenderValue(''),
              bad: validateGenderValue('other'),
              male: validateGenderValue('male'),
              pnts: validateGenderValue('prefer_not_to_say'),
              fmt: formatGenderDisplay('prefer_not_to_say')
            };
          });
          a.equal(gInvalid.empty.ok, false, 'empty gender is rejected');
          a.equal(gInvalid.bad.ok, false, 'unknown gender is rejected');
          a.equal(gInvalid.male.ok, true, 'Male is accepted');
          a.equal(gInvalid.pnts.ok, true, 'Prefer not to say is accepted');
          a.equal(gInvalid.fmt, 'Prefer not to say', 'gender display format');

          await page.evaluate(() => { const s = document.getElementById('ac-info-gender-select'); if (s) s.value = ''; });
          await page.click('#btn-ac-info-gender-save');
          await waitFor(page, () => {
            const el = document.getElementById('ac-info-gender-error');
            return el && !el.classList.contains('hidden') && /pick male, female, or prefer not to say/i.test(el.textContent || '');
          });
          a.equal(await TEXT(page, '#ac-info-gender-value'), 'Not set', 'empty gender save leaves Not set');
          a.equal(await mockDoc(page, gPath), null, 'empty gender is not written');

          await page.evaluate(() => { const s = document.getElementById('ac-info-gender-select'); if (s) s.value = 'female'; });
          await page.click('#btn-ac-info-gender-save');
          await waitFor(page, () => (document.getElementById('ac-info-gender-value') || {}).textContent === 'Female');
          const gSaved = await mockDoc(page, gPath);
          a.ok(gSaved && gSaved.gender === 'female', 'saved to gender/profile: ' + JSON.stringify(gSaved));
          a.ok(!(await mockDoc(page, 'users/' + u)) || (await mockDoc(page, 'users/' + u)).gender === undefined, 'gender not written on the public user doc');
          a.ok(!(await mockDoc(page, 'users/' + u + '/private/account')) || (await mockDoc(page, 'users/' + u + '/private/account')).gender === undefined, 'gender not written on private/account');

          await page.evaluate(() => {
            if (state.currentUser) delete state.currentUser.gender;
            const el = document.getElementById('ac-info-gender-value');
            if (el) el.textContent = 'Not set';
          });
          await page.evaluate(() => loadAccountInfoGender());
          await waitFor(page, () => (document.getElementById('ac-info-gender-value') || {}).textContent === 'Female');
          a.equal(await TEXT(page, '#ac-info-gender-value'), 'Female', 'reload reads the saved gender');

          const gLeak = await page.evaluate(() => {
            const dirty = Object.assign({}, state.currentUser, { gender: 'female' });
            const pub = publicSafeUserFields(dirty);
            if (typeof closeAccountCenterModal === 'function') closeAccountCenterModal();
            const profile = ((document.getElementById('tab-profile') || {}).innerText || '');
            return { pubHas: Object.prototype.hasOwnProperty.call(pub, 'gender'), profile };
          });
          a.equal(gLeak.pubHas, false, 'publicSafeUserFields omits gender');
          a.ok(!/\bFemale\b/.test(gLeak.profile) && !/Gender/.test(gLeak.profile), 'profile tab does not show gender');

          await openAccountInfo(page);
          await waitFor(page, () => (document.getElementById('ac-info-gender-value') || {}).textContent === 'Female');
          await page.click('#btn-ac-info-gender-clear');
          await waitFor(page, () => (document.getElementById('ac-info-gender-value') || {}).textContent === 'Not set');
          a.equal(await mockDoc(page, gPath), null, 'clear deletes the gender doc');
          await page.evaluate(() => { if (state.currentUser) delete state.currentUser.gender; });
          await page.evaluate(() => loadAccountInfoGender());
          await waitFor(page, () => (document.getElementById('ac-info-gender-value') || {}).textContent === 'Not set');
          a.equal(await TEXT(page, '#ac-info-gender-value'), 'Not set', 'reload after gender clear stays Not set');

          const pubPath = 'users/' + u;
          a.equal(await TEXT(page, '#ac-info-pronouns-value'), 'Not set', 'pronouns default to Not set');
          const pNote = await TEXT(page, '#ac-info-pronouns-note');
          a.ok(/shown next to your name/i.test(pNote), 'pronouns note mentions the public profile: ' + pNote);
          const pInvalid = await page.evaluate(() => ({
            empty: validatePronounsValue(''),
            bad: validatePronounsValue('xe/xem'),
            he: validatePronounsValue('he/him'),
            pnts: validatePronounsValue('prefer_not_to_say'),
            visibleHe: visiblePronounsText('he/him'),
            visiblePnts: visiblePronounsText('prefer_not_to_say'),
            visibleEmpty: visiblePronounsText('')
          }));
          a.equal(pInvalid.empty.ok, false, 'empty pronouns are rejected');
          a.equal(pInvalid.bad.ok, false, 'unknown pronouns are rejected');
          a.equal(pInvalid.he.ok, true, 'he/him is accepted');
          a.equal(pInvalid.pnts.ok, true, 'Prefer not to say is accepted');
          a.equal(pInvalid.visibleHe, 'he/him', 'he/him is visible on the profile');
          a.equal(pInvalid.visiblePnts, '', 'Prefer not to say is not visible on the profile');
          a.equal(pInvalid.visibleEmpty, '', 'Not set is not visible on the profile');

          await page.evaluate(() => { const s = document.getElementById('ac-info-pronouns-select'); if (s) s.value = ''; });
          await page.click('#btn-ac-info-pronouns-save');
          await waitFor(page, () => {
            const el = document.getElementById('ac-info-pronouns-error');
            return el && !el.classList.contains('hidden') && /pick he\/him/i.test(el.textContent || '');
          });
          a.equal(await TEXT(page, '#ac-info-pronouns-value'), 'Not set', 'empty pronouns save leaves Not set');

          await page.evaluate(() => { const s = document.getElementById('ac-info-pronouns-select'); if (s) s.value = 'he/him'; });
          await page.click('#btn-ac-info-pronouns-save');
          await waitFor(page, () => (document.getElementById('ac-info-pronouns-value') || {}).textContent === 'he/him');
          const pSaved = await mockDoc(page, pubPath);
          a.ok(pSaved && pSaved.pronouns === 'he/him', 'pronouns saved on the public user doc: ' + JSON.stringify(pSaved));
          a.ok(!(await mockDoc(page, 'users/' + u + '/private/account')) || (await mockDoc(page, 'users/' + u + '/private/account')).pronouns === undefined, 'pronouns not written to private/account');

          await page.evaluate(() => {
            if (typeof closeAccountCenterModal === 'function') closeAccountCenterModal();
            if (typeof renderProfile === 'function') renderProfile();
          });
          const shown = await page.evaluate(() => {
            const el = document.getElementById('profile-pronouns');
            const cs = el ? getComputedStyle(el) : null;
            return { text: el ? (el.textContent || '').trim() : '', hidden: !el || el.classList.contains('hidden') || (cs && cs.display === 'none') };
          });
          a.equal(shown.text, 'he/him', 'profile shows he/him next to the name');
          a.equal(shown.hidden, false, 'profile pronouns are visible when set to he/him');
          const pubFields = await page.evaluate(() => {
            const pub = publicSafeUserFields(Object.assign({}, state.currentUser, { pronouns: 'he/him' }));
            return { has: pub.pronouns === 'he/him', birthday: Object.prototype.hasOwnProperty.call(pub, 'birthday'), gender: Object.prototype.hasOwnProperty.call(pub, 'gender') };
          });
          a.equal(pubFields.has, true, 'publicSafeUserFields includes public pronouns');
          a.equal(pubFields.birthday, false, 'publicSafeUserFields still omits birthday');
          a.equal(pubFields.gender, false, 'publicSafeUserFields still omits gender');

          await openAccountInfo(page);
          await page.evaluate(() => { const s = document.getElementById('ac-info-pronouns-select'); if (s) s.value = 'prefer_not_to_say'; });
          await page.click('#btn-ac-info-pronouns-save');
          await waitFor(page, () => (document.getElementById('ac-info-pronouns-value') || {}).textContent === 'Prefer not to say');
          await page.evaluate(() => {
            if (typeof closeAccountCenterModal === 'function') closeAccountCenterModal();
            if (typeof renderProfile === 'function') renderProfile();
          });
          const hiddenPnts = await page.evaluate(() => {
            const el = document.getElementById('profile-pronouns');
            const cs = el ? getComputedStyle(el) : null;
            return { text: el ? (el.textContent || '').trim() : '', hidden: !el || el.classList.contains('hidden') || (cs && cs.display === 'none') };
          });
          a.equal(hiddenPnts.text, '', 'Prefer not to say shows no pronouns text on the profile');
          a.equal(hiddenPnts.hidden, true, 'Prefer not to say hides the profile pronouns');

          await openAccountInfo(page);
          await waitFor(page, () => (document.getElementById('ac-info-pronouns-value') || {}).textContent === 'Prefer not to say');
          await page.click('#btn-ac-info-pronouns-clear');
          await waitFor(page, () => (document.getElementById('ac-info-pronouns-value') || {}).textContent === 'Not set');
          const afterClearPub = await mockDoc(page, pubPath);
          a.ok(!afterClearPub || !afterClearPub.pronouns, 'clear writes empty pronouns on the public doc');
          await page.evaluate(() => {
            if (state.currentUser) delete state.currentUser.pronouns;
            if (typeof closeAccountCenterModal === 'function') closeAccountCenterModal();
            if (typeof renderProfile === 'function') renderProfile();
          });
          const afterClearProf = await page.evaluate(() => {
            const el = document.getElementById('profile-pronouns');
            return !el || el.classList.contains('hidden') || !(el.textContent || '').trim();
          });
          a.ok(afterClearProf, 'cleared pronouns show nothing on the profile');
        } finally {
          await cleanup(page, h, account);
        }
      }
    },
    {
      name: 'A failed birthday save or clear shows an error and does not pretend it worked',
      accounts: ['personal'],
      covers: ['handler:saveAccountInfoBirthday', 'handler:clearAccountInfoBirthday', 'el:#ac-info-birthday-error'],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        const u = account.username;
        const bdayPath = 'users/' + u + '/birthday/profile';
        try {
          await prep(page, account, {});
          await openAccountInfo(page);
          await refuse(page, 'users/.*/birthday/profile');
          await pickDate(page, 1, 15, 1990);
          const toastsBefore = (await toasts(page)).length;
          await page.click('#btn-ac-info-birthday-save');
          await waitFor(page, () => /couldn['’]t save your birthday/i.test((document.getElementById('ac-info-birthday-error') || {}).textContent || ''));
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'Not set', 'failed save leaves Not set');
          a.equal(await mockDoc(page, bdayPath), null, 'failed save does not write a doc');
          const afterSave = await toasts(page);
          a.ok(!afterSave.slice(toastsBefore).some((t) => /birthday saved/i.test(t)), 'no success toast on failed save: ' + afterSave.join(' | '));

          // Seed a saved date through the mock, then refuse clear.
          await page.evaluate((p) => { window.__pfs.docs[p] = { birthday: '1990-01-15', updatedAt: 1 }; }, bdayPath);
          await page.evaluate(() => loadAccountInfoBirthday());
          await waitFor(page, () => (document.getElementById('ac-info-birthday-value') || {}).textContent === 'January 15, 1990');
          const toastsMid = (await toasts(page)).length;
          await page.click('#btn-ac-info-birthday-clear');
          await waitFor(page, () => /couldn['’]t clear your birthday/i.test((document.getElementById('ac-info-birthday-error') || {}).textContent || ''));
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'January 15, 1990', 'failed clear leaves the saved date on screen');
          const still = await mockDoc(page, bdayPath);
          a.ok(still && still.birthday === '1990-01-15', 'failed clear leaves the doc in place: ' + JSON.stringify(still));
          const afterClear = await toasts(page);
          a.ok(!afterClear.slice(toastsMid).some((t) => /birthday cleared/i.test(t)), 'no success toast on failed clear');

          const gPath = 'users/' + u + '/gender/profile';
          await refuse(page, 'users/.*/gender/profile');
          await page.evaluate(() => { const s = document.getElementById('ac-info-gender-select'); if (s) s.value = 'male'; });
          const gToastsBefore = (await toasts(page)).length;
          await page.click('#btn-ac-info-gender-save');
          await waitFor(page, () => /couldn['’]t save your gender/i.test((document.getElementById('ac-info-gender-error') || {}).textContent || ''));
          a.equal(await TEXT(page, '#ac-info-gender-value'), 'Not set', 'failed gender save leaves Not set');
          a.equal(await mockDoc(page, gPath), null, 'failed gender save does not write a doc');
          const afterGSave = await toasts(page);
          a.ok(!afterGSave.slice(gToastsBefore).some((t) => /gender saved/i.test(t)), 'no success toast on failed gender save');

          await page.evaluate((p) => { window.__pfs.docs[p] = { gender: 'male', updatedAt: 1 }; }, gPath);
          await page.evaluate(() => loadAccountInfoGender());
          await waitFor(page, () => (document.getElementById('ac-info-gender-value') || {}).textContent === 'Male');
          const gToastsMid = (await toasts(page)).length;
          await page.click('#btn-ac-info-gender-clear');
          await waitFor(page, () => /couldn['’]t clear your gender/i.test((document.getElementById('ac-info-gender-error') || {}).textContent || ''));
          a.equal(await TEXT(page, '#ac-info-gender-value'), 'Male', 'failed gender clear leaves the saved value on screen');
          const gStill = await mockDoc(page, gPath);
          a.ok(gStill && gStill.gender === 'male', 'failed gender clear leaves the doc in place: ' + JSON.stringify(gStill));
          const afterGClear = await toasts(page);
          a.ok(!afterGClear.slice(gToastsMid).some((t) => /gender cleared/i.test(t)), 'no success toast on failed gender clear');

          await refuse(page, '^users/' + u + '$');
          await page.evaluate(() => { const s = document.getElementById('ac-info-pronouns-select'); if (s) s.value = 'they/them'; });
          const pToastsBefore = (await toasts(page)).length;
          await page.click('#btn-ac-info-pronouns-save');
          await waitFor(page, () => /couldn['’]t save your pronouns/i.test((document.getElementById('ac-info-pronouns-error') || {}).textContent || ''));
          a.equal(await TEXT(page, '#ac-info-pronouns-value'), 'Not set', 'failed pronouns save leaves Not set');
          const afterPSaveDoc = await mockDoc(page, 'users/' + u);
          a.ok(!afterPSaveDoc || afterPSaveDoc.pronouns !== 'they/them', 'failed pronouns save does not write they/them');
          const afterPSave = await toasts(page);
          a.ok(!afterPSave.slice(pToastsBefore).some((t) => /pronouns saved/i.test(t)), 'no success toast on failed pronouns save');

          await page.evaluate((p) => {
            window.__pfs.docs[p] = Object.assign({}, window.__pfs.docs[p] || {}, { pronouns: 'they/them' });
          }, 'users/' + u);
          await page.evaluate(() => loadAccountInfoPronouns());
          await waitFor(page, () => (document.getElementById('ac-info-pronouns-value') || {}).textContent === 'they/them');
          const pToastsMid = (await toasts(page)).length;
          await page.click('#btn-ac-info-pronouns-clear');
          await waitFor(page, () => /couldn['’]t clear your pronouns/i.test((document.getElementById('ac-info-pronouns-error') || {}).textContent || ''));
          a.equal(await TEXT(page, '#ac-info-pronouns-value'), 'they/them', 'failed pronouns clear leaves the saved value on screen');
          const pStill = await mockDoc(page, 'users/' + u);
          a.ok(pStill && pStill.pronouns === 'they/them', 'failed pronouns clear leaves the public field: ' + JSON.stringify(pStill));
          const afterPClear = await toasts(page);
          a.ok(!afterPClear.slice(pToastsMid).some((t) => /pronouns cleared/i.test(t)), 'no success toast on failed pronouns clear');
        } finally {
          await cleanup(page, h, account);
        }
      }
    },
    {
      name: 'Birthday is hidden from Privileged Access delegates and still saves an under-13 date without a gate',
      accounts: ['personal'],
      covers: ['handler:canEditOwnBirthday', 'handler:saveAccountInfoBirthday'],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        const u = account.username;
        const bdayPath = 'users/' + u + '/birthday/profile';
        try {
          await prep(page, account, {});
          await openAccountInfo(page);
          await page.evaluate(() => {
            state.privilegedReadOnly = true;
            state.privilegedOwnerPreview = false;
            document.body.classList.add('privileged-read-only');
            document.body.classList.remove('priv-owner-preview');
            renderAccountInfoBirthday(state.currentUser && state.currentUser.birthday);
          });
          const hidden = await page.evaluate(() => {
            const b = document.getElementById('ac-info-birthday-block');
            const cs = b ? getComputedStyle(b) : null;
            return !b || b.classList.contains('hidden') || (cs && (cs.display === 'none' || cs.visibility === 'hidden'));
          });
          a.ok(hidden, 'delegate session hides the birthday block');
          const gHidden = await page.evaluate(() => {
            const b = document.getElementById('ac-info-gender-block');
            const cs = b ? getComputedStyle(b) : null;
            return !b || b.classList.contains('hidden') || (cs && (cs.display === 'none' || cs.visibility === 'hidden'));
          });
          a.ok(gHidden, 'delegate session hides the gender block');
          const pHidden = await page.evaluate(() => {
            const b = document.getElementById('ac-info-pronouns-block');
            const cs = b ? getComputedStyle(b) : null;
            return !b || b.classList.contains('hidden') || (cs && (cs.display === 'none' || cs.visibility === 'hidden'));
          });
          a.ok(pHidden, 'delegate session hides the pronouns editor');

          await page.evaluate(() => {
            state.privilegedReadOnly = false;
            document.body.classList.remove('privileged-read-only');
            renderAccountInfoBirthday('');
            renderAccountInfoGender('');
            renderAccountInfoPronouns('');
          });
          const year = (new Date()).getFullYear() - 8;
          await pickDate(page, 6, 1, year);
          await page.click('#btn-ac-info-birthday-save');
          const expected = formatWait(year);
          await waitFor(page, (expected) => (document.getElementById('ac-info-birthday-value') || {}).textContent === expected, expected);
          const saved = await mockDoc(page, bdayPath);
          a.ok(saved && saved.birthday === (year + '-06-01'), 'under-13 date is saved: ' + JSON.stringify(saved));
          const err = await TEXT(page, '#ac-info-birthday-error');
          a.equal(err, '', 'no under-13 error is shown');
        } finally {
          await cleanup(page, h, account);
        }
      }
    }
  ]
};

function formatWait(year) {
  return 'June 1, ' + year;
}
