'use strict';
// POST /support/feedback on a patched copy of the LIVE Worker. EMAIL_MODE=test
// (or a mocked Resend fetch) so no real email is sent. Never production.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const h = require('../helpers/support-feedback-worker');

const REPO = path.resolve(__dirname, '..', '..');
const BASE = h.liveBase();
const skip = BASE ? false : 'no live Worker source on this machine (set SUPPORT_FEEDBACK_BASE)';
const ORIGIN = 'https://pixlynote.com';
const SUPPORT = 'support@pixlynote.com';
const GROKBOT = 'grokbot@pixlynote.com';
const realFetch = globalThis.fetch;

let mod, env, emails, outbound, patchedPath;

function reportPayload(extra) {
  return Object.assign({
    to: 'attacker@example.com',
    category: 'safety',
    message: 'Profile report: @rpt_ria\nReason: Spam\nDetails: junk\nProfile: https://pixlynote.com/@rpt_ria',
    username: 'grokbot_tester2',
    postId: '',
    postAuthor: 'rpt_ria',
    url: 'https://pixlynote.com/@rpt_ria',
  }, extra || {});
}

before(async () => {
  if (skip) return;
  const loaded = await h.loadPatchedWorker(BASE);
  mod = loaded.mod;
  patchedPath = loaded.out;
  const made = h.makeEnv(mod);
  env = made.env;
  emails = made.emails;
  outbound = made.outbound;
  globalThis.fetch = async (url, opts) => {
    outbound.push({ url: String(url), body: opts && opts.body, headers: opts && opts.headers });
    if (String(url).includes('api.resend.com')) {
      return new Response(JSON.stringify({ id: 'test-resend-id' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return realFetch(url, opts);
  };
});

after(() => {
  globalThis.fetch = realFetch;
  if (patchedPath) try { fs.unlinkSync(patchedPath); } catch (e) {}
});

function fresh() {
  emails.length = 0;
  outbound.length = 0;
  h.resetEnvGuard(mod, env);
  env.EMAIL_MODE = 'test';
  env.RESEND_API_KEY = '';
  env.ALLOW_LOCAL_ORIGINS = 'on';
}

test('patch: live base has no /support/feedback; patched Worker does', { skip }, () => {
  const live = fs.readFileSync(BASE, 'utf8');
  assert.ok(!live.includes('/support/feedback'), 'live Worker must still lack the route (rebase if it was added)');
  const out = fs.readFileSync(patchedPath, 'utf8');
  assert.ok(out.includes('if (path === "/support/feedback") return handleSupportFeedback('));
  assert.ok(out.includes('support_feedback: true'));
  assert.equal((out.match(/handleSupportFeedback/g) || []).length >= 2, true);
});

test('GET /health includes support_feedback: true', { skip }, async () => {
  fresh();
  const r = await h.callWorker(mod, env, '/health', { method: 'GET' });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.support_feedback, true);
  assert.equal(r.body.two_factor !== undefined, true, 'does not drop existing health flags');
});

test('POST /support/feedback success (EMAIL_MODE=test) returns {ok:true}, captures mail to support@, does not call Resend', { skip }, async () => {
  fresh();
  const r = await h.callWorker(mod, env, '/support/feedback', { body: reportPayload({ replyTo: 'reporter@example.com' }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.test, true);
  assert.equal(emails.length, 1, 'one captured email');
  assert.deepEqual(emails[0].to, [SUPPORT]);
  assert.equal(emails[0].reply_to, 'reporter@example.com');
  assert.ok(emails[0].subject.includes('Pixlynote profile report') && emails[0].subject.includes('@rpt_ria'), emails[0].subject);
  assert.ok(emails[0].html.includes('Profile report: @rpt_ria') && emails[0].html.includes('junk'));
  assert.ok(emails[0].html.includes('@grokbot_tester2'));
  assert.ok(!emails[0].html.includes('<script>'), 'no raw html from user in a script tag sense');
  assert.equal(outbound.filter((o) => String(o.url).includes('api.resend.com')).length, 0, 'Resend was not called in test mode');
  // client `to` must be ignored
  assert.ok(!JSON.stringify(emails[0]).includes('attacker@example.com'));
});

test('askGrokbot: true also addresses grokbot@pixlynote.com', { skip }, async () => {
  fresh();
  const r = await h.callWorker(mod, env, '/support/feedback', { body: reportPayload({ category: 'idea', message: 'Please add dark mode thanks', askGrokbot: true, url: '', postAuthor: '' }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(emails[0].to, [SUPPORT, GROKBOT]);
  assert.ok(emails[0].subject.startsWith('Pixlynote feedback (idea)'), emails[0].subject);
});

test('user HTML is escaped; bad profile URLs are dropped; escaped angle brackets in the body', { skip }, async () => {
  fresh();
  const r = await h.callWorker(mod, env, '/support/feedback', {
    body: reportPayload({
      message: 'Hi <img src=x onerror=alert(1)> & friends',
      url: 'javascript:alert(1)',
    }),
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(emails[0].html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!emails[0].html.includes('<img src=x'));
  assert.ok(!emails[0].html.includes('javascript:alert'));
});

test('FAILURE: short message and invalid reply-to are rejected and send nothing', { skip }, async () => {
  fresh();
  const short = await h.callWorker(mod, env, '/support/feedback', { body: reportPayload({ message: 'no' }) });
  assert.equal(short.status, 400);
  assert.equal(short.body.error, 'message_required');
  const bad = await h.callWorker(mod, env, '/support/feedback', { body: reportPayload({ replyTo: 'not-an-email' }) });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'invalid_reply_to');
  assert.equal(emails.length, 0);
});

test('FAILURE: unknown origin is rejected before send; local origin allowed only when ALLOW_LOCAL_ORIGINS=on', { skip }, async () => {
  fresh();
  const bad = await h.callWorker(mod, env, '/support/feedback', { body: reportPayload(), origin: 'https://evil.example' });
  assert.equal(bad.status, 403);
  assert.equal(bad.body.error, 'origin_not_allowed');
  assert.equal(emails.length, 0);
  const loc = await h.callWorker(mod, env, '/support/feedback', { body: reportPayload(), origin: 'http://127.0.0.1:8899' });
  assert.equal(loc.status, 200, JSON.stringify(loc.body));
  assert.equal(emails.length, 1);
  env.ALLOW_LOCAL_ORIGINS = '';
  emails.length = 0;
  const loc2 = await h.callWorker(mod, env, '/support/feedback', { body: reportPayload(), origin: 'http://127.0.0.1:8899' });
  assert.equal(loc2.status, 403);
  assert.equal(emails.length, 0);
});

test('FAILURE: when Resend would be used and the API fails, return 502 and the client can fall back', { skip }, async () => {
  fresh();
  env.EMAIL_MODE = '';
  env.RESEND_API_KEY = 're_test_fake';
  globalThis.fetch = async (url, opts) => {
    outbound.push({ url: String(url), body: opts && opts.body });
    if (String(url).includes('api.resend.com')) {
      return new Response(JSON.stringify({ message: 'down' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
    return realFetch(url, opts);
  };
  const r = await h.callWorker(mod, env, '/support/feedback', { body: reportPayload() });
  assert.equal(r.status, 502);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.error, 'send_failed');
  assert.equal(outbound.filter((o) => String(o.url).includes('api.resend.com')).length, 1);
  // capture still recorded the attempted payload before the failed send
  assert.equal(emails.length, 1);
  globalThis.fetch = async (url, opts) => {
    outbound.push({ url: String(url), body: opts && opts.body });
    if (String(url).includes('api.resend.com')) {
      return new Response(JSON.stringify({ id: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return realFetch(url, opts);
  };
});

test('success with a fake Resend key actually posts to Resend (captured), not to a random to: address', { skip }, async () => {
  fresh();
  env.EMAIL_MODE = '';
  env.RESEND_API_KEY = 're_test_fake';
  outbound.length = 0;
  emails.length = 0;
  const r = await h.callWorker(mod, env, '/support/feedback', { body: reportPayload({ to: 'other@example.com' }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.test, undefined);
  const sent = outbound.filter((o) => String(o.url).includes('api.resend.com'));
  assert.equal(sent.length, 1);
  const payload = JSON.parse(sent[0].body);
  assert.deepEqual(payload.to, [SUPPORT]);
  assert.ok(!JSON.stringify(payload).includes('other@example.com'));
});

test('rate limit: a sixth report from the same IP in an hour is 429 and sends nothing extra', { skip }, async () => {
  fresh();
  for (let i = 0; i < 5; i++) {
    const r = await h.callWorker(mod, env, '/support/feedback', { body: reportPayload({ message: 'Report number ' + i + ' xx' }), ip: '198.51.100.20' });
    assert.equal(r.status, 200, 'ok #' + i + ' ' + JSON.stringify(r.body));
  }
  assert.equal(emails.length, 5);
  const blocked = await h.callWorker(mod, env, '/support/feedback', { body: reportPayload({ message: 'Report number 5 xx' }), ip: '198.51.100.20' });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error, 'rate_limited');
  assert.equal(emails.length, 5);
});

test('GET /support/feedback is 405; POST unknown path is still 404 not_found', { skip }, async () => {
  fresh();
  const get = await h.callWorker(mod, env, '/support/feedback', { method: 'GET' });
  assert.equal(get.status, 405);
  const unk = await h.callWorker(mod, env, '/no-such-route', { body: { message: 'hello there' } });
  assert.equal(unk.status, 404);
  assert.equal(unk.body.error, 'not_found');
});
