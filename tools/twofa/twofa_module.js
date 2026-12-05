// ---------- Two-factor sign-in (authenticator app, RFC 6238 TOTP) and passkeys (WebAuthn) — to-do #3 ----------
// Authenticator app and backup codes are free. Text message (SMS) codes go through Twilio Verify (paid per code);
// SMS_MODE=test (staging/tests only) keeps hashed codes in the Guard and never calls Twilio.
// - SMS 2FA texts only the US number already on the profile (users/{u}/private/account.phone), read here, never sent
//   by the page. If that number is removed or changed, SMS turns off on the next check (see tfaSmsReconcile).
// - Secrets live in authFactors/{uid}. Firestore rules deny every client (the owner, delegates and @pixlynote);
//   only this Worker (service account) reads or writes it. Responses never include a stored secret.
// - "2FA is on" is the Firebase Auth custom claim pxtfa on the account (set and cleared only here).
// - A session that proved a code, a backup code, a passkey, or a linked Google sign-in on a trusted device gets pxmfa
//   in a custom token minted here. Firestore rules treat a pxtfa account without pxmfa as signed out.
//   Trusted devices: after a Pixlynote 2FA code succeeds, /2fa/verify may store the SHA-256 of a random per-uid
//   device token (pxtd1:uid:token) in authFactors. /google/login mints pxmfa without a code only when that hash
//   matches. A new or cleared device must pass 2FA once. The raw token is never stored on the server.
const TFA_ISSUER = "Pixlynote";
const TFA_STEP = 30, TFA_DIGITS = 6, TFA_WINDOW = 1, TFA_DEVICE_MAX = 10;
const TFA_PENDING_TTL = 10 * 60 * 1000, PK_CHALLENGE_TTL = 5 * 60 * 1000;
const TFA_BACKUP_COUNT = 10, PK_MAX = 10;
const TFA_B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TFA_BACKUP_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

function tfaB32Encode(bytes) {
  let bits = 0, val = 0, out = "";
  for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += TFA_B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += TFA_B32[(val << (5 - bits)) & 31];
  return out;
}
function tfaB32Decode(s) {
  const clean = String(s || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, val = 0; const out = [];
  for (const ch of clean) { val = (val << 5) | TFA_B32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return new Uint8Array(out);
}
function tfaB64uDecode(s) {
  const t = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(t + "===".slice((t.length + 3) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}
function tfaRandom(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return a; }
function tfaEq(a, b) {
  a = String(a); b = String(b);
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
function tfaBytesEq(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; }
async function tfaHotp(keyBytes, counter) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const msg = new Uint8Array(8); let c = counter;
  for (let i = 7; i >= 0; i--) { msg[i] = c & 255; c = Math.floor(c / 256); }
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** TFA_DIGITS).padStart(TFA_DIGITS, "0");
}
// The matched time step, or -1. A step at or below lastStep is refused, so each code works only once.
async function tfaTotpMatch(secretB32, code, lastStep) {
  if (!/^\d{6}$/.test(String(code || ""))) return -1;
  const key = tfaB32Decode(secretB32);
  if (key.length < 10) return -1;
  const t = Math.floor(Date.now() / 1000 / TFA_STEP);
  for (let d = -TFA_WINDOW; d <= TFA_WINDOW; d++) {
    const s = t + d;
    if (s <= Number(lastStep || 0)) continue;
    if (tfaEq(await tfaHotp(key, s), code)) return s;
  }
  return -1;
}
const tfaNormBackup = c => String(c || "").toLowerCase().replace(/[^a-z0-9]/g, "");
async function tfaBackupHash(uid, code) { return sha256("pxbk1:" + uid + ":" + tfaNormBackup(code)); }
async function tfaDeviceHash(uid, token) { return sha256("pxtd1:" + uid + ":" + String(token || "")); }
function tfaDeviceTokenOk(t) { return /^[A-Za-z0-9_-]{43}$/.test(String(t || "")); }
function tfaTrustUpsert(list, hash) {
  const now = Date.now();
  const out = (Array.isArray(list) ? list : []).filter(d => d && d.h);
  const i = out.findIndex(d => tfaEq(d.h, hash));
  if (i >= 0) { out[i].lastUsedAt = now; return out; }
  out.push({ h: hash, createdAt: now, lastUsedAt: now });
  if (out.length > TFA_DEVICE_MAX) {
    out.sort((a, b) => Number(a.lastUsedAt || 0) - Number(b.lastUsedAt || 0));
    return out.slice(out.length - TFA_DEVICE_MAX);
  }
  return out;
}
function tfaBackupCodes() {
  const out = [];
  while (out.length < TFA_BACKUP_COUNT) {
    const r = tfaRandom(8); let s = "";
    for (const b of r) s += TFA_BACKUP_ALPHABET[b % TFA_BACKUP_ALPHABET.length];
    const code = s.slice(0, 4) + "-" + s.slice(4);
    if (!out.includes(code)) out.push(code);
  }
  return out;
}

// ---- Firebase Auth: who is calling, the pxtfa claim, custom tokens ----
function tfaJwtPayload(t) { try { return JSON.parse(new TextDecoder().decode(tfaB64uDecode(String(t).split(".")[1]))); } catch (e) { return {}; } }
// Firebase ID tokens are checked here the way Firebase documents it (Google's securetoken keys + aud/iss/exp/iat/auth_time/sub),
// then the account is read with the service account (disabled accounts and tokens issued before a revoke are refused).
// accounts:lookup?key=<public web key> can't be used from the Worker: that key only works for requests coming from the
// site's own pages (Google answers 403 API_KEY_HTTP_REFERRER_BLOCKED), which made every fresh login look logged out.
// Bad or old token -> "" (401 unauthorized). Google keys or the account lookup unreachable -> throws (500, "not available").
const TFA_JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const TFA_SKEW = 300;
let tfaJwksCache = { keys: null, until: 0 };
async function tfaJwks(force) {
  const now = Date.now();
  if (!force && tfaJwksCache.keys && now < tfaJwksCache.until) return tfaJwksCache.keys;
  const r = await fetch(TFA_JWKS_URL);
  if (!r.ok) throw new Error("jwks " + r.status);
  const d = await r.json();
  if (!d || !Array.isArray(d.keys) || !d.keys.length) throw new Error("jwks empty");
  const m = /max-age=(\d+)/.exec(r.headers.get("Cache-Control") || "");
  const ttl = Math.min(Math.max(m ? Number(m[1]) : 3600, 60), 6 * 3600) * 1000;
  tfaJwksCache = { keys: d.keys, until: now + ttl };
  return d.keys;
}
async function tfaUserLookup(env, uid) {
  const p = env.FIREBASE_PROJECT_ID || "pixlynote";
  const bearer = await googleAccessToken(env);
  const r = await fetch(`${tfaAuthBase(env)}/v1/projects/${p}/accounts:lookup`, { method: "POST", headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" }, body: JSON.stringify({ localId: [uid] }) });
  if (!r.ok) throw new Error("lookup " + r.status);
  const d = await r.json();
  return d && Array.isArray(d.users) ? d.users[0] || null : null;
}
async function tfaVerifyIdToken(env, t) {
  if (env.AUTH_EMULATOR_BASE) return verifyFirebaseIdToken(env, t); // emulator tokens are unsigned; the emulator checks them
  if (typeof t !== "string" || t.length < 20 || t.length > 4096) return "";
  const parts = t.split(".");
  if (parts.length !== 3) return "";
  let h, c;
  try { h = JSON.parse(new TextDecoder().decode(tfaB64uDecode(parts[0]))); c = JSON.parse(new TextDecoder().decode(tfaB64uDecode(parts[1]))); } catch (e) { return ""; }
  if (!h || !c || h.alg !== "RS256" || typeof h.kid !== "string" || !h.kid) return "";
  const p = env.FIREBASE_PROJECT_ID || "pixlynote";
  const now = Math.floor(Date.now() / 1000);
  const num = v => typeof v === "number" && isFinite(v);
  if (c.aud !== p || c.iss !== "https://securetoken.google.com/" + p) return "";
  if (typeof c.sub !== "string" || !c.sub || c.sub.length > 128) return "";
  if (!num(c.exp) || c.exp <= now) return "";
  if (!num(c.iat) || c.iat > now + TFA_SKEW) return "";
  if (!num(c.auth_time) || c.auth_time > now + TFA_SKEW) return "";
  let keys = await tfaJwks(false);
  let jwk = keys.find(k => k && k.kid === h.kid);
  if (!jwk) { keys = await tfaJwks(true); jwk = keys.find(k => k && k.kid === h.kid); }
  if (!jwk || jwk.kty !== "RSA") return "";
  let ok = false;
  try {
    const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, tfaB64uDecode(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
  } catch (e) { ok = false; }
  if (!ok) return "";
  const u = await tfaUserLookup(env, c.sub);
  if (!u || u.localId !== c.sub || u.disabled === true) return "";
  const validSince = Number(u.validSince || 0);
  if (validSince && c.auth_time < validSince) return "";
  return c.sub;
}
// null: not signed in (401). { down: true }: the check itself couldn't run (503, "not available right now").
async function tfaCaller(env, body) {
  const t = typeof body.idToken === "string" ? body.idToken : "";
  let uid = "";
  try { uid = await tfaVerifyIdToken(env, t); } catch (e) { return { down: true }; }
  if (!uid) return null;
  const c = tfaJwtPayload(t);
  if (c.sub && c.sub !== uid) return null;
  if (c.firebase && c.firebase.sign_in_provider === "anonymous") return null;
  return { uid, mfa: c.pxmfa === true, tfaClaim: c.pxtfa === true, provider: (c.firebase && c.firebase.sign_in_provider) || "", authTime: Number(c.auth_time) || 0 };
}
function tfaAuthBase(env) {
  return env.AUTH_EMULATOR_BASE ? env.AUTH_EMULATOR_BASE.replace(/\/+$/, "") + "/identitytoolkit.googleapis.com" : "https://identitytoolkit.googleapis.com";
}
async function tfaAdminLookup(env, uid) {
  const p = env.FIREBASE_PROJECT_ID || "pixlynote";
  const bearer = env.AUTH_EMULATOR_BASE ? "owner" : await googleAccessToken(env);
  const r = await fetch(`${tfaAuthBase(env)}/v1/projects/${p}/accounts:lookup`, { method: "POST", headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" }, body: JSON.stringify({ localId: [uid] }) });
  if (!r.ok) return null;
  const d = await r.json().catch(() => ({}));
  return d && Array.isArray(d.users) ? d.users[0] || null : null;
}
// Sets or clears pxtfa without touching any other custom claim on the account.
async function tfaSetClaim(env, uid, on) {
  try {
    const u = await tfaAdminLookup(env, uid);
    if (!u) return false;
    let attrs = {};
    try { attrs = JSON.parse(u.customAttributes || "{}") || {}; } catch (e) { attrs = {}; }
    if (on) attrs.pxtfa = true; else delete attrs.pxtfa;
    return await authAdminUpdate(env, uid, { customAttributes: JSON.stringify(attrs) });
  } catch (e) { return false; }
}
async function tfaCustomToken(env, uid) {
  const now = Math.floor(Date.now() / 1000);
  const aud = "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit";
  const enc = o => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const claims = { pxmfa: true };
  if (env.AUTH_EMULATOR_BASE) {
    // The Auth emulator accepts unsigned custom tokens (tests only).
    return enc({ alg: "none", typ: "JWT" }) + "." + enc({ iss: "worker@pixlynote.test", sub: "worker@pixlynote.test", aud, iat: now, exp: now + 300, uid, claims }) + ".";
  }
  const sa = JSON.parse(env.FIREBASE_SA_JSON);
  const unsigned = enc({ alg: "RS256", typ: "JWT" }) + "." + enc({ iss: sa.client_email, sub: sa.client_email, aud, iat: now, exp: now + 300, uid, claims });
  const pem = String(sa.private_key || "").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)));
  return unsigned + "." + b64url(sig);
}
function tfaAdminReady(env) { return !!(env.FIREBASE_SA_JSON || env.AUTH_EMULATOR_BASE); }

// ---- authFactors/{uid} (service account only), with an updateTime precondition so a code is used once ----
async function afGet(env, uid) {
  const p = env.FIREBASE_PROJECT_ID || "pixlynote";
  const token = await fsAdminToken(env);
  const r = await fetch(`${fsBase(env)}/v1/projects/${p}/databases/(default)/documents/authFactors/${encodeURIComponent(uid)}`, { headers: { Authorization: "Bearer " + token } });
  if (r.status === 404) return { f: {}, updateTime: null };
  if (!r.ok) throw new Error("af_get " + r.status);
  const d = await r.json();
  const f = {};
  for (const [k, v] of Object.entries(d.fields || {})) f[k] = fsVal(v);
  return { f, updateTime: d.updateTime || null };
}
// set: fields to write; del: fields to remove. Uses documents:commit with a precondition (the document must be
// unchanged since afGet), so a code, backup code or challenge can only be used once even with two requests at once.
// Returns false when someone else changed the doc first.
async function afWrite(env, uid, set, del, updateTime, unconditional) {
  const p = env.FIREBASE_PROJECT_ID || "pixlynote";
  const token = await fsAdminToken(env);
  const name = `projects/${p}/databases/(default)/documents/authFactors/${uid}`;
  const fields = {};
  for (const [k, v] of Object.entries(set)) fields[k] = firestoreValue(v);
  const write = { update: { name, fields }, updateMask: { fieldPaths: [...Object.keys(set), ...(del || [])] } };
  if (!unconditional) write.currentDocument = updateTime ? { updateTime } : { exists: false };
  const r = await fetch(`${fsBase(env)}/v1/projects/${p}/databases/(default)/documents:commit`, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ writes: [write] }) });
  if (r.status === 400 || r.status === 409 || r.status === 412) return false;
  if (!r.ok) throw new Error("af_write " + r.status);
  return true;
}
function afList(f, k) { try { const v = JSON.parse(f[k] || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
const pkPublic = list => list.map(k => ({ id: k.id, name: k.name, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt || 0 }));
async function tfaUsernameOf(env, uid) {
  const idx = await fsGetDocAdmin(env, "uidIndex/" + encodeURIComponent(uid));
  const u = idx ? String(fsVal(idx.username) || "") : "";
  if (!USER_RE.test(u)) return "";
  const doc = await fsGetDocAdmin(env, "users/" + encodeURIComponent(u));
  return doc && fsVal(doc.uid) === uid ? u : "";
}
async function tfaLimit(env, req, uid, kind) {
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const guard = env.GUARD.get(env.GUARD.idFromName("global"));
  const rules = [{ k: `tfa:${kind}:ip:${ip}`, limit: 60, win: 900 }];
  if (uid) rules.push({ k: `tfa:${kind}:uid:${uid}`, limit: 10, win: 900 });
  return (await guard.hit(rules)).ok;
}
// A password-only session on a 2FA account must not add or remove factors (it could add a passkey and skip 2FA).
const tfaOn = f => !!(f.totpSecret || f.smsOn === true);
const tfaNeedsMfa = (who, f) => (who.tfaClaim || tfaOn(f)) && !who.mfa;

// ---- Text message (SMS) codes ----
const TFA_SMS_FIELDS = ["smsOn", "smsPhoneHash", "smsMasked", "smsEnabledAt"];
const TFA_SMS_RESEND_SECONDS = 30;
const tfaSmsMask = e164 => { const d = String(e164 || "").replace(/\D/g, "").slice(-4); return d.length === 4 ? "(•••) •••-" + d : ""; };
async function tfaSmsPhoneHash(uid, e164) { return sha256("pxsms1:" + uid + ":" + e164); }
const tfaSmsTest = env => env.SMS_MODE === "test";
function tfaSmsTtl(env) { const n = Number(env.TFA_SMS_TTL_MS); return tfaSmsTest(env) && n > 0 && n < 10 * 60 * 1000 ? n : 10 * 60 * 1000; }
// The phone number on the caller's own profile (never one from the request). Throws when Firestore can't be read,
// so a read problem never turns SMS off.
async function tfaProfilePhone(env, uid) {
  const username = await tfaUsernameOf(env, uid);
  if (!username) return { username: "", raw: "", e164: "" };
  const enc = encodeURIComponent(username);
  const priv = await fsGetDocAdmin(env, `users/${enc}/private/account`);
  let raw = priv ? String(fsVal(priv.phone) || "") : "";
  if (!priv) { const pub = await fsGetDocAdmin(env, "users/" + enc); raw = pub ? String(fsVal(pub.phone) || "") : ""; }
  raw = raw.trim();
  const n = raw ? normalizeUsE164(raw) : { ok: false };
  return { username, raw, e164: n.ok ? n.phone : "" };
}
// SMS on, but the profile number was removed or changed: SMS turns off. With the authenticator app on, the app and the
// backup codes keep working. If SMS was the only method, 2FA turns off entirely (pxtfa cleared) so nobody is locked out.
// Returns { f, updateTime, phone, off } where off is "phone_removed" / "phone_changed" when SMS was just turned off.
async function tfaSmsReconcile(env, uid, f, updateTime) {
  const phone = await tfaProfilePhone(env, uid);
  if (f.smsOn !== true) return { f, updateTime, phone, off: null };
  if (phone.e164 && tfaEq(await tfaSmsPhoneHash(uid, phone.e164), f.smsPhoneHash || "")) return { f, updateTime, phone, off: null };
  const reason = phone.e164 ? "phone_changed" : "phone_removed";
  for (let i = 0; i < 3; i++) {
    const keepApp = !!f.totpSecret;
    const del = keepApp ? TFA_SMS_FIELDS.slice() : [...TFA_SMS_FIELDS, "backup", "trustedGoogle"];
    if (await afWrite(env, uid, { smsOffReason: reason, smsOffAt: Date.now(), updatedAt: Date.now() }, del, updateTime)) {
      if (!keepApp) await tfaSetClaim(env, uid, false);
      const fresh = await afGet(env, uid);
      return { f: fresh.f, updateTime: fresh.updateTime, phone, off: reason };
    }
    const again = await afGet(env, uid); f = again.f; updateTime = again.updateTime;
    if (f.smsOn !== true) return { f, updateTime, phone, off: null };
  }
  throw new Error("sms_reconcile");
}
async function tfaSmsStart(env, uid, e164) {
  if (tfaSmsTest(env)) {
    const guard = env.GUARD.get(env.GUARD.idFromName("global"));
    const key = await sha256("tfasms:" + uid + ":" + e164);
    const code = randomCode();
    await guard.putCode(key, "tfa_sms", await sha256(key + ":" + code), Date.now() + tfaSmsTtl(env));
    return { ok: true, test: true, debug_code: code };
  }
  if (!twilioConfigured(env)) return { ok: false, status: 503, error: "sms_unavailable" };
  const r = await twilioVerifyStart(env, e164);
  if (r.ok) return { ok: true };
  const code = r.twilio_code;
  return { ok: false, status: code === 60203 ? 429 : code === 60410 ? 403 : 502, error: code === 60203 ? "rate_limited" : code === 60410 ? "sms_blocked" : "send_failed" };
}
// { valid: true } or { valid: false, error: wrong_code | code_expired | too_many_attempts | check_failed }
async function tfaSmsCheck(env, uid, e164, code) {
  if (tfaSmsTest(env)) {
    const guard = env.GUARD.get(env.GUARD.idFromName("global"));
    const key = await sha256("tfasms:" + uid + ":" + e164);
    const r = await guard.checkCode(key, await sha256(key + ":" + code));
    if (r.valid) return { valid: true };
    return { valid: false, error: r.error === "expired" ? "code_expired" : r.error === "too_many_attempts" ? "too_many_attempts" : "wrong_code" };
  }
  if (!twilioConfigured(env)) return { valid: false, error: "sms_unavailable" };
  const r = await twilioVerifyCheck(env, e164, code);
  if (r.valid) return { valid: true };
  return { valid: false, error: r.error === "expired" ? "code_expired" : r.twilio_code === 60202 ? "too_many_attempts" : r.error === "check_failed" ? "check_failed" : "wrong_code" };
}
function tfaSmsPublic(f, phone, test) {
  return {
    available: !!phone.e164, enabled: f.smsOn === true, phone: phone.e164 ? tfaSmsMask(phone.e164) : (f.smsMasked || ""),
    usOnly: !!phone.raw && !phone.e164, offReason: f.smsOn === true ? "" : String(f.smsOffReason || ""), offAt: Number(f.smsOffAt || 0), test: !!test,
  };
}
// Sends a code to the profile number: an enrollment code when SMS is off (the session must have passed 2FA if 2FA is on),
// otherwise a sign-in / turn-off code to the enrolled number. Limits: IP 5/hour 15/day, phone and account 3/hour 10/day,
// and one send per 30 seconds per account (the page shows the same resend cooldown).
async function handleTfaSmsSend(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  const who = await tfaCaller(env, body);
  if (who && who.down) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  if (!who) return json({ ok: false, error: "unauthorized" }, 401, cors);
  let st;
  try { const g = await afGet(env, who.uid); st = await tfaSmsReconcile(env, who.uid, g.f, g.updateTime); }
  catch (e) { return json({ ok: false, error: "two_factor_unavailable" }, 503, cors); }
  if (st.off) return json({ ok: false, error: "sms_off", reason: st.off, twoFactorOn: tfaOn(st.f) }, 409, cors);
  if (!st.phone.e164) return json({ ok: false, error: st.phone.raw ? "us_only" : "no_phone" }, 409, cors);
  if (st.f.smsOn !== true && tfaNeedsMfa(who, st.f)) return json({ ok: false, error: "verify_first" }, 403, cors);
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const guard = env.GUARD.get(env.GUARD.idFromName("global"));
  const phoneKey = await sha256("tfasms:" + st.phone.e164);
  const rl = await guard.hit([
    { k: `tfasms:cool:${who.uid}`, limit: 1, win: TFA_SMS_RESEND_SECONDS },
    { k: `tfasms:ip:h:${ip}`, limit: 5, win: HOUR },
    { k: `tfasms:ip:d:${ip}`, limit: 15, win: DAY },
    { k: `tfasms:ph:h:${phoneKey}`, limit: 3, win: HOUR },
    { k: `tfasms:ph:d:${phoneKey}`, limit: 10, win: DAY },
    { k: `tfasms:uid:h:${who.uid}`, limit: 3, win: HOUR },
    { k: `tfasms:uid:d:${who.uid}`, limit: 10, win: DAY },
  ]);
  if (!rl.ok) return json({ ok: false, error: "rate_limited", retryAfter: rl.retryAfter }, 429, { ...cors, "Retry-After": String(rl.retryAfter) });
  const s = await tfaSmsStart(env, who.uid, st.phone.e164);
  if (!s.ok) return json({ ok: false, error: s.error }, s.status || 502, cors);
  const out = { ok: true, sent: true, phone: tfaSmsMask(st.phone.e164), resendAfter: TFA_SMS_RESEND_SECONDS, purpose: st.f.smsOn === true ? "sign_in" : "enroll" };
  if (s.test) { out.test = true; out.debug_code = s.debug_code; }
  return json(out, 200, cors);
}
// Turns SMS on with a code texted to the profile number. Backup codes are created only when 2FA was off.
async function handleTfaSmsEnable(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  const who = await tfaCaller(env, body);
  if (who && who.down) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  if (!who) return json({ ok: false, error: "unauthorized" }, 401, cors);
  if (!(await tfaLimit(env, req, who.uid, "code"))) return json({ ok: false, error: "rate_limited" }, 429, cors);
  let st;
  try { const g = await afGet(env, who.uid); st = await tfaSmsReconcile(env, who.uid, g.f, g.updateTime); }
  catch (e) { return json({ ok: false, error: "two_factor_unavailable" }, 503, cors); }
  const f = st.f;
  if (f.smsOn === true) return json({ ok: false, error: "already_on" }, 409, cors);
  if (tfaNeedsMfa(who, f)) return json({ ok: false, error: "verify_first" }, 403, cors);
  if (!st.phone.e164) return json({ ok: false, error: st.phone.raw ? "us_only" : "no_phone" }, 409, cors);
  const code = String(body.code || body.smsCode || "").trim();
  if (!/^\d{6}$/.test(code)) return json({ ok: false, error: "wrong_code" }, 400, cors);
  const chk = await tfaSmsCheck(env, who.uid, st.phone.e164, code);
  if (!chk.valid) return json({ ok: false, error: chk.error }, chk.error === "sms_unavailable" ? 503 : 400, cors);
  const customToken = await tfaCustomToken(env, who.uid);
  const wasOn = tfaOn(f);
  const codes = wasOn ? null : tfaBackupCodes();
  const set = { smsOn: true, smsPhoneHash: await tfaSmsPhoneHash(who.uid, st.phone.e164), smsMasked: tfaSmsMask(st.phone.e164), smsEnabledAt: Date.now(), username: st.phone.username, updatedAt: Date.now() };
  if (codes) { const hashes = []; for (const c of codes) hashes.push(await tfaBackupHash(who.uid, c)); set.backup = JSON.stringify(hashes); }
  if (!(await afWrite(env, who.uid, set, ["smsOffReason", "smsOffAt"], st.updateTime))) return json({ ok: false, error: "try_again" }, 409, cors);
  if (!wasOn && !(await tfaSetClaim(env, who.uid, true))) {
    await afWrite(env, who.uid, { updatedAt: Date.now() }, [...TFA_SMS_FIELDS, "backup"], null, true).catch(() => {});
    return json({ ok: false, error: "save_failed" }, 502, cors);
  }
  return json({ ok: true, customToken, backupCodes: codes, phone: set.smsMasked }, 200, cors);
}

async function handleTfaStatus(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  const who = await tfaCaller(env, body);
  if (who && who.down) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  if (!who) return json({ ok: false, error: "unauthorized" }, 401, cors);
  let { f, updateTime } = await afGet(env, who.uid);
  let sms = null, smsTurnedOff = "";
  try {
    const st = await tfaSmsReconcile(env, who.uid, f, updateTime);
    f = st.f; smsTurnedOff = st.off || ""; sms = tfaSmsPublic(f, st.phone, tfaSmsTest(env));
  } catch (e) { sms = { available: false, enabled: f.smsOn === true, phone: f.smsMasked || "", usOnly: false, offReason: "", offAt: 0, error: true }; }
  return json({ ok: true, totp: !!f.totpSecret, twoFactorOn: tfaOn(f), backupCodesLeft: tfaOn(f) ? afList(f, "backup").length : 0, passkeys: pkPublic(afList(f, "passkeys")), sms, smsTurnedOff, sessionVerified: who.mfa }, 200, cors);
}
async function handleTfaSetup(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  const who = await tfaCaller(env, body);
  if (who && who.down) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  if (!who) return json({ ok: false, error: "unauthorized" }, 401, cors);
  if (!(await tfaLimit(env, req, who.uid, "setup"))) return json({ ok: false, error: "rate_limited" }, 429, cors);
  const username = await tfaUsernameOf(env, who.uid);
  if (!username) return json({ ok: false, error: "no_account" }, 404, cors);
  const { f, updateTime } = await afGet(env, who.uid);
  if (f.totpSecret) return json({ ok: false, error: "already_on" }, 409, cors);
  if (tfaNeedsMfa(who, f)) return json({ ok: false, error: "verify_first" }, 403, cors);
  const secret = tfaB32Encode(tfaRandom(20));
  if (!(await afWrite(env, who.uid, { totpPending: secret, totpPendingExp: Date.now() + TFA_PENDING_TTL, username, updatedAt: Date.now() }, [], updateTime))) return json({ ok: false, error: "try_again" }, 409, cors);
  const label = encodeURIComponent(TFA_ISSUER + ":" + username);
  return json({ ok: true, secret, otpauth: `otpauth://totp/${label}?secret=${secret}&issuer=${TFA_ISSUER}&algorithm=SHA1&digits=${TFA_DIGITS}&period=${TFA_STEP}` }, 200, cors);
}
async function handleTfaEnable(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  const who = await tfaCaller(env, body);
  if (who && who.down) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  if (!who) return json({ ok: false, error: "unauthorized" }, 401, cors);
  if (!(await tfaLimit(env, req, who.uid, "code"))) return json({ ok: false, error: "rate_limited" }, 429, cors);
  const { f, updateTime } = await afGet(env, who.uid);
  if (f.totpSecret) return json({ ok: false, error: "already_on" }, 409, cors);
  if (!f.totpPending || Number(f.totpPendingExp || 0) < Date.now()) return json({ ok: false, error: "setup_expired" }, 410, cors);
  const step = await tfaTotpMatch(f.totpPending, body.code, 0);
  if (step < 0) return json({ ok: false, error: "wrong_code" }, 400, cors);
  if (tfaNeedsMfa(who, f)) return json({ ok: false, error: "verify_first" }, 403, cors);
  const customToken = await tfaCustomToken(env, who.uid); // before any change, so a signing problem changes nothing
  // With text message codes already on, the existing backup codes stay (none are shown again).
  const keepBackup = f.smsOn === true;
  const codes = keepBackup ? null : tfaBackupCodes();
  const set = { totpSecret: f.totpPending, totpLastStep: step, totpEnabledAt: Date.now(), updatedAt: Date.now() };
  if (codes) { const hashes = []; for (const c of codes) hashes.push(await tfaBackupHash(who.uid, c)); set.backup = JSON.stringify(hashes); }
  const ok = await afWrite(env, who.uid, set, ["totpPending", "totpPendingExp"], updateTime);
  if (!ok) return json({ ok: false, error: "try_again" }, 409, cors);
  if (!(await tfaSetClaim(env, who.uid, true))) {
    await afWrite(env, who.uid, { updatedAt: Date.now() }, ["totpSecret", "totpLastStep", "totpEnabledAt", ...(keepBackup ? [] : ["backup"])], null, true).catch(() => {});
    return json({ ok: false, error: "save_failed" }, 502, cors);
  }
  return json({ ok: true, backupCodes: codes || [], keptBackupCodes: keepBackup, backupCodesLeft: keepBackup ? afList(f, "backup").length : codes.length, customToken }, 200, cors);
}
// A 6-digit code from the app, a texted code (body.smsCode, checked by Twilio Verify), or one unused backup code.
// Returns the doc changes that use it up, null (wrong code), or { error } for a texted code that expired / was tried too often.
async function tfaCheckSecond(env, uid, f, body) {
  if (body.smsCode !== undefined && body.smsCode !== null && String(body.smsCode).trim() !== "") {
    const sc = String(body.smsCode).trim();
    if (!/^\d{6}$/.test(sc) || f.smsOn !== true) return null;
    const phone = await tfaProfilePhone(env, uid);
    if (!phone.e164 || !tfaEq(await tfaSmsPhoneHash(uid, phone.e164), f.smsPhoneHash || "")) return { error: "sms_off" };
    const r = await tfaSmsCheck(env, uid, phone.e164, sc);
    if (!r.valid) return r.error === "wrong_code" ? null : { error: r.error };
    return { set: {}, del: [], backup: false, sms: true };
  }
  const code = String(body.code || "").trim();
  if (/^\d{6}$/.test(code)) {
    if (!f.totpSecret) return null;
    const step = await tfaTotpMatch(f.totpSecret, code, f.totpLastStep);
    return step < 0 ? null : { set: { totpLastStep: step }, del: [], backup: false };
  }
  const n = tfaNormBackup(body.backupCode || code);
  if (n.length !== 8) return null;
  const h = await tfaBackupHash(uid, n);
  const list = afList(f, "backup");
  if (!list.some(x => tfaEq(x, h))) return null;
  return { set: { backup: JSON.stringify(list.filter(x => !tfaEq(x, h))) }, del: [], backup: true, left: list.length - 1 };
}
async function handleTfaVerify(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  const who = await tfaCaller(env, body);
  if (who && who.down) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  if (!who) return json({ ok: false, error: "unauthorized" }, 401, cors);
  if (!(await tfaLimit(env, req, who.uid, "code"))) return json({ ok: false, error: "rate_limited" }, 429, cors);
  let { f, updateTime } = await afGet(env, who.uid);
  if (body.smsCode) {
    let st;
    try { st = await tfaSmsReconcile(env, who.uid, f, updateTime); } catch (e) { return json({ ok: false, error: "two_factor_unavailable" }, 503, cors); }
    if (st.off) return json({ ok: false, error: "sms_off", reason: st.off, twoFactorOn: tfaOn(st.f) }, 409, cors);
    f = st.f; updateTime = st.updateTime;
  }
  if (!tfaOn(f)) return json({ ok: false, error: "not_on" }, 409, cors);
  const use = await tfaCheckSecond(env, who.uid, f, body);
  if (!use || use.error) return json({ ok: false, error: (use && use.error) || "wrong_code" }, use && use.error === "sms_off" ? 409 : 400, cors);
  const customToken = await tfaCustomToken(env, who.uid);
  const set = { ...use.set, updatedAt: Date.now() };
  let deviceTrusted = false;
  if (tfaDeviceTokenOk(body.deviceToken)) {
    const h = await tfaDeviceHash(who.uid, body.deviceToken);
    set.trustedGoogle = JSON.stringify(tfaTrustUpsert(afList(f, "trustedGoogle"), h));
    deviceTrusted = true;
  }
  if (!(await afWrite(env, who.uid, set, use.del, updateTime))) return json({ ok: false, error: "try_again" }, 409, cors);
  return json({ ok: true, customToken, usedBackupCode: use.backup, usedSms: !!use.sms, backupCodesLeft: use.backup ? use.left : afList(f, "backup").length, deviceTrusted }, 200, cors);
}
// body.method: "app" (authenticator app only), "sms" (text message only) or "all" (default, the old behavior).
// When no method is left, backup codes and trusted devices are cleared and pxtfa is removed.
async function handleTfaDisable(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  const who = await tfaCaller(env, body);
  if (who && who.down) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  if (!who) return json({ ok: false, error: "unauthorized" }, 401, cors);
  if (!(await tfaLimit(env, req, who.uid, "code"))) return json({ ok: false, error: "rate_limited" }, 429, cors);
  const method = body.method === "app" || body.method === "sms" ? body.method : "all";
  let st;
  try { const g = await afGet(env, who.uid); st = await tfaSmsReconcile(env, who.uid, g.f, g.updateTime); }
  catch (e) { return json({ ok: false, error: "two_factor_unavailable" }, 503, cors); }
  const f = st.f, updateTime = st.updateTime;
  if (st.off && method === "sms") return json({ ok: false, error: "sms_off", reason: st.off, twoFactorOn: tfaOn(f) }, 409, cors);
  if (!tfaOn(f) || (method === "app" && !f.totpSecret) || (method === "sms" && f.smsOn !== true)) return json({ ok: false, error: "not_on" }, 409, cors);
  const use = await tfaCheckSecond(env, who.uid, f, body);
  if (!use || use.error) return json({ ok: false, error: (use && use.error) || "wrong_code" }, use && use.error === "sms_off" ? 409 : 400, cors);
  const appLeft = method === "sms" && !!f.totpSecret;
  const smsLeft = method === "app" && f.smsOn === true;
  const TOTP_FIELDS = ["totpSecret", "totpLastStep", "totpEnabledAt", "totpPending", "totpPendingExp"];
  let del = [];
  if (method !== "sms") del.push(...TOTP_FIELDS);
  if (method !== "app") del.push(...TFA_SMS_FIELDS, "smsOffReason", "smsOffAt");
  const allOff = !appLeft && !smsLeft;
  if (allOff) del.push("backup", "trustedGoogle");
  del = [...new Set(del)];
  const set = { updatedAt: Date.now() };
  if (!allOff) for (const [k, v] of Object.entries(use.set || {})) if (!del.includes(k)) set[k] = v;
  const prev = { updatedAt: Date.now() };
  for (const k of del) if (f[k] !== undefined) prev[k] = f[k];
  if (!(await afWrite(env, who.uid, set, del, updateTime))) return json({ ok: false, error: "try_again" }, 409, cors);
  if (allOff && !(await tfaSetClaim(env, who.uid, false))) {
    await afWrite(env, who.uid, prev, [], null, true).catch(() => {});
    return json({ ok: false, error: "save_failed" }, 502, cors);
  }
  return json({ ok: true, method, twoFactorOn: !allOff, totp: appLeft, smsOn: smsLeft, backupCodesLeft: allOff ? 0 : (use.backup ? use.left : afList(f, "backup").length) }, 200, cors);
}

// ---- WebAuthn ----
function pkRp(env) {
  return {
    id: String(env.PASSKEY_RP_ID || "pixlynote.com"),
    origins: String(env.PASSKEY_ORIGINS || "https://pixlynote.com,https://www.pixlynote.com,android:apk-key-hash:oj5FRzFSqlVMEiTUjFflRykeO272Kibb6oTkszXQ1bA,android:apk-key-hash:lKF34VYaRb3a_Pv3zKQniO1PlQExCaVJCgOw2lTodSg,android:apk-key-hash:NI9o06KcSaK9Qy9ecIUsIwA8m_nFMO42fIu35ALiDNE").split(",").map(s => s.trim()).filter(Boolean),
  };
}
// Minimal CBOR (RFC 8949) reader for attestation objects and COSE keys. Returns [value, nextOffset].
function pkCbor(b, o) {
  const ib = b[o++], mt = ib >> 5, ai = ib & 31;
  let n;
  if (ai < 24) n = ai;
  else if (ai === 24) n = b[o++];
  else if (ai === 25) { n = (b[o] << 8) | b[o + 1]; o += 2; }
  else if (ai === 26) { n = ((b[o] << 24) >>> 0) + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]); o += 4; }
  else if (ai === 27) { n = 0; for (let i = 0; i < 8; i++) n = n * 256 + b[o + i]; o += 8; }
  else throw new Error("cbor");
  if (mt === 0) return [n, o];
  if (mt === 1) return [-1 - n, o];
  if (mt === 2) { if (o + n > b.length) throw new Error("cbor"); return [b.slice(o, o + n), o + n]; }
  if (mt === 3) { if (o + n > b.length) throw new Error("cbor"); return [new TextDecoder().decode(b.slice(o, o + n)), o + n]; }
  if (mt === 4) { const a = []; for (let i = 0; i < n; i++) { const [v, o2] = pkCbor(b, o); a.push(v); o = o2; } return [a, o]; }
  if (mt === 5) { const m = {}; for (let i = 0; i < n; i++) { const [k, o2] = pkCbor(b, o); const [v, o3] = pkCbor(b, o2); m[String(k)] = v; o = o3; } return [m, o]; }
  if (mt === 7) return [ai === 20 ? false : ai === 21 ? true : null, o];
  throw new Error("cbor");
}
function pkAuthData(ad) {
  if (!(ad instanceof Uint8Array) || ad.length < 37) throw new Error("authdata");
  const out = { rpIdHash: ad.slice(0, 32), flags: ad[32], signCount: ((ad[33] << 24) >>> 0) + ((ad[34] << 16) | (ad[35] << 8) | ad[36]) };
  if (ad[32] & 64) {
    const len = (ad[53] << 8) | ad[54];
    out.credId = ad.slice(55, 55 + len);
    const [cose] = pkCbor(ad, 55 + len);
    out.cose = cose;
  }
  return out;
}
function pkCoseToJwk(c) {
  const enc = v => b64url(v);
  if (c["1"] === 2 && c["3"] === -7 && c["-1"] === 1 && c["-2"] instanceof Uint8Array && c["-3"] instanceof Uint8Array) return { alg: -7, jwk: { kty: "EC", crv: "P-256", x: enc(c["-2"]), y: enc(c["-3"]) } };
  if (c["1"] === 3 && c["3"] === -257 && c["-1"] instanceof Uint8Array && c["-2"] instanceof Uint8Array) return { alg: -257, jwk: { kty: "RSA", n: enc(c["-1"]), e: enc(c["-2"]), alg: "RS256" } };
  return null;
}
async function pkImport(alg, jwk) {
  return alg === -7
    ? crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])
    : crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
}
// ECDSA signatures from authenticators are DER; WebCrypto wants r||s (32 bytes each).
function pkDerToRaw(der) {
  if (der[0] !== 0x30) throw new Error("der");
  let o = 2; if (der[1] & 0x80) o = 2 + (der[1] & 0x7f);
  const part = () => { if (der[o] !== 0x02) throw new Error("der"); const len = der[o + 1]; let v = der.slice(o + 2, o + 2 + len); o += 2 + len; while (v.length > 32 && v[0] === 0) v = v.slice(1); const p = new Uint8Array(32); p.set(v, 32 - v.length); return p; };
  const r = part(), s = part(); const out = new Uint8Array(64); out.set(r, 0); out.set(s, 32); return out;
}
async function pkClientData(env, b64, type, challenge) {
  let cd; try { cd = JSON.parse(new TextDecoder().decode(tfaB64uDecode(b64))); } catch (e) { return "bad_client_data"; }
  if (!cd || cd.type !== type) return "bad_type";
  if (typeof cd.challenge !== "string" || !challenge || !tfaEq(cd.challenge, challenge)) return "bad_challenge";
  if (!pkRp(env).origins.includes(cd.origin) || cd.crossOrigin === true) return "bad_origin";
  return "";
}
async function pkRpHashOk(env, h) { return tfaBytesEq(h, new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pkRp(env).id)))); }

async function handlePasskeyRegisterOptions(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  const who = await tfaCaller(env, body);
  if (who && who.down) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  if (!who) return json({ ok: false, error: "unauthorized" }, 401, cors);
  if (!(await tfaLimit(env, req, who.uid, "pkreg"))) return json({ ok: false, error: "rate_limited" }, 429, cors);
  const username = await tfaUsernameOf(env, who.uid);
  if (!username) return json({ ok: false, error: "no_account" }, 404, cors);
  const { f, updateTime } = await afGet(env, who.uid);
  if (tfaNeedsMfa(who, f)) return json({ ok: false, error: "verify_first" }, 403, cors);
  const list = afList(f, "passkeys");
  if (list.length >= PK_MAX) return json({ ok: false, error: "too_many_passkeys" }, 409, cors);
  const challenge = b64url(tfaRandom(32));
  if (!(await afWrite(env, who.uid, { regChallenge: challenge, regChallengeExp: Date.now() + PK_CHALLENGE_TTL, username, updatedAt: Date.now() }, [], updateTime))) return json({ ok: false, error: "try_again" }, 409, cors);
  const rp = pkRp(env);
  return json({ ok: true, options: {
    challenge, rp: { id: rp.id, name: "Pixlynote" },
    user: { id: b64url(new TextEncoder().encode(who.uid)), name: username, displayName: "@" + username },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    timeout: 60000, attestation: "none",
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    excludeCredentials: list.map(k => ({ type: "public-key", id: k.id })),
  } }, 200, cors);
}
async function handlePasskeyRegisterVerify(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  const who = await tfaCaller(env, body);
  if (who && who.down) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  if (!who) return json({ ok: false, error: "unauthorized" }, 401, cors);
  if (!(await tfaLimit(env, req, who.uid, "pkreg"))) return json({ ok: false, error: "rate_limited" }, 429, cors);
  const { f, updateTime } = await afGet(env, who.uid);
  if (tfaNeedsMfa(who, f)) return json({ ok: false, error: "verify_first" }, 403, cors);
  const cred = body.credential && typeof body.credential === "object" ? body.credential : {};
  if (!f.regChallenge || Number(f.regChallengeExp || 0) < Date.now()) return json({ ok: false, error: "challenge_expired" }, 410, cors);
  const cdErr = await pkClientData(env, cred.clientDataJSON, "webauthn.create", f.regChallenge);
  if (cdErr) return json({ ok: false, error: cdErr }, 400, cors);
  let ad, key;
  try {
    const [att] = pkCbor(tfaB64uDecode(cred.attestationObject), 0);
    ad = pkAuthData(att && att.authData);
    key = ad.cose ? pkCoseToJwk(ad.cose) : null;
    if (key) await pkImport(key.alg, key.jwk);
  } catch (e) { return json({ ok: false, error: "bad_attestation" }, 400, cors); }
  if (!(await pkRpHashOk(env, ad.rpIdHash))) return json({ ok: false, error: "bad_rp" }, 400, cors);
  if (!(ad.flags & 1) || !(ad.flags & 4)) return json({ ok: false, error: "user_not_verified" }, 400, cors);
  if (!ad.credId || !key) return json({ ok: false, error: "unsupported_key" }, 400, cors);
  const id = b64url(ad.credId);
  if (typeof cred.id !== "string" || cred.id !== id) return json({ ok: false, error: "bad_credential_id" }, 400, cors);
  const list = afList(f, "passkeys");
  if (list.some(k => k.id === id)) return json({ ok: false, error: "already_registered" }, 409, cors);
  if (list.length >= PK_MAX) return json({ ok: false, error: "too_many_passkeys" }, 409, cors);
  const name = String(body.name || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 40) || "Passkey";
  const transports = Array.isArray(cred.transports) ? cred.transports.filter(t => typeof t === "string" && /^[a-z-]{2,20}$/.test(t)).slice(0, 6) : [];
  list.push({ id, alg: key.alg, jwk: key.jwk, signCount: ad.signCount, name, transports, createdAt: Date.now(), lastUsedAt: 0 });
  if (!(await afWrite(env, who.uid, { passkeys: JSON.stringify(list), updatedAt: Date.now() }, ["regChallenge", "regChallengeExp"], updateTime))) return json({ ok: false, error: "try_again" }, 409, cors);
  return json({ ok: true, passkeys: pkPublic(list) }, 200, cors);
}
async function handlePasskeyRemove(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  const who = await tfaCaller(env, body);
  if (who && who.down) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  if (!who) return json({ ok: false, error: "unauthorized" }, 401, cors);
  const { f, updateTime } = await afGet(env, who.uid);
  if (tfaNeedsMfa(who, f)) return json({ ok: false, error: "verify_first" }, 403, cors);
  const list = afList(f, "passkeys");
  const keep = body.all === true ? [] : list.filter(k => k.id !== body.id);
  if (keep.length === list.length && list.length) return json({ ok: false, error: "not_found" }, 404, cors);
  if (!(await afWrite(env, who.uid, { passkeys: JSON.stringify(keep), updatedAt: Date.now() }, [], updateTime))) return json({ ok: false, error: "try_again" }, 409, cors);
  return json({ ok: true, passkeys: pkPublic(keep) }, 200, cors);
}
async function pkAccount(env, username) {
  const u = String(username || "").trim().toLowerCase().replace(/^@/, "");
  if (!USER_RE.test(u)) return null;
  const doc = await fsGetDocAdmin(env, "users/" + encodeURIComponent(u));
  const uid = doc ? String(fsVal(doc.uid) || "") : "";
  return uid ? { username: u, uid } : null;
}
async function handlePasskeyLoginOptions(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  if (!(await tfaLimit(env, req, "", "pklogin"))) return json({ ok: false, error: "rate_limited" }, 429, cors);
  const acct = await pkAccount(env, body.username);
  if (!acct) return json({ ok: false, error: "no_passkeys" }, 404, cors);
  const { f, updateTime } = await afGet(env, acct.uid);
  const list = afList(f, "passkeys");
  if (!list.length) return json({ ok: false, error: "no_passkeys" }, 404, cors);
  const challenge = b64url(tfaRandom(32));
  if (!(await afWrite(env, acct.uid, { loginChallenge: challenge, loginChallengeExp: Date.now() + PK_CHALLENGE_TTL, updatedAt: Date.now() }, [], updateTime))) return json({ ok: false, error: "try_again" }, 409, cors);
  return json({ ok: true, options: { challenge, rpId: pkRp(env).id, timeout: 60000, userVerification: "required", allowCredentials: list.map(k => ({ type: "public-key", id: k.id, transports: k.transports || [] })) } }, 200, cors);
}
async function handlePasskeyLoginVerify(req, env, cors, body) {
  const pkVerifyFail = (reason) => {
    try { console.log("passkey_verify_failed", reason || "unknown"); } catch (e) {}
    const body = { ok: false, error: "passkey_failed" };
    if (reason) body.reason = reason;
    return json(body, 400, cors);
  };
  if (!tfaAdminReady(env)) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  const acct = await pkAccount(env, body.username);
  if (!acct) return pkVerifyFail();
  if (!(await tfaLimit(env, req, acct.uid, "pklogin"))) return json({ ok: false, error: "rate_limited" }, 429, cors);
  const { f, updateTime } = await afGet(env, acct.uid);
  const cred = body.credential && typeof body.credential === "object" ? body.credential : {};
  if (!f.loginChallenge || Number(f.loginChallengeExp || 0) < Date.now()) return json({ ok: false, error: "challenge_expired" }, 410, cors);
  const list = afList(f, "passkeys");
  const pk = list.find(k => k.id === cred.id);
  if (!pk) return pkVerifyFail();
  const cdErr = await pkClientData(env, cred.clientDataJSON, "webauthn.get", f.loginChallenge);
  if (cdErr) return pkVerifyFail(cdErr);
  let ad, good = false;
  try {
    const adBytes = tfaB64uDecode(cred.authenticatorData);
    ad = pkAuthData(adBytes);
    const cdHash = new Uint8Array(await crypto.subtle.digest("SHA-256", tfaB64uDecode(cred.clientDataJSON)));
    const signed = new Uint8Array(adBytes.length + 32); signed.set(adBytes, 0); signed.set(cdHash, adBytes.length);
    const key = await pkImport(pk.alg, pk.jwk);
    const sig = tfaB64uDecode(cred.signature);
    good = pk.alg === -7
      ? await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, pkDerToRaw(sig), signed)
      : await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, signed);
  } catch (e) { good = false; }
  if (!good) return pkVerifyFail("bad_signature");
  if (!(await pkRpHashOk(env, ad.rpIdHash))) return pkVerifyFail("bad_rp");
  if (!(ad.flags & 1) || !(ad.flags & 4)) return pkVerifyFail("user_not_verified");
  if (cred.userHandle && cred.userHandle !== b64url(new TextEncoder().encode(acct.uid))) return pkVerifyFail("bad_user");
  if ((ad.signCount || pk.signCount) && ad.signCount <= Number(pk.signCount || 0)) return pkVerifyFail("sign_count");
  const customToken = await tfaCustomToken(env, acct.uid);
  pk.signCount = ad.signCount; pk.lastUsedAt = Date.now();
  if (!(await afWrite(env, acct.uid, { passkeys: JSON.stringify(list), updatedAt: Date.now() }, ["loginChallenge", "loginChallengeExp"], updateTime))) return json({ ok: false, error: "try_again" }, 409, cors);
  return json({ ok: true, customToken, uid: acct.uid }, 200, cors);
}

// Linked Google sign-in: the ID token must be a Google session for an account in uidIndex.
// A password session is refused. An unlinked (temporary) Google-only user has no uidIndex and is refused.
// If 2FA is on, a pxmfa token is minted only when body.deviceToken hashes to a stored trustedGoogle entry
// (this device already passed Pixlynote 2FA for this uid). Otherwise the client must prompt for a code.
async function handleGoogleLogin(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "unavailable" }, 503, cors);
  const who = await tfaCaller(env, body);
  if (who && who.down) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  if (!who) return json({ ok: false, error: "unauthorized" }, 401, cors);
  if (who.provider !== "google.com") return json({ ok: false, error: "not_google" }, 401, cors);
  if (!(await tfaLimit(env, req, who.uid, "google"))) return json({ ok: false, error: "rate_limited" }, 429, cors);
  const username = await tfaUsernameOf(env, who.uid);
  if (!username) return json({ ok: false, error: "not_linked" }, 404, cors);
  const u = await tfaAdminLookup(env, who.uid);
  const providers = (u && Array.isArray(u.providerUserInfo)) ? u.providerUserInfo : [];
  if (!providers.some(p => p && p.providerId === "google.com")) return json({ ok: false, error: "not_google" }, 401, cors);
  const { f, updateTime } = await afGet(env, who.uid);
  const twoFactor = !!(who.tfaClaim || tfaOn(f));
  if (twoFactor) {
    if (!tfaDeviceTokenOk(body.deviceToken)) return json({ ok: false, error: "verify_first" }, 401, cors);
    const h = await tfaDeviceHash(who.uid, body.deviceToken);
    const list = afList(f, "trustedGoogle");
    if (!list.some(d => d && tfaEq(d.h, h))) return json({ ok: false, error: "verify_first" }, 401, cors);
    const customToken = await tfaCustomToken(env, who.uid);
    const next = tfaTrustUpsert(list, h);
    await afWrite(env, who.uid, { trustedGoogle: JSON.stringify(next), updatedAt: Date.now() }, [], updateTime).catch(() => {});
    return json({ ok: true, customToken, uid: who.uid, username, trusted: true, twoFactor: true }, 200, cors);
  }
  const customToken = await tfaCustomToken(env, who.uid);
  return json({ ok: true, customToken, uid: who.uid, username, twoFactor: false }, 200, cors);
}

// Remove the Google identity from the caller's own Pixlynote account (Account Info > Google sign-in > Remove / Change).
// Fresh check, decided here and not by the page:
//  - 2FA on: the session must have passed 2FA (pxmfa) AND the request carries a current code or an unused backup code.
//  - 2FA off: a password login in the last 5 minutes (the page re-enters the password first, which refreshes auth_time
//    and makes the token a "password" token). A Google-signed-in token or an older login is refused (recent_login).
// Then: the Google identity is deleted from the Firebase Auth user and every trusted device hash for this uid is cleared,
// so a later Google sign-in re-links through password (and 2FA) like the first time. The device hashes and the used
// code are written first; if the unlink then fails nothing visible changed (devices just pass 2FA once more).
const TFA_FRESH_SECONDS = 300;
async function handleGoogleRemove(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  const who = await tfaCaller(env, body);
  if (who && who.down) return json({ ok: false, error: "two_factor_unavailable" }, 503, cors);
  if (!who) return json({ ok: false, error: "unauthorized" }, 401, cors);
  if (!(await tfaLimit(env, req, who.uid, "gremove"))) return json({ ok: false, error: "rate_limited" }, 429, cors);
  const username = await tfaUsernameOf(env, who.uid);
  if (!username) return json({ ok: false, error: "no_account" }, 404, cors);
  const { f, updateTime } = await afGet(env, who.uid);
  const twoFactor = !!(who.tfaClaim || tfaOn(f));
  let use = null;
  if (twoFactor) {
    if (!who.mfa) return json({ ok: false, error: "verify_first" }, 403, cors);
    if (!String(body.code || body.backupCode || "").trim()) return json({ ok: false, error: "code_required" }, 403, cors);
    if (!tfaOn(f)) return json({ ok: false, error: "unavailable" }, 409, cors);
    use = await tfaCheckSecond(env, who.uid, f, body);
    if (!use || use.error) return json({ ok: false, error: (use && use.error) || "wrong_code" }, 400, cors);
  } else {
    const age = Math.floor(Date.now() / 1000) - who.authTime;
    if (who.provider !== "password" || !who.authTime || age > TFA_FRESH_SECONDS || age < -TFA_SKEW) return json({ ok: false, error: "recent_login" }, 403, cors);
  }
  const u = await tfaAdminLookup(env, who.uid);
  if (!u) return json({ ok: false, error: "unavailable" }, 503, cors);
  const google = (Array.isArray(u.providerUserInfo) ? u.providerUserInfo : []).find(p => p && p.providerId === "google.com");
  if (!google) return json({ ok: false, error: "not_linked" }, 409, cors);
  try {
    if (use || f.trustedGoogle) {
      const set = { ...(use ? use.set : {}), updatedAt: Date.now() };
      if (!(await afWrite(env, who.uid, set, ["trustedGoogle"], updateTime))) return json({ ok: false, error: "try_again" }, 409, cors);
    }
  } catch (e) { return json({ ok: false, error: "save_failed" }, 502, cors); }
  if (!(await authAdminUpdate(env, who.uid, { deleteProvider: ["google.com"] }))) return json({ ok: false, error: "save_failed" }, 502, cors);
  return json({ ok: true, removed: true, email: String(google.email || "") }, 200, cors);
}
