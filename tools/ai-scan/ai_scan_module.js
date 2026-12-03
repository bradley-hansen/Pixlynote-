// ---------- AI-generated photo label (COS-86, option B) ----------
// Spliced into the misty-frog Worker by tools/ai-scan/patch_worker.py. NOT DEPLOYED.
// The label is decided HERE, by trusted code, and written with the service account to posts/{id}:
//   aiLabel        'ai' (metadata says AI) | 'likely' (vision scan only). Absent = no label.
//   aiLabelSource  'metadata' | 'scan'
//   aiScanScore    0..1 vision score (kept for tuning; absent when metadata decided)
//   aiScannedAt    ms. Set once the photo has been decided. A photo is scanned once, then never again.
//   aiScanTries    failed scan attempts so far (gives up quietly after AI_SCAN_MAX_TRIES, with no label)
// Firestore rules deny every client (owner, delegate) these five fields; only the service account and @pixlynote can write them.
// Nothing here ever blocks a post: the post is saved by the app first; a scan problem just leaves the post unlabeled.

const AI_SCAN_FIELDS = ["aiLabel", "aiLabelSource", "aiScanScore", "aiScannedAt", "aiScanTries"];
const AI_SCAN_MAX_HEAD = 262144;      // bytes of the original upload the app sends for the metadata check
const AI_SCAN_MAX_IMAGE = 900000;     // bytes of the stored (already compressed) photo we will send to the vision model
const AI_SCAN_DEFAULT_THRESHOLD = 0.8;
const AI_SCAN_DEFAULT_TRIES = 3;
const AI_SCAN_SWEEP_BATCH = 20;
const AI_SCAN_SWEEP_WINDOW_MS = 3 * 24 * 3600 * 1000;

// ---- 1. Metadata check (pure) ----
const AI_IPTC_RE = /(trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia)/i;
const AI_TOOL_RE = /(dall[-\u00b7. ]?e\b|midjourney|stable[ _-]?diffusion|stablediffusion|adobe firefly|\bfirefly\b|\bimagen\b|gpt-?image|openai|\bsora\b|ideogram|leonardo\.ai|novelai|comfyui|invokeai|automatic1111|made with google ai|microsoft designer|bing image creator|nano banana)/i;

function aiLatin1(u8, from, to) {
  let s = "";
  for (let i = from; i < to; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(to, i + 8192)));
  return s;
}
function aiUtf8(u8, from, to) { try { return new TextDecoder("utf-8", { fatal: false }).decode(u8.subarray(from, to)); } catch (e) { return aiLatin1(u8, from, to); } }

// Returns { hit, label:'ai'|'', reasons:[], c2pa:boolean }. Never throws. Only metadata segments are read (never pixel data).
function aiMetaDetect(u8) {
  const out = { hit: false, reasons: [], c2pa: false };
  const add = (r) => { if (out.reasons.indexOf(r) < 0) out.reasons.push(r); out.hit = true; };
  if (!u8 || !u8.length) return out;
  try {
    const texts = [];      // metadata text blobs: XMP, EXIF strings, PNG text, JPEG comments
    const c2paTexts = [];  // C2PA / JUMBF manifest bytes as text
    const n = u8.length;
    const isJpeg = n > 3 && u8[0] === 0xff && u8[1] === 0xd8;
    const isPng = n > 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47;
    const isWebp = n > 12 && aiLatin1(u8, 0, 4) === "RIFF" && aiLatin1(u8, 8, 12) === "WEBP";
    if (isJpeg) {
      let i = 2;
      while (i + 4 <= n) {
        if (u8[i] !== 0xff) { i++; continue; }
        const m = u8[i + 1];
        if (m === 0xff) { i++; continue; }
        if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; }
        if (m === 0xda || m === 0xd9) break; // start of scan: metadata is over
        const len = (u8[i + 2] << 8) | u8[i + 3];
        if (len < 2) break;
        const s = i + 4, e = Math.min(n, i + 2 + len);
        if (m === 0xe1) {
          const head = aiLatin1(u8, s, Math.min(e, s + 40));
          if (head.indexOf("http://ns.adobe.com/xap/1.0/") === 0 || head.indexOf("http://ns.adobe.com/xmp/extension/") === 0) texts.push(aiUtf8(u8, s, e));
          else if (head.indexOf("Exif") === 0) texts.push(aiLatin1(u8, s, e));
        } else if (m === 0xeb) { c2paTexts.push(aiUtf8(u8, s, e)); }
        else if (m === 0xfe) { texts.push(aiUtf8(u8, s, e)); }
        i = i + 2 + len;
      }
    } else if (isPng) {
      let i = 8;
      while (i + 8 <= n) {
        const len = ((u8[i] * 16777216) + (u8[i + 1] << 16) + (u8[i + 2] << 8) + u8[i + 3]) >>> 0;
        const type = aiLatin1(u8, i + 4, i + 8);
        const s = i + 8, e = Math.min(n, s + len);
        if (type === "tEXt" || type === "iTXt") {
          const body = aiUtf8(u8, s, e);
          const key = body.split("\u0000")[0];
          if (key === "parameters" && /Steps:\s*\d+/.test(body) && /Sampler:/i.test(body)) add("png:stable-diffusion-parameters");
          else if (key === "prompt" && /"class_type"/.test(body)) add("png:comfyui-prompt");
          else if (key === "workflow" && /"nodes"/.test(body)) add("png:comfyui-workflow");
          else if (key === "sd-metadata" || key === "Dream" || key === "invokeai_metadata") add("png:" + key.toLowerCase());
          texts.push(body);
        } else if (type === "caBX") { c2paTexts.push(aiUtf8(u8, s, e)); }
        else if (type === "eXIf") { texts.push(aiLatin1(u8, s, e)); }
        if (type === "IEND" || e >= n) break;
        i = e + 4;
      }
    } else if (isWebp) {
      let i = 12;
      while (i + 8 <= n) {
        const type = aiLatin1(u8, i, i + 4);
        const len = (u8[i + 4] | (u8[i + 5] << 8) | (u8[i + 6] << 16) | (u8[i + 7] * 16777216)) >>> 0;
        const s = i + 8, e = Math.min(n, s + len);
        if (type === "XMP ") texts.push(aiUtf8(u8, s, e));
        else if (type === "EXIF") texts.push(aiLatin1(u8, s, e));
        else if (type === "C2PA") c2paTexts.push(aiUtf8(u8, s, e));
        i = s + len + (len & 1);
      }
    }
    // Any container (including HEIC/AVIF originals): the IPTC AI vocabulary and C2PA boxes are plain text and cannot collide by chance.
    const whole = aiLatin1(u8, 0, Math.min(n, AI_SCAN_MAX_HEAD));
    const strong = whole.match(AI_IPTC_RE);
    if (strong) add("iptc:" + strong[1]);
    if (/c2pa\.|contentauth|jumb[fd]/i.test(whole) && /c2pa/i.test(whole)) out.c2pa = true;
    if (c2paTexts.length) out.c2pa = true;
    for (const t of c2paTexts) {
      const m = t.match(AI_IPTC_RE) || t.match(AI_TOOL_RE);
      if (m) add("c2pa:" + m[1]);
    }
    for (const t of texts) {
      const m = t.match(AI_TOOL_RE);
      if (m) add("tool:" + m[1].toLowerCase());
    }
  } catch (e) { /* unreadable metadata is not a signal */ }
  out.label = out.hit ? "ai" : "";
  return out;
}

// ---- 2. Vision score ----
const AI_SCAN_PROMPT = "You are an image forensics classifier for a photo-sharing app. Look only at the image and judge whether it is most likely a synthetic image produced or heavily altered by a generative AI model "
  + "(diffusion, GAN, text-to-image, AI face or scene swap), as opposed to a camera photo, screenshot, illustration or ordinary edit. "
  + "Be conservative: ordinary filters, crops, HDR, beauty smoothing, stock photos and screenshots are NOT AI. "
  + "Return ONLY JSON: {\"ai_probability\": <number 0 to 1>, \"reasons\": [<up to 3 short strings>]}.";
function aiVisionParse(text) {
  const m = String(text || "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o; try { o = JSON.parse(m[0]); } catch (e) { return null; }
  const p = Number(o && o.ai_probability);
  if (!Number.isFinite(p) || p < 0 || p > 1) return null;
  return { score: Math.round(p * 1000) / 1000 };
}

// ---- 3. Core (pure: every side effect is injected, so success and failure are both testable) ----
// deps: getPost(id)->{author,image,aiScannedAt,aiLabel,aiLabelSource,aiScanTries}|null, mayScan(author,uid)->bool,
//       patchPost(id,fields)->bool (false = post was deleted), vision(b64,mime)->{ok,score}|{ok:false,reason}, now(), threshold, maxTries, log(e)
// input: { uid, postId, head:Uint8Array|null, system:boolean }
function aiParseDataUrl(s) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(String(s || ""));
  return m ? { mime: m[1], b64: m[2].replace(/[\r\n]/g, "") } : null;
}
function aiB64ToBytes(b64) {
  const bin = atob(b64); const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
async function aiScanCore(deps, input) {
  const log = deps.log || (() => {});
  const id = String(input.postId == null ? "" : input.postId);
  if (!/^[0-9]{1,20}$/.test(id)) return { status: 400, body: { ok: false, error: "invalid_post" } };
  let post;
  try { post = await deps.getPost(id); } catch (e) { return { status: 502, body: { ok: false, error: "lookup_failed" } }; }
  if (!post) return { status: 404, body: { ok: false, error: "not_found" } };
  if (!input.system) {
    let ok = false;
    try { ok = await deps.mayScan(post.author, input.uid); } catch (e) { return { status: 502, body: { ok: false, error: "lookup_failed" } }; }
    if (!ok) return { status: 403, body: { ok: false, error: "not_owner" } };
  }
  const current = () => ({ label: post.aiLabel === "ai" || post.aiLabel === "likely" ? post.aiLabel : null, source: post.aiLabelSource || null });
  if (post.aiScannedAt) return { status: 200, body: Object.assign({ ok: true, scanned: true, already: true }, current()) };
  const parsed = aiParseDataUrl(post.image);
  const now = deps.now();
  const write = async (fields) => {
    try { return (await deps.patchPost(id, fields)) !== false; } catch (e) { log({ ai_scan_write_failed: String(e && e.message || e).slice(0, 120) }); return null; }
  };
  const done = async (fields, label, source) => {
    const w = await write(fields);
    if (w === null) return { status: 502, body: { ok: false, error: "write_failed" } };
    if (w === false) return { status: 404, body: { ok: false, error: "not_found" } };
    return { status: 200, body: { ok: true, scanned: true, label: label || null, source: source || null } };
  };
  // Not a real upload (a preset picture path, or something we cannot decode): nothing to judge, no label, never retried.
  if (!parsed) return done({ aiScannedAt: now }, null, null);
  let bytes;
  try { bytes = aiB64ToBytes(parsed.b64); } catch (e) { return done({ aiScannedAt: now }, null, null); }
  // (1) metadata: the original upload's header (sent by the app) and the stored photo itself
  const m1 = input.head && input.head.length ? aiMetaDetect(input.head) : { hit: false, reasons: [] };
  const m2 = aiMetaDetect(bytes);
  if (m1.hit || m2.hit) {
    log({ ai_scan: "metadata", post: id, reasons: m1.reasons.concat(m2.reasons).slice(0, 4) });
    return done({ aiLabel: "ai", aiLabelSource: "metadata", aiScannedAt: now }, "ai", "metadata");
  }
  // (2) vision scan, only when metadata did not already say AI; once per photo
  if (bytes.length > AI_SCAN_MAX_IMAGE) return done({ aiScannedAt: now }, null, null);
  let v;
  try { v = await deps.vision(parsed.b64, parsed.mime); } catch (e) { v = { ok: false, reason: "error" }; }
  if (!v || v.ok !== true || !Number.isFinite(v.score)) {
    const reason = (v && v.reason) || "error";
    log({ ai_scan: "vision_failed", post: id, reason });
    // No key / daily cap: leave it pending (no write); the sweep picks it up later. A real failure counts a try, then gives up quietly.
    if (reason === "no_key" || reason === "cap") return { status: 200, body: { ok: true, scanned: false, pending: true, label: null } };
    const tries = (Number(post.aiScanTries) || 0) + 1;
    const giveUp = tries >= (deps.maxTries || AI_SCAN_DEFAULT_TRIES);
    const f = giveUp ? { aiScanTries: tries, aiScannedAt: now } : { aiScanTries: tries };
    const w = await write(f);
    if (w === null) return { status: 502, body: { ok: false, error: "write_failed" } };
    return { status: 200, body: { ok: true, scanned: giveUp, pending: !giveUp, label: null } };
  }
  const threshold = deps.threshold || AI_SCAN_DEFAULT_THRESHOLD;
  const likely = v.score >= threshold;
  const fields = likely ? { aiLabel: "likely", aiLabelSource: "scan", aiScanScore: v.score, aiScannedAt: now } : { aiScanScore: v.score, aiScannedAt: now };
  log({ ai_scan: "vision", post: id, score: v.score, likely });
  return done(fields, likely ? "likely" : null, likely ? "scan" : null);
}

// Nightly / every-10-minutes catch-up for posts whose app never called /ai/scan-post (offline, closed tab, modified app).
// deps.listRecent(sinceMs, limit)->[{id,aiScannedAt}] newest first (id + scan marker only, never the photo); deps.scan(id)->aiScanCore result.
async function aiScanSweepCore(deps, now) {
  const out = { ran: true, listed: 0, scanned: 0, labeled: 0, pending: 0, errors: 0 };
  let rows;
  try { rows = await deps.listRecent(now - AI_SCAN_SWEEP_WINDOW_MS, 200); } catch (e) { out.errors++; return out; }
  out.listed = rows.length;
  let budget = deps.batch || AI_SCAN_SWEEP_BATCH;
  for (const r of rows) {
    if (budget <= 0) break;
    if (!r || r.aiScannedAt) continue;
    budget--;
    let res;
    try { res = await deps.scan(r.id); } catch (e) { out.errors++; continue; }
    if (res && res.status === 200 && res.body && res.body.scanned) { out.scanned++; if (res.body.label) out.labeled++; }
    else if (res && res.status === 200 && res.body && res.body.pending) out.pending++;
    else out.errors++;
  }
  return out;
}

// ---- 4. Worker glue (uses the Worker's own helpers) ----
function aiScanEnabledCfg(env) {
  const t = parseFloat(env.AI_SCAN_THRESHOLD || "");
  return {
    threshold: Number.isFinite(t) ? Math.max(0.5, Math.min(0.99, t)) : AI_SCAN_DEFAULT_THRESHOLD,
    maxTries: Math.max(1, Math.min(10, parseInt(env.AI_SCAN_MAX_TRIES || String(AI_SCAN_DEFAULT_TRIES), 10) || AI_SCAN_DEFAULT_TRIES)),
  };
}
async function aiScanGemini(env, key, payload) {
  // At most two models, 12 s each: a slow or broken scan must never hang the Worker.
  const base = (env.GEMINI_BASE || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
  for (const model of GEMINI_MODELS.slice(0, 2)) {
    let res;
    try {
      res = await fetch(`${base}/v1beta/models/${model}:generateContent`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(12000),
      });
    } catch (e) { continue; }
    if (res.status === 401 || res.status === 403) return null;
    if (!res.ok) continue;
    let data; try { data = await res.json(); } catch (e) { continue; }
    const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
    const text = Array.isArray(parts) ? parts.map((x) => (x && typeof x.text === "string") ? x.text : "").join("\n").trim() : "";
    if (text) return text;
  }
  return null;
}
function aiScanDeps(env) {
  const cfg = aiScanEnabledCfg(env);
  const arr = (f) => (f && f.arrayValue && f.arrayValue.values || []).map(fsVal);
  return {
    threshold: cfg.threshold, maxTries: cfg.maxTries, now: () => Date.now(),
    log: (e) => { try { console.log(JSON.stringify(Object.assign({ type: "ai_scan" }, e))); } catch (x) {} },
    getPost: async (id) => {
      const f = await fsGetDocAdmin(env, "posts/" + id);
      if (!f) return null;
      return { author: fsVal(f.author) || "", image: fsVal(f.image) || "", aiScannedAt: fsVal(f.aiScannedAt) || 0, aiLabel: fsVal(f.aiLabel) || "", aiLabelSource: fsVal(f.aiLabelSource) || "", aiScanTries: fsVal(f.aiScanTries) || 0 };
    },
    mayScan: async (author, uid) => {
      if (!uid || !author) return false;
      const u = await fsGetDocAdmin(env, "users/" + encodeURIComponent(String(author).toLowerCase()));
      if (!u) return false;
      return fsVal(u.uid) === uid || arr(u.delegateUids).includes(uid);
    },
    patchPost: (id, fields) => fsPatchExisting(env, "posts/" + id, fields),
    vision: async (b64, mime) => {
      const key = String(env.GEMINI_API_KEY || env.GEMINI_SECRET_KEY || "").trim();
      if (!key) return { ok: false, reason: "no_key" };
      const daily = Math.max(1, Math.min(5000, parseInt(env.AI_SCAN_DAILY || "400", 10) || 400));
      const rl = await env.GUARD.get(env.GUARD.idFromName("global")).hit([
        { k: "aiscan:global:min", limit: 20, win: 60 },
        { k: "aiscan:global:day", limit: daily, win: DAY },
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
async function handleAiScanPost(req, env, cors, body) {
  if (!env.FIREBASE_SA_JSON && !env.AUTH_EMULATOR_BASE) return json({ ok: false, error: "auth_admin_unavailable" }, 503, cors);
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const rl = await env.GUARD.get(env.GUARD.idFromName("global")).hit([
    { k: "aiscan:ip:" + ip + ":hour", limit: 60, win: HOUR },
    { k: "aiscan:post:" + String(body.postId).slice(0, 24), limit: 6, win: 600 },
  ]);
  if (!rl.ok) return json({ ok: false, error: "rate_limited" }, 429, cors);
  let uid = "";
  try { uid = await (typeof tfaVerifyIdToken === "function" ? tfaVerifyIdToken(env, body.idToken) : verifyFirebaseIdToken(env, body.idToken)); } catch (e) { return json({ ok: false, error: "auth_unavailable" }, 503, cors); }
  if (!uid) return json({ ok: false, error: "sign_in_required" }, 401, cors);
  let head = null;
  if (typeof body.head === "string" && body.head) {
    if (body.head.length > Math.ceil(AI_SCAN_MAX_HEAD * 4 / 3) + 8 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.head)) return json({ ok: false, error: "invalid_head" }, 400, cors);
    try { head = aiB64ToBytes(body.head); } catch (e) { return json({ ok: false, error: "invalid_head" }, 400, cors); }
  }
  const r = await aiScanCore(aiScanDeps(env), { uid, postId: body.postId, head, system: false });
  return json(r.body, r.status, cors);
}
async function aiScanScheduled(event, env) {
  if (!env.FIREBASE_SA_JSON && !env.AUTH_EMULATOR_BASE) return { ran: false };
  const deps = aiScanDeps(env);
  const p = env.FIREBASE_PROJECT_ID || "pixlynote";
  const sweepDeps = {
    batch: parseInt(env.AI_SCAN_SWEEP_BATCH || String(AI_SCAN_SWEEP_BATCH), 10) || AI_SCAN_SWEEP_BATCH,
    listRecent: async (sinceMs, limit) => {
      const token = await fsAdminToken(env);
      const q = { structuredQuery: {
        from: [{ collectionId: "posts" }],
        where: { fieldFilter: { field: { fieldPath: "createdAt" }, op: "GREATER_THAN_OR_EQUAL", value: { timestampValue: new Date(sinceMs).toISOString() } } },
        orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }],
        select: { fields: [{ fieldPath: "aiScannedAt" }] }, limit } };
      const r = await fetch(`${fsBase(env)}/v1/projects/${p}/databases/(default)/documents:runQuery`, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(q) });
      if (!r.ok) throw new Error("firestore_query " + r.status);
      return (await r.json()).filter((x) => x && x.document).map((x) => ({ id: String(x.document.name).split("/").pop(), aiScannedAt: fsVal((x.document.fields || {}).aiScannedAt) || 0 }));
    },
    scan: (id) => aiScanCore(deps, { postId: id, head: null, system: true }),
  };
  try {
    const r = await aiScanSweepCore(sweepDeps, Date.now());
    if (r.scanned || r.pending || r.errors) console.log(JSON.stringify({ type: "ai_scan_sweep", ...r }));
    return r;
  } catch (e) { console.log(JSON.stringify({ type: "ai_scan_sweep_error", error: String(e && e.message || e).slice(0, 200) })); return { error: true }; }
}
// <test-exports>
if (typeof module !== "undefined" && module.exports) module.exports = { aiMetaDetect, aiVisionParse, aiScanCore, aiScanSweepCore, aiParseDataUrl, AI_SCAN_FIELDS };
// </test-exports>
