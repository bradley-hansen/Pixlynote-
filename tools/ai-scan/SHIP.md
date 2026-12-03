# AI-generated label: ship / rollback notes (PREVIEW, nothing deployed)

## What it does
Photos uploaded for a post are checked by the system, never by the poster.
1. Metadata (C2PA / Content Credentials, IPTC/XMP DigitalSourceType trainedAlgorithmicMedia, known AI-tool markers) -> `aiLabel:'ai'` ("AI-generated"). No vision scan is run.
2. No metadata hit -> one Gemini vision scan (existing Worker key) -> score >= 0.8 -> `aiLabel:'likely'` ("Likely AI-generated"). Otherwise no label.
3. Scan error/timeout: post is untouched, no label; the Worker's cron sweep retries (max 3 tries, posts from the last 3 days).
Fields (`aiLabel, aiLabelSource, aiScanScore, aiScannedAt, aiScanTries`) are written only by the Worker (service account) or an @pixlynote admin. Firestore rules deny owners/delegates creating or changing them.

## Deploy order (needs Bradley's explicit Go; no new secret needed)
1. Deploy `firestore.rules` first (denies client writes of the ai* fields).
2. Rebuild the Worker: `python3 tools/ai-scan/patch_worker.py <currently deployed worker.js> out.js`, review the diff, deploy `out.js` (same as the other tools/*/patch_worker.py features).
3. Publish `index.html` (GitHub Pages push).
Worker-first or rules-first are both safe; the app is safe before the Worker is live (scan call fails silently, no label).

## Knobs (Worker env vars, all optional)
`AI_SCAN_THRESHOLD` (default 0.8, clamped 0.5-0.99), `AI_SCAN_MAX_TRIES` (3), `AI_SCAN_DAILY` (vision calls/day, default 400, min 1), `AI_SCAN_SWEEP_BATCH` (20). Hard limit 20 vision calls/min. There is no off switch other than redeploying the previous Worker; metadata detection still works with no Gemini key, the vision step just reports no_key.

## Rollback
- App: `git commit-tree` a copy of the previous main tree, or revert the commit; Pages redeploys.
- Worker: redeploy the previous worker.js (patch is additive; route `/ai/scan-post` and `aiScanScheduled`).
- Rules: redeploy previous `firestore.rules`.
- Data: labels already written stay on post docs; remove by clearing the five fields as admin if wanted.
