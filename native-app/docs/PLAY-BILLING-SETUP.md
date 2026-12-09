# Google Play Billing (Android 1.0.8): setup and how it works

## How it works
- App: `PixlyBillingPlugin` (Play Billing Library 9.1.0) sells exactly two subscriptions:
  `pixlynote_plus` / base plan `plus-monthly` ($9.99/mo) and `pixlynote_business_plus` / base plan
  `business-plus-monthly` ($29.99/mo). The purchase carries `obfuscatedAccountId = sha256(Firebase uid)`.
- Page (index.html, app only): Google Play buttons replace the Stripe buy buttons in the subscription modal, plus
  "Restore purchases" and "Manage in Google Play". The website keeps Stripe exactly as before.
- Worker: `POST /play/verify-subscription` checks the Firebase ID token, asks Google
  (`purchases.subscriptionsv2.get`), checks product, base plan, state, expiry and the account id, saves Plus /
  Business Plus with the service account, then acknowledges. `POST /play/recheck` re-checks a Play-granted
  membership after its expiry (renewal or cancel) with the token saved server-side.
  Server-only collections: `playPurchases/{sha256(token)}`, `playEntitlements/{username}` (no client rules).
- Nothing turns Plus on without the Worker. Unacknowledged purchases are refunded by Google after 3 days.

## Bradley's setup (in this order)
1. Play Console: upload the 1.0.8 AAB (versionCode 9) to Internal testing. The Subscriptions page then unlocks.
2. Play Console > Monetize with Play > Products > Subscriptions:
   - Create `pixlynote_plus`, base plan `plus-monthly`, auto-renewing, monthly, $9.99. Activate it.
   - Create `pixlynote_business_plus`, base plan `business-plus-monthly`, auto-renewing, monthly, $29.99. Activate it.
   - No offers are needed; the app buys the plain base plan.
3. Google Cloud console (any project you own, e.g. the `pixlynote` Firebase project):
   - APIs & Services > Library > enable **Google Play Android Developer API**.
   - IAM & Admin > Service accounts > Create (e.g. `play-billing-verifier`). No Cloud roles needed.
   - Keys > Add key > JSON. Give it to Chief of Staff through the masked input only (it becomes the Worker
     secret `PLAY_SA_JSON`). Don't paste it in chat or email. Keep the file out of Drive/Pixlynote.
4. Play Console > Users and permissions > Invite new users: the service account's email. App permissions: Pixlynote,
   with **View app information (read-only)**, **View financial data, orders and cancellation survey responses** and
   **Manage orders and subscriptions** (needed to acknowledge). Google can take up to ~24-36 hours to apply it.
5. Play Console > Settings > License testing: add the Gmail accounts that will test (test purchases are not charged).
6. Say Go for the Worker deploy (adds the two routes) and setting `PLAY_SA_JSON`.

## Optional: Real-time developer notifications (recommended before going public)
Without them, a renewal, cancel or refund is picked up when the member next opens Pixlynote (app restore or the
site's expiry re-check). With them, it is immediate:
1. Google Cloud > Pub/Sub: create topic `play-billing`; give `google-play-developer-notifications@system.gserviceaccount.com`
   the Pub/Sub Publisher role on it.
2. Play Console > Monetization setup > Real-time developer notifications: set the topic, send a test notification.
3. A push subscription to a Worker route (not built yet; needs its own approval) would re-verify the token.
