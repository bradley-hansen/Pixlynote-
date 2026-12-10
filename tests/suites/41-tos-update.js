'use strict';

const fs = require('fs');
const path = require('path');

const SHOT_DIR = '/workspace/pixlynote/terms-ai-notes/shots';
const SHOT = SHOT_DIR + '/terms-section-3-phone.png';

const HEADINGS = [
  '1. ACCEPTANCE OF TERMS',
  '2. ELIGIBILITY & ACCOUNT SECURITY',
  '3. CONTENT & CONDUCT',
  '4. SUBSCRIPTIONS & BILLING',
  '5. ACCOUNT DEACTIVATION & DELETION',
  '6. BUSINESS ACCOUNTS & ASSOCIATION',
  '7. GOVERNMENT & ORGANIZATION VERIFICATION',
  '8. INTELLECTUAL PROPERTY OWNERSHIP',
  '9. LIMITATION OF LIABILITY',
  '10. SERVICE AVAILABILITY, MODIFICATION & DISCONTINUATION',
  '11. CHANGES TO THESE TERMS'
];

const SECTION_2_AGE = 'You must be at least 13 years old to use Pixlynote.';
const SECTION_3_P1 = 'You may not post, upload, generate, or share non-consensual intimate or sexualized images of real people, whether the images are real photographs or AI-generated or AI-edited. Sexual content involving minors is strictly prohibited, including any real, fictional, or AI-generated depiction.';
const SECTION_3_P2 = 'The Community Guidelines are incorporated into these Terms and are binding on you.';
const SECTION_3_P3 = 'Fan accounts must be clearly labeled as fan accounts and must not imply any official affiliation, endorsement, partnership, or other tie to any brand, person, or organization.';
const SECTION_3_P4 = 'If an AI image depicts a real, identifiable person, you must have that person\'s consent.';
const SECTION_3_P5 = 'Images of real public figures may not suggest that they endorse or are connected to Pixlynote or any account on it.';
const SECTION_3_COMPANY = 'These rules apply equally to Pixlynote\'s own and company accounts.';
const DISCLAIMER = 'Pixlynote is not affiliated with, sponsored by, or endorsed by SpaceXSI, xAI, or X.';
const SECTION_8_AI = 'AI-generated or AI-edited images are subject to the same content rules as all other content, including Section 3 (Content & Conduct) and the Community Guidelines. You may not remove or obscure watermarks, including watermarks such as Grok\'s. You may not present AI-generated or AI-edited images as real photographs.';
const SECTION_8_LABEL = 'Images generated or edited with AI must carry Pixlynote\'s "AI" label. You may not remove, hide, or alter the label, and you may not present an AI-generated image as a real photograph.';
const SECTION_8_METADATA = 'Pixlynote checks photos for AI-generation labels saved inside the photo file. Photos are not sent to a third-party AI-detection service for this. You keep ownership of everything you post.';
const SECTION_8_GEMINI = 'Suggest with Gemini and Pixlynote AI are optional, powered by Google Gemini, and available only to users 18 or older. Content you submit to them is sent to Google and handled under Google\'s terms. Please don\'t submit sensitive or personal information. AI suggestions may be inaccurate, and you are responsible for what you post.';
const PRIVACY_AI_ASSISTANT = 'AI Assistant Data: Two optional features use Google Gemini: Suggest with Gemini (caption suggestions) and Pixlynote AI (the assistant). When you use them, what you enter is sent to Google, which means your text and, for caption suggestions, the photo you are posting. These features run on Google\'s free tier, so Google may use this data to improve its products, and human reviewers may read it. Both features are available only to users who are 18 or older, based on the birthday saved in your profile. Please don\'t enter sensitive or personal information. Pixlynote\'s check for AI-generation labels in photos does not use Gemini and does not send photos to Google.';
const TAKEDOWN = 'If you appear in an image on Pixlynote, or you represent someone who does, and you want it removed, email support@pixlynote.com with a link to the image. We\'ll review it and remove it promptly where appropriate.';
const SECTION_10_TEXT = 'Pixlynote reserves the right, at its sole discretion, to modify, suspend, or permanently discontinue the platform, or any feature or subscription tier thereof, at any time, for any reason (including operational, financial, or legal reasons), with or without prior notice. Digital AssetPro LLC (doing business as Pixlynote) shall not be liable to you or any third party for any modification, suspension, or discontinuation of the Service. In the event of a permanent shutdown, active recurring subscriptions will be canceled to prevent future charges, and any unearned subscription fees or data export windows will be handled in accordance with applicable law.';
const S1_P2 = 'If you created an account before November 28, 2026, you must affirmatively accept these Terms within 30 days of notice to continue using Pixlynote. If you do not accept within 30 days, your account will be disabled and hidden from public view. You may sign back in within 30 days after your account is disabled to accept these Terms and restore your account; if you do not, your account and its content will be permanently deleted after that 30-day disabled period. You may decline these Terms and permanently delete your account at any time without accepting.';

function readTosFromSource() {
  const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
  const start = html.indexOf('id="policy-section-tos"');
  const end = html.indexOf('id="policy-section-guidelines"');
  return start >= 0 && end > start ? html.slice(start, end) : '';
}

function decode(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function headingParas(tos, headingRe) {
  const re = new RegExp('<h4[^>]*>\\s*' + headingRe + '[\\s\\S]*?</h4>([\\s\\S]*?)</div>');
  const m = tos.match(re);
  if (!m) return [];
  const paras = [];
  const pRe = /<p>([\s\S]*?)<\/p>/g;
  let p;
  while ((p = pRe.exec(m[1]))) {
      const text = decode(p[1]).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      paras.push(text);
    }
    return paras;
}

module.exports = {
  name: 'Terms of Service update',
  tests: [
    {
      name: 'ToS update: Unit: source has headings 1-11 in order, new Content & Conduct and AI rules, disclaimer, footer, Last updated December 10, 2026, and Effective January 5, 2027',
      accounts: ['personal'],
      covers: ['el:#policy-section-tos', 'el:#policy-section-privacy', 'el:#modal-terms-policies'],
      async run(ctx) {
        const { a } = ctx;
        const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
        const tos = readTosFromSource();
        a.ok(tos, 'ToS section is present in index.html');
        const headings = [];
        const re = /<h4[^>]*>([^<]+)<\/h4>/g;
        let m;
        while ((m = re.exec(tos))) headings.push(decode(m[1]).replace(/\s+/g, ' ').trim());
        a.equal(headings.length, 11, 'ToS has exactly 11 section headings: ' + JSON.stringify(headings));
        HEADINGS.forEach((want, i) => {
          a.equal(headings[i], want, 'Heading ' + (i + 1) + ' is ' + want);
        });

        const s3 = headingParas(tos, '3\\.\\s*CONTENT');
        a.equal(s3.length, 6, 'Section 3 has six paragraphs: ' + JSON.stringify(s3));
        a.equal(s3[0], SECTION_3_P1, 'Section 3 paragraph 1 (banned content) is exact');
        a.ok(/Community Guidelines/.test(s3[1]), 'Section 3 links Community Guidelines');
        a.equal(s3[1].replace(/\s+/g, ' ').trim(), SECTION_3_P2, 'Section 3 paragraph 2 (binding guidelines) is exact');
        a.equal(s3[2], SECTION_3_P3, 'Section 3 paragraph 3 (fan accounts) is exact');
        a.equal(s3[3], SECTION_3_P4, 'Section 3 paragraph 4 (AI image consent) is exact');
        a.equal(s3[4], SECTION_3_P5, 'Section 3 paragraph 5 (public figures) is exact');
        a.equal(s3[5], SECTION_3_COMPANY, 'Section 3 paragraph 6 (company accounts) is exact');
        a.ok(/class="[^"]*tos-link-community-guidelines[^"]*"/.test(tos)
          && /onclick="openTermsPoliciesModal\('guidelines'\)"/.test(tos),
          'Community Guidelines is a button that opens the existing guidelines tab');

        const s1 = headingParas(tos, '1\\.\\s*ACCEPTANCE OF TERMS');
        a.equal(s1[1], S1_P2, 'Section 1 legacy cutoff paragraph is unchanged');
        a.equal(s1[2], DISCLAIMER, 'Section 1 affiliation disclaimer is exact');
        a.ok(/SpaceXSI/.test(tos) && !/SpaceX SI/.test(tos) && !/SpaceX,/.test(tos),
          'Disclaimer spells SpaceXSI exactly');

        const s2 = headingParas(tos, '2\\.\\s*ELIGIBILITY');
        a.ok(s2.length >= 2, 'Section 2 has the 13+ line and the existing eligibility paragraph: ' + JSON.stringify(s2));
        a.equal(s2[0], SECTION_2_AGE, 'Section 2 opens with the exact 13+ age line');

        const s8 = headingParas(tos, '8\\.\\s*INTELLECTUAL PROPERTY OWNERSHIP');
        a.equal(s8.length, 6, 'Section 8 has ownership, existing AI rules, the AI label, the Gemini features notice, company-account rules, and the file-metadata AI-check notice: ' + JSON.stringify(s8));
        a.equal(s8[1], SECTION_8_AI, 'Section 8 existing AI-image rules are exact');
        a.ok(/watermarks such as Grok's/.test(s8[1])
          && /not present AI-generated or AI-edited images as real photographs/.test(s8[1]),
          'Section 8 bans removing watermarks such as Grok\'s and passing AI images off as real photos');
        a.equal(s8[2], SECTION_8_LABEL, 'Section 8 AI label paragraph is exact and unchanged');
        a.equal(s8[3], SECTION_8_GEMINI, 'Section 8 Gemini / Pixlynote AI paragraph is exact and sits right after the AI label paragraph');
        a.equal(s8[4], SECTION_3_COMPANY, 'Section 8 company-account paragraph is exact');
        a.equal(s8[5], SECTION_8_METADATA, 'Section 8 file-metadata AI-check notice is exact');

        const privacyStart = html.indexOf('id="policy-section-privacy"');
        const privacyEnd = html.indexOf('id="policy-section-tos"');
        const privacy = privacyStart >= 0 && privacyEnd > privacyStart ? html.slice(privacyStart, privacyEnd) : '';
        a.ok(privacy, 'Privacy section is present in index.html');
        const aiLi = privacy.match(/<li><strong>AI Assistant Data:<\/strong>\s*([\s\S]*?)<\/li>/);
        a.ok(aiLi, 'Privacy has an AI Assistant Data list item');
        const aiText = ('AI Assistant Data: ' + decode(aiLi[1]).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
        a.equal(aiText, PRIVACY_AI_ASSISTANT, 'Privacy AI Assistant Data paragraph is exact');
        a.ok(!/November 19, 2026/.test(privacy) && /Last updated: December 10, 2026 · Compliant/.test(privacy),
          'Privacy last-updated date is December 10, 2026 (Google Play billing update)');

        const dmcaStart = html.indexOf('id="policy-section-dmca"');
        const dmcaEnd = html.indexOf('Modal Footer');
        const dmca = dmcaStart >= 0 && dmcaEnd > dmcaStart ? html.slice(dmcaStart, dmcaEnd) : '';
        a.ok(dmca, 'DMCA section is present in index.html');
        a.ok(dmca.includes(TAKEDOWN.split('support@pixlynote.com')[0]), 'DMCA section has the image takedown paragraph');
        a.ok(/If you appear in an image on Pixlynote, or you represent someone who does, and you want it removed, email[\s\S]*support@pixlynote\.com[\s\S]*with a link to the image\. We&apos;ll review it and remove it promptly where appropriate\./.test(dmca)
          || /If you appear in an image on Pixlynote, or you represent someone who does, and you want it removed, email support@pixlynote\.com with a link to the image\. We'll review it and remove it promptly where appropriate\./.test(decode(dmca).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ')),
          'Image takedown paragraph is exact in the DMCA section');
        const takedownText = decode(dmca).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        a.ok(takedownText.includes(TAKEDOWN), 'Decoded DMCA section contains the exact takedown paragraph: got excerpt ' + JSON.stringify(takedownText.slice(takedownText.indexOf('If you appear'), takedownText.indexOf('If you appear') + TAKEDOWN.length + 10)));
        a.ok(/mailto:support@pixlynote\.com/.test(dmca), 'DMCA / takedown uses support@pixlynote.com');
        a.ok(/<strong>Direct Contact:<\/strong>\s*<a href="mailto:support@pixlynote\.com"/.test(dmca), 'DMCA Direct Contact is support@pixlynote.com');
        a.ok(!/mailto:bradley\.g\.hansen@hotmail\.com/.test(dmca), 'DMCA section no longer uses the personal email as a contact');
        a.ok(/mailto:dmca@pixlynote\.com/.test(dmca), 'Designated DMCA Agent email remains dmca@pixlynote.com');

        const pRe = /<h4[^>]*>\s*10\.\s*SERVICE AVAILABILITY[\s\S]*?<\/h4>\s*<p>([\s\S]*?)<\/p>/;
        const pMatch = tos.match(pRe);
        a.ok(pMatch, 'Section 10 (formerly 9) body paragraph is present');
        a.equal(decode(pMatch[1]).replace(/\s+/g, ' ').trim(), SECTION_10_TEXT, 'Section 10 body text is exact');

        a.equal((html.match(/Last updated:\s*December 10, 2026/g) || []).length, 3, 'Last updated December 10, 2026 appears 3 times (Terms header, Terms footer, Privacy header)');
        a.equal((tos.match(/Effective January 5, 2027/g) || []).length, 1, 'TOS header shows Effective January 5, 2027 exactly once');
        a.ok(/Last updated: December 10, 2026 · Effective January 5, 2027 · Rules governing account usage, intellectual property, and platform liability/.test(tos),
          'TOS header is Last updated December 10, 2026, then Effective January 5, 2027');
        a.ok(!/Effective December 6, 2026/.test(html), 'Effective date is not December 6, 2026');
        a.ok(!/Last updated:\s*November 28, 2026/.test(html), 'No stale Last updated November 28, 2026');
        a.ok(!/Last updated:\s*December 6, 2026/.test(html), 'No stale Last updated December 6, 2026');
        a.ok(/window\.PIXLY_TOS_VERSION = '2026-12-10';/.test(html), 'PIXLY_TOS_VERSION matches the Last updated date');
        a.ok(/Digital AssetPro LLC d\/b\/a Pixlynote/.test(html), 'Footer uses Digital AssetPro LLC d/b/a Pixlynote');
        a.ok(!/Pixlynote Inc\./.test(html), 'Pixlynote Inc. is no longer in index.html');
        a.ok(/Canceling stops future charges and is not a refund/.test(tos)
          && /keep Plus or Business Plus until the end of the period/.test(tos),
          'Section 4 (formerly 3) still describes cancel-at-period-end and no refunds');
        // No forced re-agree: consented accounts are still never prompted again.
        a.ok(/consented account is NEVER prompted again: only an account with no tosAcceptedAt sees the modal/.test(html),
          'A consented account is still never re-prompted when the Terms text changes');
      }
    },
    {
      name: 'ToS update: E2E: modal shows headings 1-11, new sections, disclaimer, footer, Last updated December 10, 2026, and Effective January 5, 2027; guidelines link opens the guidelines tab',
      accounts: ['personal'],
      covers: ['el:#modal-terms-policies', 'el:#policy-section-tos', 'el:#btn-policy-tab-tos', 'el:#policy-section-privacy', 'el:#btn-policy-tab-privacy', 'el:#policy-section-guidelines', 'el:#btn-policy-tab-guidelines', 'handler:openTermsPoliciesModal', 'handler:switchPolicyTab', 'handler:closeTermsPoliciesModal'],
      async run(ctx) {
        const { page, a } = ctx;
        const got = await page.evaluate(() => {
          if (typeof openTermsPoliciesModal === 'function') openTermsPoliciesModal('tos');
          const modal = document.getElementById('modal-terms-policies');
          const tos = document.getElementById('policy-section-tos');
          const headings = Array.from((tos || document).querySelectorAll('h4')).map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim());
          function parasAfter(re) {
            const h = Array.from((tos || document).querySelectorAll('h4')).find((el) => re.test(el.textContent || ''));
            if (!h || !h.parentElement) return [];
            return Array.from(h.parentElement.querySelectorAll('p')).map((p) => (p.textContent || '').replace(/\s+/g, ' ').trim());
          }
          const footer = (modal && modal.querySelector('.border-t')) ? (modal.querySelector('.border-t').innerText || '') : (modal && modal.innerText) || '';
          const link = tos && tos.querySelector('.tos-link-community-guidelines');
          return {
            open: !!(modal && !modal.classList.contains('hidden') && (modal.style.display === 'flex' || getComputedStyle(modal).display !== 'none')),
            headings,
            s3: parasAfter(/3\.\s*CONTENT/),
            s2: parasAfter(/2\.\s*ELIGIBILITY/),
            s8: parasAfter(/8\.\s*INTELLECTUAL PROPERTY/),
            s10: (parasAfter(/10\.\s*SERVICE AVAILABILITY/)[0] || ''),
            s1: parasAfter(/1\.\s*ACCEPTANCE OF TERMS/),
            footer: footer.replace(/\s+/g, ' ').trim(),
            modalText: ((modal && modal.innerText) || '').replace(/\s+/g, ' '),
            hasGuidelinesLink: !!(link && /Community Guidelines/.test(link.textContent || '')),
            privacyAi: (function () {
              const privacy = document.getElementById('policy-section-privacy');
              const aiLi = privacy && Array.from(privacy.querySelectorAll('li')).find((li) => /AI Assistant Data/.test(li.textContent || ''));
              return aiLi ? (aiLi.textContent || '').replace(/\s+/g, ' ').trim() : '';
            })()
          };
        });
        a.ok(got.open, 'Terms & Policies modal opens on the ToS tab');
        a.equal(got.headings.length, 11, 'Rendered ToS has 11 headings: ' + JSON.stringify(got.headings));
        HEADINGS.forEach((want, i) => {
          a.equal(got.headings[i], want, 'Rendered heading ' + (i + 1) + ' is ' + want);
        });
        a.equal(got.s3.length, 6, 'Rendered Section 3 has six paragraphs: ' + JSON.stringify(got.s3));
        a.equal(got.s3[0], SECTION_3_P1, 'Rendered Section 3 paragraph 1 is exact');
        a.equal((got.s3[1] || '').replace(/\s+/g, ' ').trim(), SECTION_3_P2, 'Rendered Section 3 paragraph 2 is exact');
        a.equal(got.s3[2], SECTION_3_P3, 'Rendered Section 3 paragraph 3 is exact');
        a.equal(got.s3[3], SECTION_3_P4, 'Rendered Section 3 paragraph 4 (AI image consent) is exact');
        a.equal(got.s3[4], SECTION_3_P5, 'Rendered Section 3 paragraph 5 (public figures) is exact');
        a.equal(got.s3[5], SECTION_3_COMPANY, 'Rendered Section 3 paragraph 6 (company accounts) is exact');
        a.ok(got.hasGuidelinesLink, 'Rendered Section 3 has the Community Guidelines link');
        a.equal(got.s1[1], S1_P2, 'Rendered Section 1 legacy paragraph is unchanged');
        a.equal(got.s1[2], DISCLAIMER, 'Rendered Section 1 disclaimer is exact');
        a.ok(/SpaceXSI/.test(got.modalText) && !/SpaceX SI/.test(got.modalText), 'Modal spells SpaceXSI exactly');
        a.equal(got.s2[0], SECTION_2_AGE, 'Rendered Section 2 opens with the exact 13+ age line');
        a.equal(got.s8.length, 6, 'Rendered Section 8 has six paragraphs: ' + JSON.stringify(got.s8));
        a.equal(got.s8[1], SECTION_8_AI, 'Rendered Section 8 existing AI rules are exact');
        a.equal(got.s8[2], SECTION_8_LABEL, 'Rendered Section 8 AI label paragraph is exact and unchanged');
        a.equal(got.s8[3], SECTION_8_GEMINI, 'Rendered Section 8 Gemini / Pixlynote AI paragraph is exact and sits right after the AI label paragraph');
        a.equal(got.s8[4], SECTION_3_COMPANY, 'Rendered Section 8 company-account paragraph is exact');
        a.equal(got.s8[5], SECTION_8_METADATA, 'Rendered Section 8 file-metadata AI-check notice is exact');
        a.equal(got.privacyAi, PRIVACY_AI_ASSISTANT, 'Rendered Privacy AI Assistant Data paragraph is exact');
        a.equal(got.s10, SECTION_10_TEXT, 'Rendered section 10 text is exact');
        a.ok(/Last updated: December 10, 2026/.test(got.modalText) || /Last updated: December 10, 2026/.test(got.footer), 'Modal shows Last updated December 10, 2026');
        a.ok(/Effective January 5, 2027/.test(got.modalText), 'Modal shows Effective January 5, 2027');
        a.ok(!/Effective December 6, 2026/.test(got.modalText), 'Modal does not treat December 6 as the effective date');
        a.ok(/Digital AssetPro LLC d\/b\/a Pixlynote/.test(got.footer) || /Digital AssetPro LLC d\/b\/a Pixlynote/.test(got.modalText), 'Modal footer shows Digital AssetPro LLC d/b/a Pixlynote');
        a.ok(!/Pixlynote Inc\./.test(got.modalText), 'Modal no longer says Pixlynote Inc.');

        // Success: the in-Terms link opens the existing Community Guidelines tab.
        const afterClick = await page.evaluate(() => {
          const link = document.querySelector('#policy-section-tos .tos-link-community-guidelines');
          if (link) link.click();
          const modal = document.getElementById('modal-terms-policies');
          const guidelines = document.getElementById('policy-section-guidelines');
          const tosBtn = document.getElementById('btn-policy-tab-tos');
          const gBtn = document.getElementById('btn-policy-tab-guidelines');
          return {
            open: !!(modal && !modal.classList.contains('hidden') && (modal.style.display === 'flex' || getComputedStyle(modal).display !== 'none')),
            guidelinesText: ((guidelines && guidelines.innerText) || '').replace(/\s+/g, ' '),
            guidelinesTabActive: !!(gBtn && /bg-violet-600/.test(gBtn.className)),
            tosTabActive: !!(tosBtn && /bg-violet-600/.test(tosBtn.className))
          };
        });
        a.ok(afterClick.open, 'Modal stays open after the Community Guidelines link is clicked');
        a.ok(afterClick.guidelinesTabActive, 'Community Guidelines tab is selected');
        a.ok(!afterClick.tosTabActive, 'Terms tab is no longer the selected tab');
        a.ok(/Community Guidelines/.test(afterClick.guidelinesText)
          && /Prohibited Activities/i.test(afterClick.guidelinesText),
          'Guidelines section is shown after the link is clicked');

        // Failure: a click does not silently stay on Terms only, and does not close the modal.
        a.ok(afterClick.open && afterClick.guidelinesTabActive && !afterClick.tosTabActive,
          'Guidelines link failure path would be: modal closed or still on the Terms tab');

        await page.evaluate(() => {
          if (typeof switchPolicyTab === 'function') switchPolicyTab('tos');
          const heads = Array.from(document.querySelectorAll('#policy-section-tos h4'));
          const third = heads[2];
          if (third) third.scrollIntoView({ block: 'start', inline: 'nearest' });
        });
        await page.waitForTimeout(400);
        const card = page.locator('#modal-terms-policies > div').first();
        fs.mkdirSync(SHOT_DIR, { recursive: true });
        await card.screenshot({ path: SHOT });
        a.ok(fs.existsSync(SHOT) && fs.statSync(SHOT).size > 1000, 'Mobile screenshot of Content & Conduct and the modal was saved');

        await page.evaluate(() => {
          const heads = Array.from(document.querySelectorAll('#policy-section-tos h4'));
          const eighth = heads[7];
          if (eighth) eighth.scrollIntoView({ block: 'start', inline: 'nearest' });
        });
        await page.waitForTimeout(400);
        const shot8 = SHOT_DIR + '/terms-section-8-phone.png';
        await card.screenshot({ path: shot8 });
        a.ok(fs.existsSync(shot8) && fs.statSync(shot8).size > 1000, 'Mobile screenshot of Section 8 was saved');

        await page.evaluate(() => {
          if (typeof switchPolicyTab === 'function') switchPolicyTab('dmca');
        });
        await page.waitForTimeout(400);
        const dmcaGot = await page.evaluate(() => {
          const sec = document.getElementById('policy-section-dmca');
          const modal = document.getElementById('modal-terms-policies');
          return {
            open: !!(modal && !modal.classList.contains('hidden')),
            text: ((sec && sec.innerText) || '').replace(/\s+/g, ' ').trim(),
            mailtos: Array.from((sec && sec.querySelectorAll('a[href^="mailto:"]')) || []).map((a) => a.getAttribute('href'))
          };
        });
        a.ok(dmcaGot.open, 'Modal stays open on the DMCA tab');
        a.ok(dmcaGot.text.includes(TAKEDOWN), 'Rendered DMCA section has the exact image takedown paragraph');
        a.ok(dmcaGot.mailtos.includes('mailto:support@pixlynote.com'), 'Rendered DMCA section links support@pixlynote.com');
        a.ok(!dmcaGot.mailtos.includes('mailto:bradley.g.hansen@hotmail.com'), 'Rendered DMCA section does not use the personal email');
        a.ok(dmcaGot.mailtos.includes('mailto:dmca@pixlynote.com'), 'Rendered DMCA agent email remains dmca@pixlynote.com');
        const shotDmca = SHOT_DIR + '/terms-dmca-phone.png';
        await card.screenshot({ path: shotDmca });
        a.ok(fs.existsSync(shotDmca) && fs.statSync(shotDmca).size > 1000, 'Mobile screenshot of the DMCA / takedown section was saved');

        await page.evaluate(() => { if (typeof closeTermsPoliciesModal === 'function') closeTermsPoliciesModal(); });
      }
    }
  ]
};
