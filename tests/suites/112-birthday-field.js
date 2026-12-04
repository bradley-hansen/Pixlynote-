'use strict';

/**
 * Optional private birthday and gender, and public pronouns (COS-91).
 * Entered in Edit profile; shown read-only in Account Info. Mock Firestore only; never production.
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
    try { if (typeof closeEditProfileModal === 'function') closeEditProfileModal(); } catch (e) {}
    if (typeof openAccountCenterModal === 'function') openAccountCenterModal();
    if (typeof setAccountCenterView === 'function') setAccountCenterView('accountInfo');
    if (typeof setAccountInfoTab === 'function') setAccountInfoTab('details');
  });
  await page.waitForSelector('#ac-info-birthday-block', { state: 'attached', timeout: 4000 });
}

async function openEditProfile(page) {
  await page.evaluate(() => {
    try { if (typeof closeAccountCenterModal === 'function') closeAccountCenterModal(); } catch (e) {}
    if (typeof openEditProfileModal === 'function') openEditProfileModal();
  });
  await waitFor(page, () => {
    const m = document.getElementById('modal-edit-profile');
    return !!(m && !m.classList.contains('hidden') && m.style.display !== 'none');
  }, null, 4000);
  await waitFor(page, () => {
    const y = document.getElementById('edit-profile-birthday-year');
    return !!(y && y.options && y.options.length > 1);
  }, null, 4000);
}

async function saveEditProfile(page) {
  await page.click('#btn-save-edit-profile');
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
    try { if (typeof closeEditProfileModal === 'function') closeEditProfileModal(); } catch (e) {}
    try {
      if (window.__t112origToast) {
        window.showToast = window.__t112origToast;
        try { showToast = window.__t112origToast; } catch (e) {}
      }
    } catch (e) {}
    try {
      if (window.state && window.state.currentUser) {
        ['birthday', 'gender', 'pronouns'].forEach((k) => {
          if (Object.prototype.hasOwnProperty.call(window.state.currentUser, k)) delete window.state.currentUser[k];
        });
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
    const m = document.getElementById('edit-profile-birthday-month');
    const d = document.getElementById('edit-profile-birthday-day');
    const y = document.getElementById('edit-profile-birthday-year');
    if (m) m.value = String(month);
    if (d) d.value = String(day);
    if (y) {
      const val = String(year);
      if (val && !Array.from(y.options).some((o) => o.value === val)) {
        y.appendChild(new Option(val, val));
      }
      y.value = val;
    }
  }, { month, day, year });
}

function noEditorsInAccountInfo(page) {
  return page.evaluate(() => ({
    month: !!document.getElementById('ac-info-birthday-month'),
    save: !!document.getElementById('btn-ac-info-birthday-save'),
    genderSel: !!document.getElementById('ac-info-gender-select'),
    pronounsSel: !!document.getElementById('ac-info-pronouns-select')
  }));
}

module.exports = {
  name: 'Optional birthday, gender, and pronouns in Edit profile',
  tests: [
    {
      name: 'Fields are entered in Edit profile, shown read-only in Account Info; birthday and gender stay private; pronouns show next to the profile name when public',
      accounts: ['personal'],
      covers: [
        'el:#ac-info-birthday-block', 'el:#ac-info-birthday-value', 'el:#ac-info-birthday-note',
        'el:#ac-info-gender-block', 'el:#ac-info-gender-value', 'el:#ac-info-gender-note',
        'el:#ac-info-pronouns-block', 'el:#ac-info-pronouns-value', 'el:#ac-info-pronouns-note',
        'el:#edit-profile-account-fields',
        'el:#edit-profile-birthday-month', 'el:#edit-profile-birthday-day', 'el:#edit-profile-birthday-year',
        'el:#edit-profile-birthday-error', 'el:#edit-profile-birthday-note',
        'el:#edit-profile-gender', 'el:#edit-profile-gender-error', 'el:#edit-profile-gender-note',
        'el:#edit-profile-pronouns', 'el:#edit-profile-pronouns-error', 'el:#edit-profile-pronouns-note',
        'el:#btn-save-edit-profile', 'el:#profile-pronouns', 'el:#user-profile-pronouns',
        'handler:loadAccountInfoBirthday', 'handler:saveAccountInfoBirthday', 'handler:clearAccountInfoBirthday',
        'handler:renderAccountInfoBirthday', 'handler:validateBirthdayParts', 'handler:formatBirthdayDisplay',
        'handler:loadAccountInfoGender', 'handler:saveAccountInfoGender', 'handler:clearAccountInfoGender',
        'handler:renderAccountInfoGender', 'handler:validateGenderValue', 'handler:formatGenderDisplay',
        'handler:loadAccountInfoPronouns', 'handler:saveAccountInfoPronouns', 'handler:clearAccountInfoPronouns',
        'handler:renderAccountInfoPronouns', 'handler:validatePronounsValue', 'handler:paintProfilePronouns',
        'handler:visiblePronounsText', 'handler:fillEditProfileAccountFields', 'handler:persistEditProfileAccountFields'
      ],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        const u = account.username;
        const bdayPath = 'users/' + u + '/birthday/profile';
        const gPath = 'users/' + u + '/gender/profile';
        const pubPath = 'users/' + u;
        try {
          await prep(page, account, {});
          await openAccountInfo(page);
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'Not set', 'default birthday is Not set');
          a.equal(await TEXT(page, '#ac-info-gender-value'), 'Not set', 'default gender is Not set');
          a.equal(await TEXT(page, '#ac-info-pronouns-value'), 'Not set', 'default pronouns are Not set');
          const note = await TEXT(page, '#ac-info-birthday-note');
          a.ok(/only you can see this/i.test(note), 'privacy note is visible: ' + note);
          a.ok(/edit profile/i.test(note), 'Account Info points to Edit profile: ' + note);
          const editors = await noEditorsInAccountInfo(page);
          a.equal(editors.month, false, 'Account Info has no birthday month editor');
          a.equal(editors.save, false, 'Account Info has no birthday save button');
          a.equal(editors.genderSel, false, 'Account Info has no gender select');
          a.equal(editors.pronounsSel, false, 'Account Info has no pronouns select');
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
          a.equal(invalid.under13.ok, false, 'under-13 date is rejected');
          a.ok(/13 or older/i.test(invalid.under13.error || ''), 'under-13 error names the age requirement: ' + (invalid.under13.error || ''));
          a.equal(invalid.fmt, 'January 15, 1990', 'display format');

          await openEditProfile(page);
          await pickDate(page, 2, 31, 2000);
          const toastsBeforeInvalid = (await toasts(page)).length;
          await saveEditProfile(page);
          await waitFor(page, () => {
            const el = document.getElementById('edit-profile-birthday-error');
            return el && !el.classList.contains('hidden') && /real birthday/i.test(el.textContent || '');
          });
          const modalStillOpen = await page.evaluate(() => {
            const m = document.getElementById('modal-edit-profile');
            return !!(m && !m.classList.contains('hidden') && m.style.display !== 'none');
          });
          a.equal(modalStillOpen, true, 'invalid date keeps Edit profile open');
          await openAccountInfo(page);
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'Not set', 'invalid date does not change Not set');
          a.equal(await mockDoc(page, bdayPath), null, 'invalid date is not written');
          const afterInvalid = await toasts(page);
          a.ok(!afterInvalid.slice(toastsBeforeInvalid).some((t) => /profile updated successfully/i.test(t)), 'no profile success toast on invalid date');

          await openEditProfile(page);
          await pickDate(page, 1, 15, 1990);
          await page.evaluate(() => {
            const g = document.getElementById('edit-profile-gender');
            const p = document.getElementById('edit-profile-pronouns');
            if (g) g.value = 'female';
            if (p) p.value = 'she/her';
          });
          await saveEditProfile(page);
          await waitFor(page, () => (window.__t112toasts || []).some((t) => /profile updated successfully/i.test(t)), null, 8000);
          await openAccountInfo(page);
          await waitFor(page, () => (document.getElementById('ac-info-birthday-value') || {}).textContent === 'January 15, 1990');
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'January 15, 1990', 'Account Info shows the saved birthday');
          a.equal(await TEXT(page, '#ac-info-gender-value'), 'Female', 'Account Info shows the saved gender');
          a.equal(await TEXT(page, '#ac-info-pronouns-value'), 'she/her', 'Account Info shows the saved pronouns');
          const saved = await mockDoc(page, bdayPath);
          a.ok(saved && saved.birthday === '1990-01-15', 'saved to birthday/profile: ' + JSON.stringify(saved));
          const gSaved = await mockDoc(page, gPath);
          a.ok(gSaved && gSaved.gender === 'female', 'saved to gender/profile: ' + JSON.stringify(gSaved));
          const pub = await mockDoc(page, pubPath);
          a.ok(pub && pub.pronouns === 'she/her', 'pronouns saved on the public user doc: ' + JSON.stringify(pub));
          a.ok(!pub || pub.birthday === undefined, 'birthday not written on the public user doc');
          a.ok(!pub || pub.gender === undefined, 'gender not written on the public user doc');
          a.ok(!(await mockDoc(page, 'users/' + u + '/private/account')) || (await mockDoc(page, 'users/' + u + '/private/account')).birthday === undefined, 'birthday not written on private/account');
          a.ok(!(await mockDoc(page, 'users/' + u + '/private/account')) || (await mockDoc(page, 'users/' + u + '/private/account')).gender === undefined, 'gender not written on private/account');

          await page.evaluate(() => {
            if (state.currentUser) {
              delete state.currentUser.birthday;
              delete state.currentUser.gender;
              delete state.currentUser.pronouns;
            }
            const b = document.getElementById('ac-info-birthday-value');
            const g = document.getElementById('ac-info-gender-value');
            const p = document.getElementById('ac-info-pronouns-value');
            if (b) b.textContent = 'Not set';
            if (g) g.textContent = 'Not set';
            if (p) p.textContent = 'Not set';
          });
          await page.evaluate(() => {
            loadAccountInfoBirthday();
            loadAccountInfoGender();
            loadAccountInfoPronouns();
          });
          await waitFor(page, () => (document.getElementById('ac-info-birthday-value') || {}).textContent === 'January 15, 1990');
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'January 15, 1990', 'reload reads the saved birthday');
          a.equal(await TEXT(page, '#ac-info-gender-value'), 'Female', 'reload reads the saved gender');
          a.equal(await TEXT(page, '#ac-info-pronouns-value'), 'she/her', 'reload reads the saved pronouns');

          const leak = await page.evaluate(() => {
            const dirty = Object.assign({}, state.currentUser, { birthday: '1990-01-15', birthDate: '1990-01-15', gender: 'female' });
            const pub = publicSafeUserFields(dirty);
            if (typeof closeAccountCenterModal === 'function') closeAccountCenterModal();
            if (typeof renderProfile === 'function') renderProfile();
            const profile = ((document.getElementById('tab-profile') || {}).innerText || '');
            return {
              hasBirthday: Object.prototype.hasOwnProperty.call(pub, 'birthday') || Object.prototype.hasOwnProperty.call(pub, 'birthDate'),
              hasGender: Object.prototype.hasOwnProperty.call(pub, 'gender'),
              pronouns: pub.pronouns,
              profileHasDate: /January 15, 1990|1990-01-15/.test(profile)
            };
          });
          a.equal(leak.hasBirthday, false, 'publicSafeUserFields omits birthday');
          a.equal(leak.hasGender, false, 'publicSafeUserFields omits gender');
          a.equal(leak.pronouns, 'she/her', 'publicSafeUserFields includes public pronouns');
          a.equal(leak.profileHasDate, false, 'profile text does not include the birthday');
          const shown = await page.evaluate(() => {
            const el = document.getElementById('profile-pronouns');
            const cs = el ? getComputedStyle(el) : null;
            return { text: el ? (el.textContent || '').trim() : '', hidden: !el || el.classList.contains('hidden') || (cs && cs.display === 'none') };
          });
          a.equal(shown.text, 'she/her', 'profile shows she/her next to the name');
          a.equal(shown.hidden, false, 'profile pronouns are visible when set to she/her');

          await openEditProfile(page);
          await page.evaluate(() => {
            const p = document.getElementById('edit-profile-pronouns');
            if (p) p.value = 'prefer_not_to_say';
          });
          await saveEditProfile(page);
          await waitFor(page, () => (window.__t112toasts || []).filter((t) => /profile updated successfully/i.test(t)).length >= 2, null, 8000);
          await openAccountInfo(page);
          await waitFor(page, () => (document.getElementById('ac-info-pronouns-value') || {}).textContent === 'Prefer not to say');
          a.equal(await TEXT(page, '#ac-info-pronouns-value'), 'Prefer not to say', 'Account Info shows Prefer not to say');
          await page.evaluate(() => {
            if (typeof closeAccountCenterModal === 'function') closeAccountCenterModal();
            if (typeof renderProfile === 'function') renderProfile();
          });
          const hiddenPn = await page.evaluate(() => {
            const el = document.getElementById('profile-pronouns');
            const cs = el ? getComputedStyle(el) : null;
            return { text: el ? (el.textContent || '').trim() : '', hidden: !el || el.classList.contains('hidden') || (cs && cs.display === 'none') };
          });
          a.equal(hiddenPn.text, '', 'prefer not to say shows nothing on the profile');
          a.equal(hiddenPn.hidden, true, 'prefer not to say hides the profile pronouns element');

          await openEditProfile(page);
          await pickDate(page, 0, 0, 0);
          await page.evaluate(() => {
            const m = document.getElementById('edit-profile-birthday-month');
            const d = document.getElementById('edit-profile-birthday-day');
            const y = document.getElementById('edit-profile-birthday-year');
            const g = document.getElementById('edit-profile-gender');
            const p = document.getElementById('edit-profile-pronouns');
            if (m) m.value = '';
            if (d) d.value = '';
            if (y) y.value = '';
            if (g) g.value = '';
            if (p) p.value = '';
          });
          await saveEditProfile(page);
          await waitFor(page, () => (window.__t112toasts || []).filter((t) => /profile updated successfully/i.test(t)).length >= 3, null, 8000);
          await openAccountInfo(page);
          await waitFor(page, () => (document.getElementById('ac-info-birthday-value') || {}).textContent === 'Not set');
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'Not set', 'cleared birthday shows Not set');
          a.equal(await TEXT(page, '#ac-info-gender-value'), 'Not set', 'cleared gender shows Not set');
          a.equal(await TEXT(page, '#ac-info-pronouns-value'), 'Not set', 'cleared pronouns show Not set');
          a.equal(await mockDoc(page, bdayPath), null, 'cleared birthday deletes the private doc');
          a.equal(await mockDoc(page, gPath), null, 'cleared gender deletes the private doc');
          const pubCleared = await mockDoc(page, pubPath);
          a.ok(!pubCleared || !pubCleared.pronouns, 'cleared pronouns are empty on the public doc: ' + JSON.stringify(pubCleared));
        } finally {
          await cleanup(page, h, account);
        }
      }
    },
    {
      name: 'A failed Edit profile save or clear does not change Account Info or toast success',
      accounts: ['personal'],
      covers: ['handler:saveAccountInfoBirthday', 'handler:clearAccountInfoBirthday', 'el:#edit-profile-birthday-error', 'handler:persistEditProfileAccountFields'],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        const u = account.username;
        const bdayPath = 'users/' + u + '/birthday/profile';
        const gPath = 'users/' + u + '/gender/profile';
        try {
          await prep(page, account, {});
          await openEditProfile(page);
          await refuse(page, 'users/.*/birthday/profile', ['setDoc']);
          await pickDate(page, 1, 15, 1990);
          const before = (await toasts(page)).length;
          await saveEditProfile(page);
          await waitFor(page, () => /couldn['’]t save your birthday/i.test((document.getElementById('edit-profile-birthday-error') || {}).textContent || ''));
          const modalOpen = await page.evaluate(() => {
            const m = document.getElementById('modal-edit-profile');
            return !!(m && !m.classList.contains('hidden') && m.style.display !== 'none');
          });
          a.equal(modalOpen, true, 'failed birthday write reopens Edit profile');
          await openAccountInfo(page);
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'Not set', 'failed save leaves Not set');
          a.equal(await mockDoc(page, bdayPath), null, 'failed save does not write a birthday doc');
          const afterSave = await toasts(page);
          a.ok(!afterSave.slice(before).some((t) => /profile updated successfully/i.test(t)), 'no success toast on failed birthday save');

          await page.evaluate((p) => { window.__pfs.docs[p] = { birthday: '1990-01-15', updatedAt: 1 }; }, bdayPath);
          await page.evaluate(() => loadAccountInfoBirthday());
          await waitFor(page, () => (document.getElementById('ac-info-birthday-value') || {}).textContent === 'January 15, 1990');
          await refuse(page, 'users/.*/birthday/profile', ['deleteDoc']);
          await openEditProfile(page);
          await page.evaluate(() => {
            const m = document.getElementById('edit-profile-birthday-month');
            const d = document.getElementById('edit-profile-birthday-day');
            const y = document.getElementById('edit-profile-birthday-year');
            if (m) m.value = '';
            if (d) d.value = '';
            if (y) y.value = '';
          });
          const mid = (await toasts(page)).length;
          await saveEditProfile(page);
          await waitFor(page, () => /couldn['’]t clear your birthday/i.test((document.getElementById('edit-profile-birthday-error') || {}).textContent || ''));
          await openAccountInfo(page);
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'January 15, 1990', 'failed clear leaves the saved date on screen');
          const still = await mockDoc(page, bdayPath);
          a.ok(still && still.birthday === '1990-01-15', 'failed clear leaves the doc in place: ' + JSON.stringify(still));
          const afterClear = await toasts(page);
          a.ok(!afterClear.slice(mid).some((t) => /profile updated successfully/i.test(t)), 'no success toast on failed clear');

          await refuse(page, 'users/.*/gender/profile', ['setDoc']);
          await openEditProfile(page);
          await page.evaluate(() => { const s = document.getElementById('edit-profile-gender'); if (s) s.value = 'male'; });
          const gBefore = (await toasts(page)).length;
          await saveEditProfile(page);
          await waitFor(page, () => /couldn['’]t save your gender/i.test((document.getElementById('edit-profile-gender-error') || {}).textContent || ''));
          await openAccountInfo(page);
          a.equal(await TEXT(page, '#ac-info-gender-value'), 'Not set', 'failed gender save leaves Not set');
          a.equal(await mockDoc(page, gPath), null, 'failed gender save does not write a doc');
          const afterG = await toasts(page);
          a.ok(!afterG.slice(gBefore).some((t) => /profile updated successfully/i.test(t)), 'no success toast on failed gender save');
        } finally {
          await cleanup(page, h, account);
        }
      }
    },
    {
      name: 'Delegates do not see or edit birthday, gender, or pronouns',
      accounts: ['personal'],
      covers: ['handler:canEditOwnBirthday', 'handler:persistEditProfileAccountFields', 'el:#edit-profile-account-fields'],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        try {
          await prep(page, account, {});
          await page.evaluate(() => {
            state.privilegedReadOnly = true;
            document.body.classList.add('privileged-read-only');
            document.body.classList.remove('priv-owner-preview');
            if (typeof renderAccountInfoBirthday === 'function') renderAccountInfoBirthday('1990-01-15');
            if (typeof renderAccountInfoGender === 'function') renderAccountInfoGender('male');
            if (typeof renderAccountInfoPronouns === 'function') renderAccountInfoPronouns('he/him');
          });
          await openAccountInfo(page);
          const hidden = await page.evaluate(() => {
            const ids = ['ac-info-birthday-block', 'ac-info-gender-block', 'ac-info-pronouns-block'];
            return ids.map((id) => {
              const b = document.getElementById(id);
              const cs = b ? getComputedStyle(b) : null;
              return !b || b.classList.contains('hidden') || (cs && (cs.display === 'none' || cs.visibility === 'hidden'));
            });
          });
          a.ok(hidden[0], 'delegate session hides the birthday block');
          a.ok(hidden[1], 'delegate session hides the gender block');
          a.ok(hidden[2], 'delegate session hides the pronouns block');

          await openEditProfile(page);
          const editHidden = await page.evaluate(() => {
            const b = document.getElementById('edit-profile-account-fields');
            const cs = b ? getComputedStyle(b) : null;
            return !b || b.classList.contains('hidden') || (cs && (cs.display === 'none' || cs.visibility === 'hidden'));
          });
          a.ok(editHidden, 'delegate session hides the Edit profile birthday, gender, and pronouns fields');

          await page.evaluate(() => {
            state.privilegedReadOnly = false;
            document.body.classList.remove('privileged-read-only');
            if (typeof closeEditProfileModal === 'function') closeEditProfileModal();
            if (typeof renderAccountInfoBirthday === 'function') renderAccountInfoBirthday('');
            if (typeof renderAccountInfoGender === 'function') renderAccountInfoGender('');
            if (typeof renderAccountInfoPronouns === 'function') renderAccountInfoPronouns('');
          });
          await openEditProfile(page);
          const editVisible = await page.evaluate(() => {
            const b = document.getElementById('edit-profile-account-fields');
            const cs = b ? getComputedStyle(b) : null;
            return !!(b && !b.classList.contains('hidden') && cs && cs.display !== 'none' && cs.visibility !== 'hidden');
          });
          a.ok(editVisible, 'owner session shows the Edit profile birthday, gender, and pronouns fields');
        } finally {
          await cleanup(page, h, account);
        }
      }
    },
    {
      name: 'Birthday must be 13 or older; under-13 and future dates are not written',
      accounts: ['personal'],
      covers: ['handler:validateBirthdayParts', 'handler:saveAccountInfoBirthday', 'el:#edit-profile-birthday-error'],
      async run(ctx) {
        const { page, h, a, account } = ctx;
        const u = account.username;
        const bdayPath = 'users/' + u + '/birthday/profile';

        function shift(years, days) {
          const t = new Date();
          const d = new Date(t.getFullYear() + years, t.getMonth(), t.getDate() + (days || 0));
          const month = d.getMonth() + 1;
          const day = d.getDate();
          const year = d.getFullYear();
          const iso = year + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
          return { month, day, year, iso };
        }
        function display(p) {
          const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
          return months[p.month - 1] + ' ' + p.day + ', ' + p.year;
        }

        const older = { month: 1, day: 15, year: 1990, iso: '1990-01-15' };
        const exactly13 = shift(-13, 0);
        const almost13 = shift(-13, 1); // turns 13 tomorrow: 12 years and 364 or 365 days
        const future = shift(0, 1);

        try {
          await prep(page, account, {});

          const unit = await page.evaluate(({ older, exactly13, almost13, future }) => {
            const out = {};
            out.older = validateBirthdayParts(older.month, older.day, older.year);
            out.exactly13 = validateBirthdayParts(exactly13.month, exactly13.day, exactly13.year);
            out.almost13 = validateBirthdayParts(almost13.month, almost13.day, almost13.year);
            out.future = validateBirthdayParts(future.month, future.day, future.year);
            return out;
          }, { older, exactly13, almost13, future });
          a.equal(unit.older.ok, true, 'a birthday older than 13 is accepted');
          a.equal(unit.older.iso, older.iso, 'older birthday iso');
          a.equal(unit.exactly13.ok, true, 'exactly 13 today is accepted');
          a.equal(unit.exactly13.iso, exactly13.iso, 'exactly-13 iso');
          a.equal(unit.almost13.ok, false, '12 years 364 days (turns 13 tomorrow) is rejected');
          a.equal(unit.almost13.error, 'You must be 13 or older to use Pixlynote.', 'under-13 inline error wording');
          a.equal(unit.future.ok, false, 'a future date is rejected');
          a.ok(/future/i.test(unit.future.error || ''), 'future date error mentions the future: ' + (unit.future.error || ''));

          await openEditProfile(page);
          await pickDate(page, almost13.month, almost13.day, almost13.year);
          let toastsBefore = (await toasts(page)).length;
          await saveEditProfile(page);
          await waitFor(page, () => {
            const el = document.getElementById('edit-profile-birthday-error');
            return el && !el.classList.contains('hidden') && /13 or older/i.test(el.textContent || '');
          });
          a.equal(await TEXT(page, '#edit-profile-birthday-error'), 'You must be 13 or older to use Pixlynote.', 'under-13 shows the inline error');
          a.equal(await mockDoc(page, bdayPath), null, 'under-13 date is not written');
          let after = await toasts(page);
          a.ok(!after.slice(toastsBefore).some((t) => /profile updated successfully/i.test(t)), 'no profile success toast on under-13 date');
          await openAccountInfo(page);
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'Not set', 'under-13 date leaves birthday Not set');

          await openEditProfile(page);
          await pickDate(page, future.month, future.day, future.year);
          toastsBefore = (await toasts(page)).length;
          await saveEditProfile(page);
          await waitFor(page, () => {
            const el = document.getElementById('edit-profile-birthday-error');
            return el && !el.classList.contains('hidden') && /future/i.test(el.textContent || '');
          });
          a.ok(/future/i.test(await TEXT(page, '#edit-profile-birthday-error')), 'future date shows the inline error');
          a.equal(await mockDoc(page, bdayPath), null, 'future date is not written');
          after = await toasts(page);
          a.ok(!after.slice(toastsBefore).some((t) => /profile updated successfully/i.test(t)), 'no profile success toast on future date');
          await openAccountInfo(page);
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'Not set', 'future date leaves birthday Not set');

          await openEditProfile(page);
          await pickDate(page, exactly13.month, exactly13.day, exactly13.year);
          await saveEditProfile(page);
          await waitFor(page, () => (window.__t112toasts || []).some((t) => /profile updated successfully/i.test(t)), null, 8000);
          await openAccountInfo(page);
          await waitFor(page, (expected) => (document.getElementById('ac-info-birthday-value') || {}).textContent === expected, display(exactly13));
          let saved = await mockDoc(page, bdayPath);
          a.ok(saved && saved.birthday === exactly13.iso, 'exactly 13 today is saved: ' + JSON.stringify(saved));
          a.equal(await TEXT(page, '#ac-info-birthday-value'), display(exactly13), 'Account Info shows exactly 13 today');
          a.equal(await TEXT(page, '#edit-profile-birthday-error'), '', 'no error after saving exactly 13 today');

          await openEditProfile(page);
          await pickDate(page, older.month, older.day, older.year);
          await saveEditProfile(page);
          await waitFor(page, (iso) => {
            const doc = window.__pfs && window.__pfs.docs['users/' + (window.state.currentUser && window.state.currentUser.username) + '/birthday/profile'];
            return !!(doc && doc.birthday === iso);
          }, older.iso, 8000);
          await openAccountInfo(page);
          saved = await mockDoc(page, bdayPath);
          a.ok(saved && saved.birthday === older.iso, 'older birthday is saved: ' + JSON.stringify(saved));
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'January 15, 1990', 'Account Info shows the older birthday');

          await openEditProfile(page);
          await pickDate(page, almost13.month, almost13.day, almost13.year);
          toastsBefore = (await toasts(page)).length;
          await saveEditProfile(page);
          await waitFor(page, () => {
            const el = document.getElementById('edit-profile-birthday-error');
            return el && !el.classList.contains('hidden') && /13 or older/i.test(el.textContent || '');
          });
          saved = await mockDoc(page, bdayPath);
          a.ok(saved && saved.birthday === older.iso, 'rejected under-13 date does not overwrite the saved birthday: ' + JSON.stringify(saved));
          after = await toasts(page);
          a.ok(!after.slice(toastsBefore).some((t) => /profile updated successfully/i.test(t)), 'no profile success toast when under-13 overwrites are rejected');
          await openAccountInfo(page);
          a.equal(await TEXT(page, '#ac-info-birthday-value'), 'January 15, 1990', 'Account Info keeps the saved older birthday');
        } finally {
          await cleanup(page, h, account);
        }
      }
    }
  ]
};
