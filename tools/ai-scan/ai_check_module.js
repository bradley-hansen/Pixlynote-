// ---------- AI-generated photo PRE-CHECK for the Create post wizard (COS-86 follow-up) ----------
// Spliced into the misty-frog Worker by tools/ai-scan/patch_check.py, on top of the COS-86 scan module. NOT DEPLOYED.
// POST /ai/check-image {idToken, image:"data:image/(jpeg|png|webp);base64,...", head?:base64 of the first 256 KB of the original file}
// Runs the SAME detection as the after-posting scan (aiMetaDetect on the original header and on the photo, then ONE Gemini vision
// call, score >= the same threshold) but WRITES NOTHING: no Firestore access, no storage, the image is never logged or kept.
// Reply: {ok:true, checked:true, label:'ai'|'likely'|null, source:'metadata'|'scan'|null}
//        {ok:true, checked:false, label:null}      the vision check was unavailable (key missing, daily cap, upstream error). Never an error to the user.
// The wizard only shows this; the label that counts is still decided by /ai/scan-post after the post is saved. A pre-check never blocks posting.

const AI_CHECK_MAX_IMAGE_B64 = Math.ceil(AI_SCAN_MAX_IMAGE * 4 / 3) + 16;   // same photo-size ceiling as the scan (900 KB of bytes)
const AI_CHECK_MAX_BODY = AI_CHECK_MAX_IMAGE_B64 + Math.ceil(AI_SCAN_MAX_HEAD * 4 / 3) + 8192;

// deps: vision(b64,mime)->{ok:true,score}|{ok:false,reason}, threshold, log(e). input: { image:string, head:Uint8Array|null }
async function aiCheckCore(deps, input) {
  const log = deps.log || (() => {});
  const parsed = aiParseDataUrl(input && input.image);
  if (!parsed) return { status: 400, body: { ok: false, error: "invalid_image" } };
  let bytes;
  try { bytes = aiB64ToBytes(parsed.b64); } catch (e) { return { status: 400, body: { ok: false, error: "invalid_image" } }; }
  if (!bytes.length) return { status: 400, body: { ok: false, error: "invalid_image" } };
  // (1) metadata: the original upload's header (sent by the app) and the photo itself, exactly as the post scan does
  const m1 = input.head && input.head.length ? aiMetaDetect(input.head) : { hit: false, reasons: [] };
  const m2 = aiMetaDetect(bytes);
  if (m1.hit || m2.hit) {
    log({ ai_check: "metadata", reasons: m1.reasons.concat(m2.reasons).slice(0, 4) });
    return { status: 200, body: { ok: true, checked: true, label: "ai", source: "metadata" } };
  }
  // The post scan decides "no label" for an oversize photo without a model call; so does the pre-check.
  if (bytes.length > AI_SCAN_MAX_IMAGE) return { status: 200, body: { ok: true, checked: true, label: null, source: null } };
  // (2) one vision call, same threshold
  let v;
  try { v = await deps.vision(parsed.b64, parsed.mime); } catch (e) { v = { ok: false, reason: "error" }; }
  if (!v || v.ok !== true || !Number.isFinite(v.score)) {
    log({ ai_check: "vision_failed", reason: (v && v.reason) || "error" });
    return { status: 200, body: { ok: true, checked: false, label: null, source: null } };
  }
  const likely = v.score >= (deps.threshold || AI_SCAN_DEFAULT_THRESHOLD);
  log({ ai_check: "vision", score: v.score, likely });
  return { status: 200, body: { ok: true, checked: true, label: likely ? "likely" : null, source: likely ? "scan" : null } };
}
function aiCheckDeps(env) {
  const cfg = aiScanEnabledCfg(env);
  return {
    threshold: cfg.threshold,
    log: (e) => { try { console.log(JSON.stringify(Object.assign({ type: "ai_check" }, e))); } catch (x) {} },
    vision: async (b64, mime) => {
      const key = String(env.GEMINI_API_KEY || env.GEMINI_SECRET_KEY || "").trim();
      if (!key) return { ok: false, reason: "no_key" };
      // Its own budget, so wizard checks can never use up the vision calls the after-posting scan needs.
      const daily = Math.max(1, Math.min(5000, parseInt(env.AI_CHECK_DAILY || "400", 10) || 400));
      const rl = await env.GUARD.get(env.GUARD.idFromName("global")).hit([
        { k: "aicheck:global:min", limit: 20, win: 60 },
        { k: "aicheck:global:day", limit: daily, win: DAY },
      ]);
      if (!rl.ok) return { ok: false, reason: "cap" };
      const payload = {
        contents: [{ role: "user", parts: [{ inline_data: { mime_type: mime, data: b64 } }, { text: AI_SCAN_PROMPT }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 300, responseMimeType: "application/json" },
      };
      const text = await aiScanGemini(env, key, payload);
      if (!text) return { ok: false, reason: "upstream" };
      const p = aiVisionParse(text);
      return p ? { ok: true, score: p.score } : { ok: false, reason: "parse" };
    },
  };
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
