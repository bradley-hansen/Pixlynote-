'use strict';
// 3-year inactivity disable nightly sweep (tools/inactivity/sweep.js). Pure unit tests with in-memory fakes:
// no Firestore, Stripe, Resend or network. Success and failure for every step.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const S = require(path.join(__dirname, '..', '..', 'tools', 'inactivity', 'sweep.js'));
const { runInactivitySweep, addCalendarYears, isInactive, INACTIVITY_DISABLE_YEARS } = S;

const NOW = Date.UTC(2030, 5, 15, 3, 0); // a nightly run
const YEARS3_AGO = Date.UTC(2027, 5, 15, 3, 0); // exactly 3 calendar years before NOW
function world(users, priv, opts) {
  opts = opts || {};
  const w = {
    config: Object.assign({ enabled: true }, opts.config || {}),
    users: JSON.parse(JSON.stringify(users)), priv: JSON.parse(JSON.stringify(priv || {})),
    patches: [], logs: [], calls: { list: 0, getPrivate: 0, getUser: 0 }, fail: Object.assign({}, opts.fail || {})
  };
  w.deps = {
    getConfig: async () => { if (w.fail.config) throw new Error('config read failed'); return w.config; },
    listUsers: async () => { w.calls.list++; if (w.fail.list) throw new Error('query failed'); return Object.entries(w.users).map(([username, data]) => ({ username, data: JSON.parse(JSON.stringify(data)) })); },
    getUser: async (u) => { w.calls.getUser++; if (w.fail.read === u) throw new Error('read failed'); if (w.beforeGetUser) w.beforeGetUser(u, w); return w.users[u] ? JSON.parse(JSON.stringify(w.users[u])) : null; },
    getPrivate: async (u) => { w.calls.getPrivate++; if (w.fail.priv === u) throw new Error('PERMISSION_DENIED private'); if (w.beforeGetPrivate) w.beforeGetPrivate(u, w); return w.priv[u] ? JSON.parse(JSON.stringify(w.priv[u])) : null; },
    patchUser: async (u, f) => { if (w.fail.patch && w.fail.patch(u, f)) throw new Error('PERMISSION_DENIED patch'); w.patches.push({ u, f }); Object.assign(w.users[u], JSON.parse(JSON.stringify(f))); },
    log: (e) => w.logs.push(e)
  };
  w.run = (now) => runInactivitySweep(w.deps, now === undefined ? NOW : now);
  return w;
}
const user = (u, extra) => Object.assign({ username: u, accountType: 'personal' }, extra || {});

test('constant: 3 calendar years; Feb 29 maps to Mar 1 (never early); exact boundary disables, 1 ms before does not', () => {
  assert.equal(INACTIVITY_DISABLE_YEARS, 3);
  assert.equal(addCalendarYears(Date.UTC(2027, 5, 15, 3, 0), 3), Date.UTC(2030, 5, 15, 3, 0));
  assert.equal(addCalendarYears(Date.UTC(2024, 1, 29, 12), 3), Date.UTC(2027, 2, 1, 12));
  assert.equal(isInactive(YEARS3_AGO, NOW), true, 'exactly 3 calendar years');
  assert.equal(isInactive(YEARS3_AGO + 1, NOW), false, '1 ms short of 3 years');
  // 3 * 365 days is NOT enough when a leap day is in between (2028 is a leap year).
  assert.equal(isInactive(NOW - 3 * 365 * 86400000, NOW), false, '3 x 365 days is short of 3 calendar years here');
});

test('sweep: off unless config enabled === true; a config read failure throws and writes nothing', async () => {
  const w = world({ a: user('a') }, { a: { lastLoginAt: YEARS3_AGO - 1 } }, { config: { enabled: false } });
  const r = await w.run();
  assert.equal(r.skipped, 'disabled'); assert.equal(w.calls.list, 0); assert.equal(w.patches.length, 0);
  const w2 = world({}, {}, { config: { enabled: 'true' } });
  assert.equal((await w2.run()).skipped, 'disabled');
  await assert.rejects(world({}, {}, { fail: { config: true } }).run());
  const w3 = world({ a: user('a') }, { a: { lastLoginAt: 1 } }, { fail: { list: true } });
  await assert.rejects(w3.run()); assert.equal(w3.patches.length, 0);
});

test('sweep: disables an account whose last login is 3+ calendar years ago with the existing deactivation fields (no deletion date, no email, no billing)', async () => {
  const w = world({ old: user('old', { scheduledDeletionAt: null }), biz: user('biz', { accountType: 'business' }) },
    { old: { lastLoginAt: YEARS3_AGO }, biz: { lastLoginAt: YEARS3_AGO - 400 * 86400000, stripeSubscriptionId: 'sub_1' } });
  const r = await w.run();
  assert.equal(r.disabled, 2);
  for (const u of ['old', 'biz']) {
    const d = w.users[u];
    assert.equal(d.deactivated, true); assert.equal(d.deactivationReason, 'inactivity');
    assert.equal(d.deactivatedAt, NOW); assert.equal(d.scheduledDeletionAt, null, 'never a deletion date');
  }
  assert.deepEqual(Object.keys(w.patches[0].f).sort(), ['deactivated', 'deactivatedAt', 'deactivationReason', 'lastUpdated', 'scheduledDeletionAt']);
  assert.ok(w.logs.some((l) => l.type === 'inactivity_disabled' && l.username === 'old'));
});

test('sweep FAIL SAFE: missing, 0, negative, string, NaN, future or recent lastLoginAt never disables; nor a missing private doc', async () => {
  const users = {}, priv = {};
  const cases = { none: undefined, zero: 0, neg: -5, str: String(YEARS3_AGO - 1), nan: NaN, inf: Infinity, future: NOW + 1000, recent: NOW - 86400000, almost: YEARS3_AGO + 60000, obj: { seconds: 1 } };
  for (const [u, v] of Object.entries(cases)) { users[u] = user(u); if (v !== undefined) priv[u] = { lastLoginAt: v }; }
  users.nopriv = user('nopriv');
  const w = world(users, priv);
  const r = await w.run();
  assert.equal(r.disabled, 0); assert.equal(w.patches.length, 0);
  assert.ok(Object.values(w.users).every((d) => !d.deactivated));
});

test('sweep FAIL SAFE: an unreadable private doc or user doc never disables (error reported, others still processed); a failed write is reported, not counted', async () => {
  const w = world({ a: user('a'), b: user('b'), c: user('c'), d: user('d') },
    { a: { lastLoginAt: YEARS3_AGO }, b: { lastLoginAt: YEARS3_AGO }, c: { lastLoginAt: YEARS3_AGO }, d: { lastLoginAt: YEARS3_AGO } },
    { fail: { priv: 'a', read: 'b', patch: (u) => u === 'c' } });
  const r = await w.run();
  assert.equal(r.disabled, 1, 'only d');
  assert.ok(!w.users.a.deactivated && !w.users.b.deactivated && !w.users.c.deactivated && w.users.d.deactivated === true);
  assert.deepEqual(r.errors.map((e) => e.username + ':' + e.step).sort(), ['a:read_private', 'b:read', 'c:disable']);
});

test('sweep: a sign-in between the list and the write wins (fresh re-read of the private doc); a deactivation in between is left alone', async () => {
  const w = world({ a: user('a'), b: user('b') }, { a: { lastLoginAt: YEARS3_AGO }, b: { lastLoginAt: YEARS3_AGO } });
  let seen = 0;
  w.beforeGetPrivate = (u, ww) => { if (u === 'a' && ++seen === 2) ww.priv.a.lastLoginAt = NOW - 1000; };
  w.beforeGetUser = (u, ww) => { if (u === 'b') Object.assign(ww.users.b, { deactivated: true, deactivatedAt: NOW - 5, scheduledDeletionAt: NOW + 30 * 86400000 }); };
  const r = await w.run();
  assert.equal(r.disabled, 0);
  assert.ok(!w.users.a.deactivated, 'logged in just now: stays active');
  assert.equal(w.users.b.deactivationReason, undefined, 'self-deactivation untouched'); assert.equal(w.users.b.scheduledDeletionAt, NOW + 30 * 86400000);
});

test('sweep: already deactivated (self, terms, declined) accounts and @pixlynote, placeholder ids are never touched', async () => {
  const w = world({
    self: user('self', { deactivated: true, deactivatedAt: 1, scheduledDeletionAt: NOW + 5 }),
    terms: user('terms', { deactivated: true, deactivationReason: 'terms', deactivatedAt: 1, scheduledDeletionAt: NOW + 5 }),
    pixlynote: user('pixlynote', { accountType: 'business' }),
    'x__y': user('x__y')
  }, { self: { lastLoginAt: 1000 }, terms: { lastLoginAt: 1000 }, pixlynote: { lastLoginAt: 1000 }, 'x__y': { lastLoginAt: 1000 } });
  const r = await w.run();
  assert.equal(r.disabled + r.restored, 0); assert.equal(w.patches.length, 0);
  assert.equal(w.calls.getPrivate, 0, 'not even read');
});

test('sweep restore: an inactivity hold is lifted when lastLoginAt is after the disable (the app\'s own restore failed); not before; a failed write is reported', async () => {
  const w = world({
    back: user('back', { deactivated: true, deactivationReason: 'inactivity', deactivatedAt: NOW - 10 * 86400000 }),
    still: user('still', { deactivated: true, deactivationReason: 'inactivity', deactivatedAt: NOW - 10 * 86400000 }),
    broken: user('broken', { deactivated: true, deactivationReason: 'inactivity', deactivatedAt: NOW - 10 * 86400000 })
  }, { back: { lastLoginAt: NOW - 86400000 }, still: { lastLoginAt: YEARS3_AGO - 86400000 }, broken: { lastLoginAt: NOW - 86400000 } },
  { fail: { patch: (u) => u === 'broken' } });
  const r = await w.run();
  assert.equal(r.restored, 1);
  assert.equal(w.users.back.deactivated, false); assert.equal(w.users.back.deactivationReason, null);
  assert.equal(w.users.still.deactivated, true, 'no sign-in since: stays disabled (and is not re-disabled)');
  assert.equal(w.users.broken.deactivated, true);
  assert.deepEqual(r.errors.map((e) => e.username + ':' + e.step), ['broken:restore']);
  assert.equal(r.disabled, 0);
});

test('sweep: idempotent, a second night changes nothing', async () => {
  const w = world({ a: user('a') }, { a: { lastLoginAt: YEARS3_AGO - 1 } });
  assert.equal((await w.run()).disabled, 1);
  const n = w.patches.length;
  const r2 = await w.run(NOW + 86400000);
  assert.equal(r2.disabled + r2.restored, 0); assert.equal(w.patches.length, n);
});
