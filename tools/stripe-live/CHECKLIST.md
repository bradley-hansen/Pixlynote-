# Stripe live switch: checklist for Bradley (names only, no values)

Stripe stays in test mode until you set `STRIPE_MODE=live`. With that flag absent, nothing changes.

## 0. One-time ship (still test mode, no visible change)
1. Merge branch `stripe-live-prep-nov30` and ship `index.html` as usual.
2. Build the Worker: `python3 tools/stripe-live/patch_worker.py <deployed worker.js> <out.js> index.html`
3. Deploy that Worker once with **no** new variables. `/health` then shows `stripe_mode: "test"` and `stripe_ready: true`.

## 1. Stripe Dashboard, in LIVE mode
- Products and prices: **Plus** (monthly) and **Business Plus**. Note the live `price_…` ids.
- Buy buttons:
  - Plus button: success URL `https://pixlynote.com/?subscribed=true&session_id={CHECKOUT_SESSION_ID}`
  - Business Plus button: success URL `https://pixlynote.com/?subscribed=business&session_id={CHECKOUT_SESSION_ID}`
  - Cancel URL for both: `https://pixlynote.com/?canceled=true`
- Customer portal: turn it on and copy the live login link (`https://billing.stripe.com/p/login/…`, without `test_`).
  - Cancellation: at period end.
  - No refunds offered.
- Webhook endpoint: `https://misty-frog-0c99.brad-g-hansen.workers.dev/stripe/webhook`
  - Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`, `invoice.payment_failed`, `charge.refunded`
  - Copy its signing secret (`whsec_…`).
- API key: a live secret key (`sk_live_…`), or a restricted key (`rk_live_…`) that can read and write Checkout Sessions and Subscriptions.

## 2. Cloudflare Worker `misty-frog-0c99`: Settings > Variables and Secrets
| Name | Type | Must be |
|---|---|---|
| `STRIPE_MODE` | variable | `live` |
| `STRIPE_SECRET_KEY` | secret | live key (`sk_live_` / `rk_live_`), replacing the test key |
| `STRIPE_WEBHOOK_SECRET` | secret | the live endpoint's `whsec_` |
| `PLUS_PRICE_IDS` | variable | live Plus price id(s), comma-separated |
| `BUSINESS_PRICE_IDS` | variable | live Business Plus price id(s), comma-separated |
| `STRIPE_PUBLISHABLE_KEY` | variable | `pk_live_…` |
| `STRIPE_PLUS_BUY_BUTTON_ID` | variable | live Plus `buy_btn_…` |
| `STRIPE_BUSINESS_BUY_BUTTON_ID` | variable | live Business Plus `buy_btn_…` |
| `STRIPE_PORTAL_URL` | variable | live portal login link |

`PROMOTE_ALLOW_LIVE` is not used anymore and is ignored. You don't need to set it.

## 3. Deploy once, then check
- Open `/health`. It should show `stripe_mode: "live"`, `stripe_ready: true` and `stripe_problems: []`.
  - Otherwise each problem is listed by name. For example `price_ids_are_test`, `webhook_secret_missing` or `secret_key_mode_mismatch`.
  - Until every problem is fixed:
    - checkout, verify and sync refuse with an honest error, and nothing is charged;
    - the app hides the buy buttons and shows "Payments are unavailable right now. Nothing was charged.";
    - webhooks answer 503 so Stripe retries later.
- Open `/stripe/config`. It should return `mode: "live"` and the live public values.
- After live works, disable the test-mode webhook endpoint in Stripe.

Rollback: delete `STRIPE_MODE` and put the test key, test webhook secret and test price ids back (or redeploy the previous version).
