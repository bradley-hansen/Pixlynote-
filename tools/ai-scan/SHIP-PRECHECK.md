# AI check in the Create post wizard (COS-86 follow-up): PREVIEW, nothing deployed

## What it does
After a photo is chosen in Create post (upload, camera, or a draft photo), the wizard shows the result under the photo, before posting:
`Checking this photo for AI…` -> `No AI detected` | `This photo will be labeled AI-generated (metadata)` | `Likely AI-generated: this photo will be labeled`
or, if the check cannot run, `Couldn't check, it will be checked after posting` (+ "You can still post"). It never blocks or delays posting.
The result is shown on the Post tab only (Story and Highlight share the preview but are not labeled). The label that counts is still decided by the
Worker after the post is saved (`/ai/scan-post`); the viewer pill from COS-86 (post pop-up, feed, grid) is unchanged.

## Worker change (additive, built from the LIVE script e4e2a22d, sha256 41e877c4...d361)
`python3 tools/ai-scan/patch_check.py <live worker.js> out.js` adds `tools/ai-scan/ai_check_module.js`, the route `POST /ai/check-image`, and widens the
body limit for that one route (the only changed line in the live script is the `const maxBody` ternary).
- Request `{idToken, image:"data:image/(jpeg|png|webp);base64,...", head?}`; reply `{ok, checked, label:'ai'|'likely'|null, source}`; `checked:false` = vision unavailable.
- Same detection as the scan: `aiMetaDetect` on the original header and the photo, then ONE Gemini call (same prompt, same key, same `AI_SCAN_THRESHOLD`, default 0.8).
- Writes NOTHING (no Firestore access, no storage); the image and header are never logged. Needs no new secret or binding (22 bindings, both crons unchanged).
- Limits: Firebase sign-in required, Origin check like every POST route, 90/hour per IP, 60/hour per user, photo <= 900 KB of bytes (body <= ~1.65 MB, this route only),
  vision calls: 20/min and `AI_CHECK_DAILY` (default 400)/day in their OWN buckets so wizard checks can never use up the vision calls the after-posting scan needs.
- Passkey Android origins, push sender, /ai/scan-post, cron sweep: untouched (tests assert them).

## Deploy order (needs Bradley's Go)
1. Worker first (harmless alone: nothing calls the route yet). 2. Then publish index.html. Site before Worker is also safe: the wizard just shows "Couldn't check".
No rules change. Rollback: Worker -> redeploy e4e2a22d (execute script in ai-precheck-notes); site -> revert commit.
