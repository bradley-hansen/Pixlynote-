# Pixlynote Android push: sender design

Status: BUILT as a preview, NOT deployed (Bradley approved the recommendation on Dec 3, 2026; shipping needs his
explicit Go). Code: `tools/push/push_module.js` + `tools/push/build_from_live.py` (adds `POST /push/notify` to the live
Worker, purely additive), page trigger `window.pixlyPush` (last script block of index.html, hooks in
`addNotificationForUser` and the DM core `send`), tests `tests/worker/worker-push-notify.test.js` and
"Push trigger" tests in `tests/suites/105-android-native.js`. Deploy order and rollback:
`/workspace/pixlynote/push-sender-notes/DEPLOY-AND-ROLLBACK.md`.

Differences from the sketch below: the request carries `idToken` in the JSON body (like the other Worker routes);
DMs send `{ kind:'dm', threadId, msgId }`; data keys are `kind`, `notifId`/`threadId`, `sender` (FCM reserves `from`);
a skipped push (blocked, muted, no phone, collapsed) answers the same `200 { sent:0, skipped:true }` so a mute is never
visible; likes collapse to one push per recipient per 5 minutes; kill switch `PUSH_NOTIFY=off`; first-deploy check
`PUSH_VALIDATE_ONLY=1`.

Original design (before the build): the Android app already asks for permission, gets an FCM token and stores it.

## What the app does today (branch feat/android-native)

- After sign-in, a small "Get notified on this phone?" card (Turn on / Not now). Only "Turn on" triggers the
  Android 13+ system prompt (POST_NOTIFICATIONS). "Not now" waits 7 days; the card shows at most 3 times.
- On permission: creates channel `pixly_default` (high importance), registers with FCM, stores the token:
  `users/{username}/private/pushTokens` -> `{ tokens: { a_<sha256(token)[:40]>: { token, platform: 'android', app, updatedAt } } }`
  (existing `users/{u}/private/{docId}` rule; owner and Privileged Access delegates only; no rules change).
- Log out: removes this phone's entry (deleteField) before Firebase signs out (max 2.5 s wait).
- Tapping a notification: `data.kind == 'dm'` opens Messages, anything else opens Notifications.

## Why a sender needs a server change

Pixlynote notifications are written by the *sender's browser* into the recipient's `users/{u}.notifications`
array. Nothing server-side sees them. Sending an FCM message needs Google service-account credentials, which must
never be in index.html. Cloud Functions Firestore triggers need the Blaze plan (project is on Spark).

## Recommended: Worker endpoint `POST /push/notify` (misty-frog-0c99)

The Worker already holds `FIREBASE_SA_JSON` and mints OAuth tokens with scope `cloud-platform`, which covers the
FCM HTTP v1 API (`https://fcm.googleapis.com/v1/projects/pixlynote/messages:send`).

1. After the app writes a notification for `@target` (like, comment, connection request, DM), it calls
   `POST /push/notify { target, kind, notifId }` with the sender's Firebase ID token (same pattern as other
   Worker calls).
2. Worker verifies the ID token, then reads `users/{target}` with the service account and confirms a notification
   with `notifId` from the caller exists (so nobody can push arbitrary text to anyone). For DMs it checks the
   thread membership instead.
3. Worker honors blocks/mutes and the target's contact preferences (no push if the target blocked/muted the sender).
4. Worker reads `users/{target}/private/pushTokens`, sends one FCM v1 message per token:
   `{ token, notification: { title: 'Pixlynote', body: '<@sender> liked your post' }, data: { kind, notifId },
     android: { priority: 'high', notification: { channel_id: 'pixly_default' } } }`
   The body text is built by the Worker from the stored notification, never from client input.
5. Cleanup: when FCM answers `UNREGISTERED` / `INVALID_ARGUMENT` for a token, the Worker deletes that entry.
6. Rate limit per sender (e.g. 60/hour) and per target (collapse key per kind) so a burst of likes is one push.

Cost: Workers free tier + FCM is free. No Blaze needed.

### Known limit of the client-only token store
If two Pixlynote accounts are signed in on the same phone one after the other without Log out (account switcher),
both accounts keep this phone's token, so both accounts' pushes arrive on that phone until each logs out there.
For a single-owner phone that is arguably what people want. If not, the fix is a Worker `POST /push/register`
that writes tokens with the service account and keeps a reverse index `pushDevices/{tokenId} -> username`
(one account per phone token), which also needs a small rules addition (deny all client access to `pushDevices`).

## Alternatives considered
- Cloud Functions trigger on `users/{u}` writes: cleanest, but needs the Blaze (pay-as-you-go) plan.
- Polling Worker cron: delayed and reads every user doc; rejected.

## Decision needed from Bradley
1. Build the Worker `/push/notify` sender (Worker change + small index.html call after each notification write),
   tested against the Firestore emulator, deployed only on your Go. Which kinds: likes, comments, connection
   requests, DMs? (Recommend all four, with likes collapsed.)
2. Keep the "every account signed in on the phone gets pushes" behavior, or add `/push/register` for
   one-account-per-phone.
3. Firebase console: confirm "Firebase Cloud Messaging API (V1)" is enabled for project pixlynote (Project
   settings > Cloud Messaging). It is usually on by default for new projects; the service account used by the
   Worker needs the "Firebase Cloud Messaging API Admin" or "Firebase Admin SDK Administrator Service Agent" role
   (the default firebase-adminsdk account has it).
