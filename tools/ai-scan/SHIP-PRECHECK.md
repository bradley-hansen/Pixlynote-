# AI check in the Create post wizard (COS-86 follow-up): FILE LABELS ONLY, PREVIEW, nothing deployed

Design change (Bradley, 2:25 AM ET Dec 4 2026): NO Gemini / Google image call. The wizard check uses only the free file-label check
(C2PA / IPTC / XMP markers) that the Worker's after-posting scan already runs first (`aiMetaDetect`).

## What it does
After a photo is chosen in Create post (upload, camera, or a draft photo), the wizard shows the result under the photo, before posting:
`Checking this photo for AI…` -> `No AI label found in this photo's file info` (+ "Only the labels saved inside the photo file are checked, so a photo with no label can still be AI-made.")
| `This photo will be labeled AI-generated (metadata)`, or, if the check cannot run, `Couldn't check, it will be checked after posting` (+ "You can still post").
It never blocks or delays posting. Post tab only (Story and Highlight share the preview but are not labeled).
The old "Likely AI-generated" wizard state is gone (it needed the image model). The label that counts is still decided by the Worker after the post is saved (`/ai/scan-post`).

## Worker change
`python3 tools/ai-scan/patch_check.py <worker.js> out.js`:
- base without `/ai/check-image` (e4e2a22d): adds `ai_check_module.js`, the route, and a larger body limit for that one route (additive).
- base WITH the earlier vision-based route (currently deployed 4ca11eaf): REPLACES only that block (route + body limit already there are verified, not changed).
- `POST /ai/check-image {idToken, image, head?}` -> `{ok, checked:true, label:'ai'|null, source:'metadata'|null}`. No Gemini code, no GEMINI key use, no GUARD vision budget,
  writes nothing (no Firestore, no storage), image never logged. Limits kept: sign-in, Origin check, 90/hour/IP, 60/hour/user, photo <= 900 KB, body cap for this route only.
- 22 bindings, both crons, passkey origins, push sender unchanged. `AI_CHECK_DAILY` is no longer read.

## Deploy order (needs Bradley's Go; NOT deployed)
Worker FIRST (the currently deployed 4ca11eaf route still calls Gemini for any signed-in caller), then the site. The new client treats any answer other than `label:'ai'` as "no label found".
Rollback: Worker -> redeploy 4ca11eaf (or e4e2a22d to drop the route); site -> revert commit. No rules change.
