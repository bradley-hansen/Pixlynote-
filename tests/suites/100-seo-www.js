'use strict';

/**
 * COS-74: SEO tags and the www / apex canonical.
 * Guards public meta, Open Graph / Twitter cards, JSON-LD, robots.txt,
 * sitemap.xml, and runtime noindex for the signed-in app. Canonical is
 * always https://pixlynote.com (never www). Unknown app paths still 404.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..', '..');
const INDEX = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const HEAD = INDEX.split('</head>')[0];
const ROBOTS = fs.readFileSync(path.join(ROOT, 'robots.txt'), 'utf8');
const SITEMAP = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
const TERMS = fs.readFileSync(path.join(ROOT, 'terms.html'), 'utf8');
const PRIVACY = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');

function get(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
  });
}

function originOf(page) {
  return new URL(page.url()).origin;
}

function seoState(page) {
  return page.evaluate(() => {
    const pick = (sel, attr) => {
      const el = document.querySelector(sel);
      return el ? (attr ? el.getAttribute(attr) : el.textContent) : '';
    };
    return {
      title: document.title,
      description: pick('meta[name="description"]', 'content'),
      robots: pick('#pixly-meta-robots, meta[name="robots"]', 'content'),
      canonical: pick('#pixly-canonical, link[rel="canonical"]', 'href'),
      ogTitle: pick('meta[property="og:title"]', 'content'),
      ogUrl: pick('meta[property="og:url"]', 'content'),
      ogImage: pick('meta[property="og:image"]', 'content'),
      twitterCard: pick('meta[name="twitter:card"]', 'content'),
      twitterImage: pick('meta[name="twitter:image"]', 'content'),
      path: location.pathname,
      hash: location.hash,
      loggedIn: !!(window.state && state.isLoggedIn)
    };
  });
}

module.exports = {
  name: 'SEO and www canonical (COS-74)',
  tests: [
    {
      name: 'index.html head: description, canonical apex, OG/Twitter image, JSON-LD Organization and WebSite',
      accounts: ['signed-out'],
      covers: ['el:#splash-container'],
      async run({ a }) {
        a.ok(/<meta name="description"/i.test(HEAD), 'has meta description');
        a.ok(HEAD.includes('id="pixly-canonical"') && HEAD.includes('href="https://pixlynote.com/"'), 'canonical is https://pixlynote.com/');
        a.ok(!/rel="canonical"[^>]*www\.pixlynote\.com/.test(HEAD), 'canonical is not www');
        a.ok(/<meta name="robots"[^>]*content="index,follow"/i.test(HEAD), 'default robots is index,follow');
        a.ok(HEAD.includes('property="og:image"') && HEAD.includes('https://pixlynote.com/assets/og-image.png'), 'Open Graph image is the share asset');
        a.ok(HEAD.includes('name="twitter:card"') && HEAD.includes('summary_large_image'), 'Twitter card is summary_large_image');
        a.ok(HEAD.includes('name="twitter:image"') && HEAD.includes('https://pixlynote.com/assets/og-image.png'), 'Twitter image is the share asset');
        a.ok(HEAD.includes('property="og:url"') && HEAD.includes('content="https://pixlynote.com/"'), 'og:url is the apex');
        const m = HEAD.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
        a.ok(m, 'JSON-LD script is present');
        const data = JSON.parse(m[1]);
        const types = (data['@graph'] || []).map((n) => n['@type']);
        a.ok(types.includes('Organization'), 'JSON-LD includes Organization');
        a.ok(types.includes('WebSite'), 'JSON-LD includes WebSite');
        a.ok((data['@graph'] || []).every((n) => String(n.url || '').indexOf('www.pixlynote.com') === -1), 'JSON-LD urls are not www');
        const org = (data['@graph'] || []).find((n) => n['@type'] === 'Organization');
        a.ok(org && org.url === 'https://pixlynote.com/', 'Organization url is the apex');
        a.ok(fs.existsSync(path.join(ROOT, 'assets', 'og-image.png')), 'assets/og-image.png exists');
        const buf = fs.readFileSync(path.join(ROOT, 'assets', 'og-image.png'));
        a.ok(buf.length > 10000, 'share image is a real PNG, not an empty file');
        a.ok(buf[0] === 0x89 && buf[1] === 0x50, 'share image starts with a PNG signature');
        a.ok(/name="viewport"[^>]*width=device-width/.test(HEAD), 'viewport is set for mobile');
      }
    },
    {
      name: 'robots.txt allows public pages, lists the sitemap, and does not block /',
      accounts: ['signed-out'],
      async run({ a, page }) {
        a.ok(/User-agent:\s*\*/i.test(ROBOTS), 'robots.txt has a User-agent: * rule');
        a.ok(/Sitemap:\s*https:\/\/pixlynote\.com\/sitemap\.xml/.test(ROBOTS), 'robots.txt points at the apex sitemap');
        a.ok(!/Disallow:\s*\/\s*$/m.test(ROBOTS) && !/Disallow:\s*\/$/.test(ROBOTS.split('Allow:')[0] || ''), 'robots.txt does not Disallow /');
        a.ok(/Allow:\s*\/terms/.test(ROBOTS) && /Allow:\s*\/privacy/.test(ROBOTS), 'robots.txt allows /terms and /privacy');
        // Failure: a blanket Disallow of public legal pages would hide them.
        const disallow = ROBOTS.split('\n').filter((l) => /^\s*Disallow:/i.test(l)).map((l) => l.replace(/^\s*Disallow:\s*/i, '').trim());
        a.ok(!disallow.includes('/terms') && !disallow.includes('/privacy') && !disallow.includes('/'), 'public pages are not disallowed: ' + disallow.join(','));
        a.ok(disallow.includes('/feed') && disallow.includes('/explore'), 'app routes /feed and /explore are disallowed');

        const origin = originOf(page);
        const res = await get(origin + '/robots.txt');
        a.equal(res.status, 200, 'GET /robots.txt is 200, not a 404 HTML page');
        a.ok(/text\/plain/i.test(res.headers['content-type'] || ''), 'robots.txt is served as text/plain, got ' + res.headers['content-type']);
        a.ok(res.body.indexOf('Sitemap: https://pixlynote.com/sitemap.xml') !== -1, 'served robots.txt includes the sitemap line');
        a.ok(!/Page not found/i.test(res.body), 'robots.txt is not the GitHub Pages 404 HTML');
      }
    },
    {
      name: 'sitemap.xml lists only the public apex pages',
      accounts: ['signed-out'],
      async run({ a, page }) {
        a.ok(SITEMAP.includes('https://pixlynote.com/</loc>'), 'sitemap includes the homepage');
        a.ok(SITEMAP.includes('https://pixlynote.com/terms</loc>'), 'sitemap includes /terms');
        a.ok(SITEMAP.includes('https://pixlynote.com/privacy</loc>'), 'sitemap includes /privacy');
        a.ok(!/www\.pixlynote\.com/.test(SITEMAP), 'sitemap does not list www URLs');
        a.ok(!/\/feed</.test(SITEMAP) && !/\/explore</.test(SITEMAP), 'sitemap does not list private app routes');
        const locs = SITEMAP.match(/<loc>([^<]+)<\/loc>/g) || [];
        a.ok(SITEMAP.includes('https://pixlynote.com/child-safety</loc>'), 'sitemap includes /child-safety');
        a.ok(locs.length === 4, 'sitemap has exactly the four public URLs, got ' + locs.length + ': ' + locs.join(','));

        const origin = originOf(page);
        const res = await get(origin + '/sitemap.xml');
        a.equal(res.status, 200, 'GET /sitemap.xml is 200');
        a.ok(/xml/i.test(res.headers['content-type'] || ''), 'sitemap is served as XML, got ' + res.headers['content-type']);
        a.ok(!/Page not found/i.test(res.body), 'sitemap.xml is not the GitHub Pages 404 HTML');
      }
    },
    {
      name: 'terms and privacy trampoline pages have apex canonicals and share tags',
      accounts: ['signed-out'],
      async run({ a }) {
        a.ok(TERMS.includes('rel="canonical" href="https://pixlynote.com/terms"'), 'terms canonical is the apex /terms');
        a.ok(PRIVACY.includes('rel="canonical" href="https://pixlynote.com/privacy"'), 'privacy canonical is the apex /privacy');
        a.ok(!/www\.pixlynote\.com/.test(TERMS) && !/www\.pixlynote\.com/.test(PRIVACY), 'legal pages do not canonicalize to www');
        a.ok(TERMS.includes('content="index,follow"') && PRIVACY.includes('content="index,follow"'), 'legal pages are index,follow');
        a.ok(TERMS.includes('https://pixlynote.com/assets/og-image.png') && PRIVACY.includes('https://pixlynote.com/assets/og-image.png'), 'legal pages share the OG image');
        const termsIndex = fs.readFileSync(path.join(ROOT, 'terms', 'index.html'), 'utf8');
        const privacyIndex = fs.readFileSync(path.join(ROOT, 'privacy', 'index.html'), 'utf8');
        a.equal(termsIndex, TERMS, 'terms/index.html stays in sync with terms.html');
        a.equal(privacyIndex, PRIVACY, 'privacy/index.html stays in sync with privacy.html');
      }
    },
    {
      name: 'Signed-out home: index,follow and canonical https://pixlynote.com/',
      accounts: ['signed-out'],
      async run({ page, a }) {
        const s = await seoState(page);
        a.ok(!s.loggedIn, 'test is signed out');
        a.ok(s.robots === 'index,follow', 'signed-out home robots is index,follow, got ' + s.robots);
        a.equal(s.canonical, 'https://pixlynote.com/', 'canonical is the apex homepage');
        a.ok(s.ogUrl === 'https://pixlynote.com/', 'og:url is the apex homepage');
        a.ok(!/www\.pixlynote/.test(s.canonical + s.ogUrl), 'no www in runtime canonical/og:url');
        a.ok(/Pixlynote/.test(s.title), 'title still names Pixlynote: ' + s.title);
      }
    },
    {
      name: 'Public /terms stays indexable with the /terms canonical, even after sign-in',
      accounts: ['signed-out'],
      async run({ page, a, h }) {
        await page.goto(originOf(page) + '/terms', { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForFunction(() => typeof updatePixlySeo === 'function' && typeof performLogin === 'function', null, { timeout: 45000 });
        await page.evaluate(() => { if (typeof updatePixlySeo === 'function') updatePixlySeo(); });
        let s = await seoState(page);
        a.ok(s.robots === 'index,follow', 'signed-out /terms is index,follow, got ' + s.robots);
        a.equal(s.canonical, 'https://pixlynote.com/terms', 'canonical is /terms');
        a.ok(/Terms of Service/.test(s.title), 'title is Terms of Service, got ' + s.title);

        await h.loginAs(page, h.ACCOUNTS.personal);
        await page.evaluate(() => { if (typeof openLegalFromLocation === 'function') openLegalFromLocation(); if (typeof updatePixlySeo === 'function') updatePixlySeo(); });
        s = await seoState(page);
        a.ok(s.loggedIn, 'now signed in');
        a.ok(s.robots === 'index,follow', 'signed-in /terms stays index,follow (public legal page), got ' + s.robots);
        a.equal(s.canonical, 'https://pixlynote.com/terms', 'canonical stays /terms after sign-in');
      }
    },
    {
      name: 'Signed-in app (not a legal URL) is noindex,nofollow',
      accounts: ['personal'],
      async run({ page, a, h }) {
        await page.evaluate(() => {
          if (typeof closeTermsPoliciesModal === 'function') closeTermsPoliciesModal();
          if (typeof updatePixlySeo === 'function') updatePixlySeo();
        });
        const s = await seoState(page);
        a.ok(s.loggedIn, 'signed in');
        a.ok(s.robots === 'noindex,nofollow', 'signed-in app is noindex,nofollow, got ' + s.robots);
        a.equal(s.canonical, 'https://pixlynote.com/', 'canonical remains the apex, not a private path');
      }
    },
    {
      name: 'Failure: unknown app paths still 404; /@name is a 404 trampoline that boots the app',
      accounts: ['signed-out'],
      async run({ page, a }) {
        const origin = originOf(page);
        const feed = await get(origin + '/feed');
        const explore = await get(origin + '/explore');
        const profile = await get(origin + '/@bradley_hansen');
        const note = await get(origin + '/@bradley_hansen/note/n1');
        a.equal(feed.status, 404, '/feed stays 404, got ' + feed.status);
        a.equal(explore.status, 404, '/explore stays 404, got ' + explore.status);
        a.ok(/id="pixly-404-page"/.test(feed.body || '') && /Page not found/.test(feed.body || ''), '/feed is the real not-found page');
        a.ok(/id="pixly-404-page"/.test(explore.body || ''), '/explore is the real not-found page');
        a.equal(profile.status, 404, 'GitHub Pages serves /@bradley_hansen as HTTP 404 (custom 404.html), got ' + profile.status);
        a.ok((profile.body || '').indexOf('data-pixly-boot-profile') !== -1 && (profile.body || '').indexOf("fetch('/index.html'") !== -1,
          '/@bradley_hansen 404.html includes the profile boot trampoline');
        a.equal(note.status, 404, '/@user/note/id is also HTTP 404 with the trampoline, got ' + note.status);
        a.ok((note.body || '').indexOf("fetch('/index.html'") !== -1, '/@user/note/id 404.html includes the same boot trampoline');
        a.ok(!/www\.pixlynote/.test(INDEX.split('</head>')[0]), 'head still has no www canonical');
      }
    }
  ]
};
