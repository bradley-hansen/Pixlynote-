'use strict';
/**
 * 3-year inactivity disable (to-do #14): nightly check, meant to run from the worker's nightly scheduled handler
 * next to the Legacy Terms sweep (tools/legacy-terms/sweep.js). NOT DEPLOYED and NOT wired into the worker by this
 * branch. Pure logic; every side effect is injected (same pattern as the Legacy Terms sweep):
 *
 *   deps.getConfig()          -> { enabled } from config/inactivityDisable (admin read). Off unless enabled === true.
 *   deps.listUsers()          -> [{ username, data }] every users/* doc (admin query)
 *   deps.getUser(u)           -> users/{u} data or null (fresh re-read right before acting)
 *   deps.getPrivate(u)        -> users/{u}/private/account data (lastLoginAt is written there at every sign-in)
 *   deps.patchUser(u, fields) -> merge into users/{u} (fsPatchExisting)
 *   deps.log(entry)           -> optional audit log
 *
 * Disable: lastLoginAt is a valid time (number, > 0, not in the future) and now is at least
 * INACTIVITY_DISABLE_YEARS calendar years after it (addCalendarYears, UTC). It reuses the existing deactivation
 * fields, so the account is hidden everywhere exactly like any deactivated account:
 *   { deactivated: true, deactivatedAt: now, deactivationReason: 'inactivity', scheduledDeletionAt: null, lastUpdated: now }
 * No deletion date (nothing is ever deleted for inactivity), no email, no Stripe call (billing is untouched, as with a
 * self-deactivation), no refunds.
 * Fail safe: a missing, 0, non-number, invalid or future lastLoginAt, or a private doc that cannot be read, never
 * disables. Every account is re-read (public and private) right before the write; a sign-in since the list was read wins.
 * Already-deactivated accounts (any reason) are left alone. @pixlynote (the admin account) is never disabled, the same
 * exemption the Legacy Terms sweep has (isPending).
 * Restore: logging in records lastLoginAt and the app lifts the inactivity hold itself. If that write failed, this sweep
 * lifts it the next night: deactivationReason 'inactivity' and lastLoginAt after deactivatedAt -> deactivated false.
 */

const INACTIVITY_DISABLE_YEARS = 3;
const INACTIVITY_REASON = 'inactivity';

function errText(e) { return String((e && (e.code || e.message)) || e || 'error').slice(0, 300); }

// Same month/day/time, `years` later, in UTC. Feb 29 + 3 years -> Mar 1 (the later date, so never early).
function addCalendarYears(ms, years) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear() + years, d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}

function validLastLogin(v, now) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= now;
}

function isInactive(lastLoginAt, now) {
  if (!validLastLogin(lastLoginAt, now)) return false;
  return now >= addCalendarYears(lastLoginAt, INACTIVITY_DISABLE_YEARS);
}

function skipUsername(u) {
  return !u || u.indexOf('__') >= 0 || u.indexOf('@') >= 0 || u === 'pixlynote';
}

async function runInactivitySweep(deps, now) {
  now = typeof now === 'number' ? now : Date.now();
  const log = deps.log || (() => {});
  const out = { ran: false, skipped: '', checked: 0, disabled: 0, restored: 0, errors: [] };
  const cfg = (await deps.getConfig()) || {};
  if (cfg.enabled !== true) { out.skipped = 'disabled'; return out; }
  out.ran = true;
  const rows = (await deps.listUsers()) || [];
  for (const row of rows) {
    const u = row && String(row.username || '').trim().toLowerCase();
    if (skipUsername(u)) continue;
    const listed = (row && row.data) || {};
    const fail = (step, e) => { out.errors.push({ username: u, step, error: errText(e) }); log({ type: 'inactivity_error', username: u, step, error: errText(e), at: now }); };
    const holdLifted = listed.deactivated === true && listed.deactivationReason === INACTIVITY_REASON;
    if (listed.deactivated === true && !holdLifted) continue;
    out.checked++;
    let priv;
    try { priv = (await deps.getPrivate(u)) || {}; } catch (e) { fail('read_private', e); continue; }
    const last = priv.lastLoginAt;

    if (holdLifted) {
      // Signed in after the disable (the app's own restore write failed): restore now.
      if (!(validLastLogin(last, now) && last > (Number(listed.deactivatedAt) || 0))) continue;
      let d;
      try { d = await deps.getUser(u); } catch (e) { fail('read', e); continue; }
      if (!(d && d.deactivated === true && d.deactivationReason === INACTIVITY_REASON)) continue;
      const f = { deactivated: false, deactivatedAt: null, deactivationReason: null, scheduledDeletionAt: null, lastUpdated: now };
      try { await deps.patchUser(u, f); out.restored++; log({ type: 'inactivity_restored', username: u, at: now }); } catch (e) { fail('restore', e); }
      continue;
    }

    if (!isInactive(last, now)) continue;
    // Fresh re-read of both docs right before acting: a sign-in or a deactivation since the list was read wins.
    let d, p2;
    try { d = await deps.getUser(u); } catch (e) { fail('read', e); continue; }
    if (!d || d.deactivated === true) continue;
    try { p2 = (await deps.getPrivate(u)) || {}; } catch (e) { fail('read_private', e); continue; }
    if (!isInactive(p2.lastLoginAt, now)) continue;
    const f = { deactivated: true, deactivatedAt: now, deactivationReason: INACTIVITY_REASON, scheduledDeletionAt: null, lastUpdated: now };
    try {
      await deps.patchUser(u, f);
      out.disabled++;
      log({ type: 'inactivity_disabled', username: u, lastLoginAt: p2.lastLoginAt, at: now });
    } catch (e) { fail('disable', e); }
  }
  return out;
}

module.exports = { runInactivitySweep, addCalendarYears, isInactive, validLastLogin, INACTIVITY_DISABLE_YEARS, INACTIVITY_REASON };
