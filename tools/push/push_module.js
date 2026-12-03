// ---------- Push notifications to the Android app (POST /push/notify) ----------
// The page (web or Android app) writes a notification into the recipient's users/{u}.notifications (or a DM into
// dmThreads) exactly as before, then calls POST /push/notify { idToken, kind, target, notifId } (DMs: { kind:'dm',
// threadId, msgId }). This Worker (a) checks the caller's Firebase ID token, (b) proves with the service account that
// the notification/message really exists, is fresh and is from that caller, (c) honors blocks and mutes, (d) reads the
// recipient's phone tokens (users/{u}/private/pushTokens, written by the app) and (e) sends one FCM HTTP v1 message
// per token. The text is built here from fixed templates; nothing the caller types is ever put into a push.
// PUSH_VALIDATE_ONLY="1" sends every message with FCM's validate_only flag: Google checks the API is enabled, the service
// account may send and the token is well formed, but nothing is delivered (first-deploy check).
// Kill switch: set the Worker variable PUSH_NOTIFY to "off" (no redeploy). PUSH_DEBUG="1" adds the skip reason to replies.
const PUSH_NOTIF_TYPES = {
  like_post: ["like", "liked your photo"], like_note: ["like", "liked your note"], like_comment: ["like", "liked your comment"],
  like_reply: ["like", "liked your reply"], story_like: ["like", "liked your story"],
  comment_post: ["comment", "commented on your photo"], comment_note: ["comment", "commented on your note"],
  reply_comment: ["comment", "replied to your comment"], story_reply: ["comment", "replied to your story"],
  connect_request: ["connect", "requested to connect with you"],
};
const PUSH_KINDS = new Set(["like", "comment", "connect", "dm"]);
const PUSH_FRESH_MS = 5 * 60 * 1000;
const PUSH_MAX_TOKENS = 10;
const PUSH_TOKEN_ID_RE = /^a_[0-9a-f]{40}$/;
const PUSH_THREAD_RE = /^[a-z0-9_.]{3,30}:[a-z0-9_.]{3,30}$/;
const PUSH_MSG_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PUSH_LIKE_WINDOW = 300; // seconds: at most one like push per recipient per window (the rest are collapsed)
let pushAccess = { t: "", exp: 0 };
const pushFcmBase = env => (env.FCM_BASE || "https://fcm.googleapis.com").replace(/\/+$/, "");
function pushLog(reason, extra) { try { console.log("push_notify " + reason + (extra ? " " + extra : "")); } catch (e) { /* logging only */ } }
function pushReply(env, cors, status, body, reason) {
  if (reason) { pushLog(reason); if (env.PUSH_DEBUG === "1") body = { ...body, reason }; }
  return json(body, status, cors);
}
// A recipient-side condition (blocked, muted, no phone, ...) looks the same to the caller, so a mute is never visible.
const pushSkipped = (env, cors, reason) => pushReply(env, cors, 200, { ok: true, sent: 0, skipped: true }, reason);
async function pushAccessToken(env) {
  if (env.AUTH_EMULATOR_BASE) return "owner";
  const now = Date.now();
  if (pushAccess.t && pushAccess.exp > now + 60000) return pushAccess.t;
  const t = await googleAccessToken(env);
  pushAccess = { t, exp: now + 50 * 60 * 1000 };
  return t;
}
function pushMapFields(v) { return (v && v.mapValue && v.mapValue.fields) || null; }
function pushList(f, key) { const a = f && f[key] && f[key].arrayValue && f[key].arrayValue.values; return Array.isArray(a) ? a : []; }
function pushHasUser(doc, name) { return pushList(doc, "users").some(v => String((v && v.stringValue) || "").toLowerCase() === name); }
function pushTimeMs(v) {
  if (!v) return 0;
  if (v.timestampValue) { const t = Date.parse(v.timestampValue); return isFinite(t) ? t : 0; }
  if ("integerValue" in v) return Number(v.integerValue) || 0;
  if ("doubleValue" in v) return Number(v.doubleValue) || 0;
  return 0;
}
const pushFresh = ms => !!ms && Math.abs(Date.now() - ms) <= PUSH_FRESH_MS;
// Phone tokens of one account: [{ id, token }], newest first, capped.
function pushTokensOf(doc) {
  const m = doc && doc.tokens && doc.tokens.mapValue && doc.tokens.mapValue.fields;
  if (!m) return [];
  const out = [];
  for (const [id, v] of Object.entries(m)) {
    const f = pushMapFields(v);
    const token = f && f.token && f.token.stringValue;
    if (!PUSH_TOKEN_ID_RE.test(id) || typeof token !== "string" || token.length < 20 || token.length > 4096) continue;
    out.push({ id, token, at: pushTimeMs(f.updatedAt) });
  }
  out.sort((a, b) => b.at - a.at);
  return out.slice(0, PUSH_MAX_TOKENS);
}
async function pushRemoveToken(env, target, id) {
  if (!PUSH_TOKEN_ID_RE.test(id)) return false;
  const p = env.FIREBASE_PROJECT_ID || "pixlynote";
  const token = await pushAccessToken(env);
  const url = `${fsBase(env)}/v1/projects/${p}/databases/(default)/documents/users/${encodeURIComponent(target)}/private/pushTokens?updateMask.fieldPaths=tokens.${id}&currentDocument.exists=true`;
  const r = await fetch(url, { method: "PATCH", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ fields: {} }) });
  return r.ok;
}
function pushFcmErrorInfo(d) {
  const e = (d && d.error) || {};
  const detail = Array.isArray(e.details) ? e.details.find(x => x && x.errorCode) : null;
  return { status: String(e.status || ""), code: String((detail && detail.errorCode) || ""), message: String(e.message || "") };
}
// FCM says this phone token can never work again (app removed / data cleared / token malformed).
function pushTokenDead(r, info) {
  return info.code === "UNREGISTERED" || r.status === 404 || info.status === "NOT_FOUND"
    || (info.status === "INVALID_ARGUMENT" && /registration token|not a valid FCM/i.test(info.message));
}
async function pushSendOne(env, access, tok, msg) {
  const p = env.FIREBASE_PROJECT_ID || "pixlynote";
  const r = await fetch(`${pushFcmBase(env)}/v1/projects/${p}/messages:send`, {
    method: "POST", headers: { Authorization: "Bearer " + access, "Content-Type": "application/json" },
    body: JSON.stringify(env.PUSH_VALIDATE_ONLY === "1" ? { validate_only: true, message: { token: tok.token, ...msg } } : { message: { token: tok.token, ...msg } }),
  });
  if (r.ok) return { ok: true };
  const info = pushFcmErrorInfo(await r.json().catch(() => ({})));
  return { ok: false, dead: pushTokenDead(r, info), http: r.status, info };
}
function pushMessage(title, text, data, tag, ttl) {
  const android = { priority: "high", ttl, notification: { channel_id: "pixly_default" } };
  if (tag) { android.notification.tag = tag; android.collapse_key = tag; }
  return { notification: { title, body: text }, data, android };
}
async function handlePushNotify(req, env, cors, body) {
  if (!tfaAdminReady(env)) return json({ ok: false, error: "unavailable" }, 503, cors);
  const kind = typeof body.kind === "string" ? body.kind : "";
  if (!PUSH_KINDS.has(kind)) return json({ ok: false, error: "bad_request" }, 400, cors);
  const who = await tfaCaller(env, body);
  if (who && who.down) return json({ ok: false, error: "unavailable" }, 503, cors);
  if (!who) return json({ ok: false, error: "unauthorized" }, 401, cors);
  if (env.PUSH_NOTIFY === "off") return pushSkipped(env, cors, "disabled");
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const guard = env.GUARD.get(env.GUARD.idFromName("global"));
  const rl = await guard.hit([{ k: `push:uid:${who.uid}`, limit: 240, win: HOUR }, { k: `push:ip:${ip}`, limit: 600, win: HOUR }]);
  if (!rl.ok) return json({ ok: false, error: "rate_limited", retry_after: rl.retryAfter }, 429, { ...cors, "Retry-After": String(rl.retryAfter) });

  // Which account is calling (uidIndex and users/{name}.uid must agree) and who it is for.
  const sender = await tfaUsernameOf(env, who.uid);
  if (!sender) return json({ ok: false, error: "unauthorized" }, 401, cors);
  let target = "", threadId = "", msgId = "", notifId = "";
  if (kind === "dm") {
    threadId = typeof body.threadId === "string" ? body.threadId : "";
    msgId = typeof body.msgId === "string" ? body.msgId : "";
    if (!PUSH_THREAD_RE.test(threadId) || !PUSH_MSG_RE.test(msgId)) return json({ ok: false, error: "bad_request" }, 400, cors);
    const parts = threadId.split(":");
    if (parts[0] >= parts[1] || !parts.includes(sender)) return json({ ok: false, error: "forbidden" }, 403, cors);
    target = parts[0] === sender ? parts[1] : parts[0];
  } else {
    target = typeof body.target === "string" ? body.target.trim().toLowerCase().replace(/^@/, "") : "";
    notifId = body.notifId === undefined || body.notifId === null ? "" : String(body.notifId);
    if (!USER_RE.test(target) || !/^[0-9]{1,20}$/.test(notifId)) return json({ ok: false, error: "bad_request" }, 400, cors);
  }
  if (target === sender) return json({ ok: false, error: "bad_request" }, 400, cors);

  // Cheapest check first: a recipient with no phone registered costs one read.
  const tokDoc = await fsGetDocAdmin(env, "users/" + encodeURIComponent(target) + "/private/pushTokens");
  const tokens = pushTokensOf(tokDoc);
  if (!tokens.length) return pushSkipped(env, cors, "no_tokens");

  const tUser = await fsGetDocAdmin(env, "users/" + encodeURIComponent(target));
  if (!tUser) return pushSkipped(env, cors, "no_target");
  if (fsVal(tUser.deactivated) === true) return pushSkipped(env, cors, "deactivated");

  // The notification (or message) must exist, be recent and be from this caller. Its type, not the request, picks the text.
  let text = "", tag = "", data, ttl = "3600s", dedupe = "";
  if (kind === "dm") {
    const th = await fsGetDocAdmin(env, "dmThreads/" + threadId);
    const parts = th ? pushList(th, "participants").map(v => String((v && v.stringValue) || "")) : [];
    if (!th || parts.length !== 2 || !parts.includes(sender) || !parts.includes(target)) return json({ ok: false, error: "not_found" }, 404, cors);
    const status = String(fsVal(th.status) || "");
    if (status !== "active" && status !== "request") return pushSkipped(env, cors, "thread_" + (status || "unknown"));
    const m = await fsGetDocAdmin(env, "dmThreads/" + threadId + "/messages/" + msgId);
    if (!m || String(fsVal(m.sender) || "") !== sender || !pushFresh(pushTimeMs(m.createdAt))) return json({ ok: false, error: "not_found" }, 404, cors);
    text = status === "request" ? "sent you a message request" : "sent you a message";
    tag = "dm:" + threadId; ttl = "86400s"; data = { kind: "dm", threadId };
    dedupe = "m:" + msgId;
  } else {
    const hit = pushList(tUser, "notifications").map(pushMapFields).find(f => f && String(fsVal(f.id)) === notifId && String(fsVal(f.fromUser) || "").toLowerCase() === sender);
    const def = hit && PUSH_NOTIF_TYPES[String(fsVal(hit.type) || "")];
    if (!def || def[0] !== kind) return json({ ok: false, error: "not_found" }, 404, cors);
    if (!pushFresh(pushTimeMs(hit.timestamp))) return json({ ok: false, error: "not_found" }, 404, cors);
    text = def[1];
    if (kind === "like") tag = "likes";
    if (kind === "connect") ttl = "86400s";
    data = { kind, notifId };
    dedupe = "n:" + notifId;
  }

  // Blocks and mutes: nothing goes out if the recipient blocked or muted the caller, or the caller blocked the recipient.
  const [bT, bS, mT] = await Promise.all([
    fsGetDocAdmin(env, "blocks/" + encodeURIComponent(target)), fsGetDocAdmin(env, "blocks/" + encodeURIComponent(sender)), fsGetDocAdmin(env, "mutes/" + encodeURIComponent(target)),
  ]);
  if (pushHasUser(bT, sender) || pushHasUser(bS, target)) return pushSkipped(env, cors, "blocked");
  if (pushHasUser(mT, sender)) return pushSkipped(env, cors, "muted");

  // One push per notification; likes collapse to one per recipient per window; a pair can't be flooded.
  const rules = [{ k: `push:d:${target}:${dedupe}`, limit: 1, win: DAY }, { k: `push:p:${sender}>${target}`, limit: 30, win: HOUR }];
  if (kind === "like") rules.push({ k: `push:likes:${target}`, limit: 1, win: PUSH_LIKE_WINDOW });
  const pl = await guard.hit(rules);
  if (!pl.ok) return pushSkipped(env, cors, "collapsed_or_limited");

  let access;
  try { access = await pushAccessToken(env); } catch (e) { return pushReply(env, cors, 502, { ok: false, error: "push_unavailable" }, "no_access_token"); }
  const msg = pushMessage("Pixlynote", "@" + sender + " " + text, { ...data, sender }, tag, ttl);
  const results = await Promise.all(tokens.map(t => pushSendOne(env, access, t, msg).catch(() => ({ ok: false, dead: false, http: 0, info: { status: "NETWORK", code: "", message: "" } }))));
  let sent = 0, failed = 0, removed = 0, firstErr = null;
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.ok) { sent++; continue; }
    if (r.dead) { try { if (await pushRemoveToken(env, target, tokens[i].id)) removed++; } catch (e) { /* cleanup is best effort */ } continue; }
    failed++; firstErr = firstErr || r;
  }
  if (failed && !sent) {
    pushLog("fcm_error", `http=${firstErr.http} status=${firstErr.info.status} code=${firstErr.info.code}`);
    return pushReply(env, cors, 502, { ok: false, error: "fcm_error", failed, removed }, "fcm_error_" + firstErr.http);
  }
  return json({ ok: true, sent, failed, removed, ...(env.PUSH_VALIDATE_ONLY === "1" ? { validate_only: true } : {}) }, 200, cors);
}

