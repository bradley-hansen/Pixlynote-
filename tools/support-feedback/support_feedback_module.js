// ---------- Support feedback (POST /support/feedback) ----------
// Emails support@pixlynote.com (and grokbot@pixlynote.com when askGrokbot is true) via Resend.
// The client `to` field is ignored so this cannot be used as an open relay. User text is escaped.
// Rate limits are separate from the transactional GLOBAL_DAILY cap so a feedback flood cannot block reset codes.
const SUPPORT_FEEDBACK_TO = "support@pixlynote.com";
const SUPPORT_GROKBOT_TO = "grokbot@pixlynote.com";
const SUPPORT_CATEGORIES = ["bug", "safety", "content", "idea", "other"];
const FB_IP_HOURLY = 5, FB_IP_DAILY = 15, FB_GLOBAL_DAILY = 40;

function fbEsc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function fbSafeUrl(u) {
  const raw = String(u || "").trim().slice(0, 300);
  if (!raw) return "";
  try {
    const x = new URL(raw);
    if (x.protocol !== "https:") return "";
    if (x.hostname !== "pixlynote.com" && x.hostname !== "www.pixlynote.com") return "";
    return x.toString().slice(0, 300);
  } catch (e) { return ""; }
}
function fbSafeId(s) {
  return String(s || "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 64);
}
function fbTemplate(fields) {
  const isReport = fields.category === "safety" && /^Profile report:/i.test(fields.message);
  const subject = isReport
    ? ("Pixlynote profile report" + (fields.postAuthor ? " (@" + fields.postAuthor + ")" : ""))
    : ("Pixlynote feedback (" + fields.category + ")" + (fields.postId ? " - post " + fields.postId : ""));
  const rows = [
    ["Category", fields.category],
    ["From", fields.username ? ("@" + fields.username) : "guest"],
    ["Reply to", fields.replyTo || "(none)"],
    ["Post", fields.postId ? (fields.postId + (fields.postAuthor ? " by @" + fields.postAuthor : "")) : ""],
    ["Link", fields.url || ""],
  ].filter((row) => row[1]);
  const html = "<p>A Pixlynote " + (isReport ? "profile report" : "feedback message") + " was submitted from the app.</p>"
    + "<table>" + rows.map((row) => "<tr><th align=\"left\">" + fbEsc(row[0]) + "</th><td>" + fbEsc(row[1]) + "</td></tr>").join("") + "</table>"
    + "<pre style=\"white-space:pre-wrap;font-family:inherit\">" + fbEsc(fields.message) + "</pre>";
  return { subject, html };
}
async function deliverSupportFeedback(env, toList, tpl, replyTo) {
  const payload = { from: FROM, to: toList, subject: tpl.subject, html: tpl.html };
  if (replyTo) payload.reply_to = replyTo;
  if (typeof env.__captureEmail === "function") {
    try { env.__captureEmail(payload); } catch (e) {}
  }
  if (env.EMAIL_MODE === "test" || !env.RESEND_API_KEY) return { ok: true, test: true };
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await r.json().catch(() => ({}));
  return r.ok ? { ok: true, id: data.id } : { ok: false, status: r.status };
}
async function handleSupportFeedback(req, env, cors, body) {
  const message = String((body && body.message) || "").trim().slice(0, 2000);
  if (message.length < 3) return json({ ok: false, error: "message_required" }, 400, cors);
  const category = SUPPORT_CATEGORIES.indexOf(String((body && body.category) || "")) !== -1 ? String(body.category) : "other";
  let username = String((body && body.username) || "").trim().toLowerCase().replace(/^@/, "");
  if (username && !USER_RE.test(username)) return json({ ok: false, error: "invalid_username" }, 400, cors);
  const postId = fbSafeId(body && body.postId);
  let postAuthor = String((body && body.postAuthor) || "").trim().toLowerCase().replace(/^@/, "");
  if (postAuthor && !USER_RE.test(postAuthor)) postAuthor = "";
  const url = fbSafeUrl(body && body.url);
  let replyTo = String((body && body.replyTo) || "").trim();
  if (replyTo && (replyTo.length > 254 || !EMAIL_RE.test(replyTo))) return json({ ok: false, error: "invalid_reply_to" }, 400, cors);
  if (!replyTo) replyTo = "";
  const askGrokbot = body && body.askGrokbot === true;
  const toList = [SUPPORT_FEEDBACK_TO];
  if (askGrokbot) toList.push(SUPPORT_GROKBOT_TO);
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const guard = env.GUARD.get(env.GUARD.idFromName("global"));
  const rl = await guard.hit([
    { k: "fb:ip:h:" + ip, limit: FB_IP_HOURLY, win: HOUR },
    { k: "fb:ip:d:" + ip, limit: FB_IP_DAILY, win: DAY },
    { k: "fb:global:d", limit: FB_GLOBAL_DAILY, win: DAY },
  ]);
  if (!rl.ok) return json({ ok: false, error: "rate_limited", retry_after: rl.retryAfter }, 429, { ...cors, "Retry-After": String(rl.retryAfter) });
  const tpl = fbTemplate({ category, message, username, replyTo, postId, postAuthor, url });
  const sent = await deliverSupportFeedback(env, toList, tpl, replyTo || undefined);
  if (!sent.ok) return json({ ok: false, error: "send_failed" }, 502, cors);
  const out = { ok: true };
  if (sent.test) out.test = true;
  return json(out, 200, cors);
}

// <test-exports>
module.exports = { fbEsc, fbSafeUrl, fbSafeId, fbTemplate, SUPPORT_FEEDBACK_TO, SUPPORT_GROKBOT_TO, SUPPORT_CATEGORIES, handleSupportFeedback, deliverSupportFeedback };
// </test-exports>
