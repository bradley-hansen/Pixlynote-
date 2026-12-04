// ---------- AI-generated photo PRE-CHECK for the Create post wizard (COS-86 follow-up, FILE LABELS ONLY) ----------
// Spliced into the misty-frog Worker by tools/ai-scan/patch_check.py, on top of the COS-86 scan module. NOT DEPLOYED.
// POST /ai/check-image {idToken, image:"data:image/(jpeg|png|webp);base64,...", head?:base64 of the first 256 KB of the original file}
// Runs ONLY the file-label check the after-posting scan runs first (aiMetaDetect: C2PA / IPTC / XMP markers, on the original header and on
// the photo). NO image model: nothing is sent to Google or any other service, there is no Gemini call, no GEMINI key use. It also WRITES
// NOTHING: no Firestore access, no storage, the image is never logged or kept.
// Reply: {ok:true, checked:true, label:'ai'|null, source:'metadata'|null}
// The wizard only shows this; the label that counts is still decided by /ai/scan-post after the post is saved. A pre-check never blocks posting.

const AI_CHECK_MAX_IMAGE_B64 = Math.ceil(AI_SCAN_MAX_IMAGE * 4 / 3) + 16;   // same photo-size ceiling as the scan (900 KB of bytes)
const AI_CHECK_MAX_BODY = AI_CHECK_MAX_IMAGE_B64 + Math.ceil(AI_SCAN_MAX_HEAD * 4 / 3) + 8192;

// deps: log(e). input: { image:string, head:Uint8Array|null }
async function aiCheckCore(deps, input) {
  const log = (deps && deps.log) || (() => {});
  const parsed = aiParseDataUrl(input && input.image);
  if (!parsed) return { status: 400, body: { ok: false, error: "invalid_image" } };
  let bytes;
  try { bytes = aiB64ToBytes(parsed.b64); } catch (e) { return { status: 400, body: { ok: false, error: "invalid_image" } }; }
  if (!bytes.length) return { status: 400, body: { ok: false, error: "invalid_image" } };
  // File labels: the original upload's header (sent by the app) and the photo itself, exactly as the post scan does
  const m1 = input.head && input.head.length ? aiMetaDetect(input.head) : { hit: false, reasons: [] };
  const m2 = aiMetaDetect(bytes);
  if (m1.hit || m2.hit) {
    log({ ai_check: "metadata", reasons: m1.reasons.concat(m2.reasons).slice(0, 4) });
    return { status: 200, body: { ok: true, checked: true, label: "ai", source: "metadata" } };
  }
  return { status: 200, body: { ok: true, checked: true, label: null, source: null } };
}
function aiCheckDeps(env) {
  return { log: (e) => { try { console.log(JSON.stringify(Object.assign({ type: "ai_check" }, e))); } catch (x) {} } };
}
async function handleAiCheckImage(req, env, cors, body) {
  if (!env.FIREBASE_SA_JSON && !env.AUTH_EMULATOR_BASE) return json({ ok: false, error: "auth_admin_unavailable" }, 503, cors);
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const rl = await env.GUARD.get(env.GUARD.idFromName("global")).hit([{ k: "aicheck:ip:" + ip + ":hour", limit: 90, win: HOUR }]);
  if (!rl.ok) return json({ ok: false, error: "rate_limited" }, 429, cors);
  let uid = "";
  try { uid = await (typeof tfaVerifyIdToken === "function" ? tfaVerifyIdToken(env, body.idToken) : verifyFirebaseIdToken(env, body.idToken)); } catch (e) { return json({ ok: false, error: "auth_unavailable" }, 503, cors); }
  if (!uid) return json({ ok: false, error: "sign_in_required" }, 401, cors);
  const rlu = await env.GUARD.get(env.GUARD.idFromName("global")).hit([{ k: "aicheck:uid:" + uid.slice(0, 40) + ":hour", limit: 60, win: HOUR }]);
  if (!rlu.ok) return json({ ok: false, error: "rate_limited" }, 429, cors);
  if (typeof body.image !== "string" || body.image.length > AI_CHECK_MAX_IMAGE_B64 + 40) return json({ ok: false, error: "invalid_image" }, 400, cors);
  let head = null;
  if (typeof body.head === "string" && body.head) {
    if (body.head.length > Math.ceil(AI_SCAN_MAX_HEAD * 4 / 3) + 8 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.head)) return json({ ok: false, error: "invalid_head" }, 400, cors);
    try { head = aiB64ToBytes(body.head); } catch (e) { return json({ ok: false, error: "invalid_head" }, 400, cors); }
  }
  const r = await aiCheckCore(aiCheckDeps(env), { image: body.image, head });
  return json(r.body, r.status, cors);
}
// <test-exports>
if (typeof module !== "undefined" && module.exports) module.exports = { aiCheckCore, AI_CHECK_MAX_BODY };
// </test-exports>
