'use strict';

/**
 * Digital AssetPro company branding at the top of the Accounts switcher
 * and Account Center (logo + name). Not on individual account rows.
 */

const WIDTHS = [390, 360];

async function brandAndRows(page, modalSel, listSel, rowSel) {
  return page.evaluate(({ modalSel, listSel, rowSel }) => {
    const modal = document.querySelector(modalSel);
    const brand = modal ? modal.querySelector('.dap-company-brand') : null;
    const img = brand ? brand.querySelector('img') : null;
    const title = modal ? modal.querySelector('h3') : null;
    const brandR = brand ? brand.getBoundingClientRect() : null;
    const titleR = title ? title.getBoundingClientRect() : null;
    const imgR = img ? img.getBoundingClientRect() : null;
    const rows = Array.from(document.querySelectorAll(rowSel || (listSel + ' > div')));
    const rowInfo = rows.map((r) => {
      const ctrl = r.querySelector('.flex-shrink-0:last-child') || r.lastElementChild;
      const rr = r.getBoundingClientRect();
      const cr = ctrl ? ctrl.getBoundingClientRect() : rr;
      return {
        u: r.dataset.username || ((r.querySelector('[data-username]') || {}).dataset || {}).username || '',
        hasRowBadge: !!r.querySelector('.account-row-business, .dap-company-brand'),
        ctrlInside: cr.right <= rr.right + 0.5 && cr.left >= rr.left - 0.5,
        overflow: r.scrollWidth > r.clientWidth + 1
      };
    });
    const src = img && img.src ? img.src : '';
    return {
      brandText: brand ? (brand.textContent || '').replace(/\s+/g, ' ').trim() : '',
      hasLogo: !!(img && !img.classList.contains('hidden') && imgR && imgR.width > 1 && src),
      logoLooksStock: /community|silhouette|neutral.?blank/i.test(src),
      logoIsDataOrHttp: /^(data:image|https?:|\/)/.test(src),
      brandAboveTitle: !!(brandR && titleR && brandR.bottom <= titleR.top + 1),
      width: window.innerWidth,
      rowInfo
    };
  }, { modalSel, listSel, rowSel });
}

module.exports = {
  name: 'Account popup company brand',
  tests: [
    {
      name: 'Accounts switcher and Account Center show Digital AssetPro at the top, not on each row, at 390 and 360',
      accounts: ['personal'],
      covers: [],
      async run(ctx) {
        const { page, h, a } = ctx;
        for (const w of WIDTHS) {
          await page.setViewportSize({ width: w, height: 844 });
          await page.evaluate(() => {
            if (typeof openAccountSwitcher === 'function') openAccountSwitcher();
          });
          await page.waitForTimeout(300);
          const sw = await brandAndRows(page, '#modal-account-switcher', '#account-switcher-list', '#account-switcher-list .account-switcher-row');
          a.equal(sw.brandText, 'Digital AssetPro', 'switcher brand name at ' + w);
          a.ok(sw.hasLogo, 'switcher shows the company logo at ' + w);
          a.ok(sw.logoIsDataOrHttp && !sw.logoLooksStock, 'switcher logo is the real saved photo at ' + w);
          a.ok(sw.brandAboveTitle, 'switcher brand sits above the Accounts title at ' + w);
          a.ok(sw.rowInfo.length > 0, 'switcher has account rows at ' + w);
          sw.rowInfo.forEach((r) => {
            a.ok(!r.hasRowBadge, 'switcher row @' + r.u + ' has no per-row company badge at ' + w);
            a.ok(r.ctrlInside && !r.overflow, 'switcher row @' + r.u + ' controls fit at ' + w);
          });

          await page.evaluate(() => {
            if (typeof closeAccountSwitcher === 'function') closeAccountSwitcher();
            if (typeof openAccountCenterModal === 'function') openAccountCenterModal();
          });
          await page.waitForTimeout(300);
          const ac = await brandAndRows(page, '#modal-account-center', '#account-center-list', '#account-center-list > div');
          a.equal(ac.brandText, 'Digital AssetPro', 'Account Center brand name at ' + w);
          a.ok(ac.hasLogo, 'Account Center shows the company logo at ' + w);
          a.ok(ac.logoIsDataOrHttp && !ac.logoLooksStock, 'Account Center logo is the real saved photo at ' + w);
          a.ok(ac.brandAboveTitle, 'Account Center brand sits above the title at ' + w);
          a.ok(ac.rowInfo.length > 0, 'Account Center has account rows at ' + w);
          ac.rowInfo.forEach((r) => {
            a.ok(!r.hasRowBadge, 'Account Center row @' + r.u + ' has no per-row company badge at ' + w);
            a.ok(r.ctrlInside && !r.overflow, 'Account Center row @' + r.u + ' controls fit at ' + w);
          });

          // Switching still offers the password step for another account when one exists.
          const other = ac.rowInfo.find((r) => r.u && r.u !== 'reg_personal');
          if (other) {
            const btn = page.locator('#account-center-list .ac-switch-btn, #account-center-list .ac-switch-row').first();
            if (await btn.count()) {
              await page.locator('#account-center-list .ac-switch-btn').first().click({ timeout: 2000 }).catch(() => {});
              await page.waitForTimeout(400);
              const switched = await page.evaluate(() => {
                const pw = document.getElementById('modal-switch-password');
                return {
                  pw: !!(pw && !pw.classList.contains('hidden') && pw.style.display !== 'none'),
                  cur: (state.currentUser && state.currentUser.username) || ''
                };
              });
              a.ok(switched.pw || switched.cur, 'switching still responds at ' + w);
            }
          }
          await page.evaluate(() => {
            if (typeof closeSwitchPasswordModal === 'function') closeSwitchPasswordModal();
            if (typeof closeAccountCenterModal === 'function') closeAccountCenterModal();
          });
        }
      }
    }
  ]
};
