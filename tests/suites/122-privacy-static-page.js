'use strict';

/**
 * Standalone Privacy Policy page (Play review follow-up, Bradley 2026-12-10).
 * /privacy must show the policy as plain HTML for a reviewer or crawler that does not run scripts.
 * GitHub Pages serves /privacy from privacy.html (privacy/index.html answers /privacy/), so both files must match.
 * The in-app policy text (index.html, #policy-section-privacy) is the source of truth: every line of it must appear on
 * the static page, so the two cannot drift apart silently. Bradley approved the additions on 2026-12-10, so the in-app policy carries them too.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '..', '..');

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

function decode(s) {
  return s.replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
function lines(html) {
  return decode(html.replace(/<[^>]+>/g, '\n')).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}
function inAppPolicyLines() {
  const src = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const start = src.indexOf('<section id="policy-section-privacy"');
  const end = src.indexOf('</section>', start);
  const out = lines(src.slice(start, end));
  // The modal shows a decorative emoji and a "1. " tab number; the standalone page is titled without them.
  return out.filter((l) => l !== '🛡️').map((l) => l.replace(/^1\.\s+/, ''));
}

module.exports = {
  name: 'Privacy static page',
  tests: [
    {
      name: 'Privacy static page: SUCCESS the served /privacy HTML contains every line of the in-app policy and needs no script',
      accounts: ['signed-out'],
      async run({ page, a }) {
        const origin = new URL(page.url()).origin;
        const inApp = inAppPolicyLines();
        a.ok(inApp.length > 30, 'found the in-app policy text (' + inApp.length + ' lines)');
        for (const p of ['/privacy', '/privacy.html', '/privacy/']) {
          const res = await get(origin + p);
          a.equal(res.status, 200, p + ' returns 200, got ' + res.status);
          a.ok(/text\/html/.test(res.headers['content-type'] || ''), p + ' is HTML');
          a.ok(!/<script/i.test(res.body), p + ' has no <script>');
          a.ok(!/http-equiv=["']?refresh/i.test(res.body), p + ' has no meta refresh redirect');
          a.ok(!/location\.(replace|href)/.test(res.body), p + ' has no script redirect');
          const pageLines = lines(res.body.slice(res.body.indexOf('<main'), res.body.indexOf('</main>')));
          const set = new Set(pageLines);
          const missing = inApp.filter((l) => !set.has(l));
          a.equal(missing.length, 0, p + ' contains every in-app policy line; missing: ' + JSON.stringify(missing.slice(0, 3)));
          a.ok(/<title>Privacy Policy — Pixlynote<\/title>/.test(res.body), p + ' title');
          a.ok(res.body.includes('rel="canonical" href="https://pixlynote.com/privacy"'), p + ' canonical is /privacy');
          a.ok(res.body.includes('content="index,follow"'), p + ' is indexable');
          a.ok(res.body.includes('href="mailto:privacy@pixlynote.com"') && res.body.includes('https://pixlynote.com/delete-account/'), p + ' keeps the privacy contact and deletion links');
        }
      }
    },
    {
      name: 'Privacy static page: SUCCESS the approved additions (on the page and in the in-app policy) cover Google sign-in and passkeys, Resend email, embeds, Google Fonts, the face model download and children under 13',
      accounts: ['signed-out'],
      async run({ page, a }) {
        const origin = new URL(page.url()).origin;
        const res = await get(origin + '/privacy');
        const text = lines(res.body.slice(res.body.indexOf('<main'), res.body.indexOf('</main>'))).join('\n');
        const must = [
          ['Sign-in with Google and passkeys', 'Google sign-in and passkeys'],
          ['Emails we send you', 'email sending'],
          ['Resend', 'Resend named'],
          ['Embedded X, Instagram and TikTok content', 'X, Instagram and TikTok embeds'],
          ['Google Fonts', 'Google Fonts'],
          ['Face-effect model download (Puppy Ears)', 'face model download'],
          ['jsDelivr', 'jsDelivr named'],
          ['Children Under 13', 'children under 13']
        ];
        must.forEach(([needle, label]) => a.ok(text.includes(needle), 'policy covers ' + label));
        const inAppText = inAppPolicyLines().join('\n');
        must.forEach(([needle, label]) => a.ok(inAppText.includes(needle), 'in-app policy covers ' + label));
        a.ok(!/<script/i.test(res.body), 'still no script');
      }
    },
    {
      name: 'Privacy static page: privacy.html and privacy/index.html are identical, and /terms is untouched',
      accounts: ['signed-out'],
      async run({ a }) {
        const a1 = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
        const a2 = fs.readFileSync(path.join(ROOT, 'privacy', 'index.html'), 'utf8');
        a.equal(a1, a2, 'both privacy files are the same page');
        const terms = fs.readFileSync(path.join(ROOT, 'terms.html'), 'utf8');
        a.ok(/location\.replace\([^)]*#terms/.test(terms), 'terms.html is still the redirect to #terms (no Terms change in this work)');
      }
    },
    {
      name: 'Privacy static page: FAILURE a policy line removed from the page is detected by the parity check',
      accounts: ['signed-out'],
      async run({ a }) {
        const html = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
        const broken = html.replace('Phone numbers are used only to send SMS verification codes through Twilio', 'REMOVED');
        const set = new Set(lines(broken.slice(broken.indexOf('<main'), broken.indexOf('</main>'))));
        const missing = inAppPolicyLines().filter((l) => !set.has(l));
        a.ok(missing.length >= 1, 'parity check notices a changed policy line');
      }
    }
  ]
};
