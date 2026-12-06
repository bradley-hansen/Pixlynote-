# Support feedback Worker route (POST /support/feedback)

Preview only. Do not deploy until Bradley says Go.

## Root cause
The website already posts Report and Submit feedback to
`POST https://misty-frog-0c99.brad-g-hansen.workers.dev/support/feedback`.
That path was never added to the Worker. Live unknown POSTs return 404
`{"error":"not_found"}`, and the app falls back to mailto.

## Build
From a website checkout:

```
python3 tools/support-feedback/patch_worker.py \
  /workspace/pixlynote/support-feedback-notes/live-worker-a738c13a.js \
  /workspace/pixlynote/worker/worker.support-feedback.js
```

Base must be the **currently deployed** misty-frog-0c99 script (version
a738c13a-2373-45e7-8ac7-1a8687e015e8 as of 2026-12-05 1:38 PM ET), not an
older snapshot.

## What the patch changes
- Adds `POST /support/feedback`. Success body is `{ ok: true }` (and `test: true` when `EMAIL_MODE=test` or there is no Resend key).
- Always emails **support@pixlynote.com**. If `askGrokbot === true`, also emails **grokbot@pixlynote.com**. The client `to` field is ignored (not an open relay).
- Subject: profile reports use `Pixlynote profile report (@user)`; other feedback uses `Pixlynote feedback (category)`.
- User text is HTML-escaped. `reply_to` is set only when `replyTo` is a valid email.
- Profile/post links must be `https://pixlynote.com/...` or `https://www.pixlynote.com/...`.
- Separate rate limits: 5/hour and 15/day per IP, 40/day global, so this cannot burn the transactional email cap.
- `GET /health` includes `support_feedback: true`.
- No Firestore reads or writes. No client (index.html) change.

## Going live (needs Go)
1. Rebuild from a fresh download of the live Worker (in case it changed).
2. Deploy `worker.support-feedback.js` to `misty-frog-0c99` with existing bindings kept (`keep_bindings` / same secrets). Set nothing new. Production `EMAIL_MODE` stays unset so real mail is sent through Resend.
3. No GitHub Pages / origin/main site push is required. The live site already posts to this path.
4. Smoke: `GET /health` shows `support_feedback: true`. A test-account Report should toast success and leave a message in support@; Cancel still sends nothing.
5. The Play app needs a new AAB before Report itself appears there (already true of the Report UI). The Worker fix applies as soon as the website or a future app build calls this path.
