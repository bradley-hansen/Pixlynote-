# AI-generated label: ship / rollback notes (PREVIEW, nothing deployed)

## What it does
Photos uploaded for a post are checked by the system, never by the poster.
1. Metadata (C2PA / Content Credentials, IPTC/XMP DigitalSourceType trainedAlgorithmicMedia, known AI-tool markers) -> `aiLabel:'ai'` ("AI-generated"). No vision scan is run.
2. No metadata hit -> NO label. (Design change, Bradley 2:25 AM ET Dec 4 2026: the Gemini vision scan is REMOVED; no photo is sent to Google for the label. Posts already labeled "Likely AI-generated" by the old scan keep that stored label until an admin clears it.)
3. The Worker's cron sweep still catches posts the app never reported (last 3 days); it only reads the stored photo inside the Worker.
Fields (`aiLabel, aiLabelSource, aiScanScore, aiScannedAt, aiScanTries`) are written only by the Worker (service account) or an @pixlynote admin. Firestore rules deny owners/delegates creating or changing them.

## Deploy order (needs Bradley's explicit Go; no new secret needed)
1. Deploy `firestore.rules` first (denies client writes of the ai* fields).
2. Rebuild the Worker: `python3 tools/ai-scan/patch_worker.py <currently deployed worker.js> out.js`, review the diff, deploy `out.js` (same as the other tools/*/patch_worker.py features).
3. Publish `index.html` (GitHub Pages push).
Worker-first or rules-first are both safe; the app is safe before the Worker is live (scan call fails silently, no label).

## Knobs (Worker env vars, all optional)
`AI_SCAN_SWEEP_BATCH` (20). `AI_SCAN_THRESHOLD`, `AI_SCAN_MAX_TRIES`, `AI_SCAN_DAILY` are no longer read.

## Moving the DEPLOYED Worker (4ca11eaf, has the Gemini scan + pre-check) to file-labels-only
`python3 tools/ai-scan/patch_metadata_only.py <deployed worker.js> out.js` replaces only the two AI label blocks; /ai/caption and /ai/chat (Gemini, separate features) are untouched.

## Rollback
- App: `git commit-tree` a copy of the previous main tree, or revert the commit; Pages redeploys.
- Worker: redeploy the previous worker.js (patch is additive; route `/ai/scan-post` and `aiScanScheduled`).
- Rules: redeploy previous `firestore.rules`.
- Data: labels already written stay on post docs; remove by clearing the five fields as admin if wanted.
