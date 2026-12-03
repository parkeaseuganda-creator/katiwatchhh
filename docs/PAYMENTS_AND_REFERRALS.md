# Payments, Access and Referrals

How subscriptions are paid for and activated, how premium access is enforced,
and how the "Share & Watch Free" referral program works.

## Payments (MakyPay mobile money)

| Step | Route | What it does |
|------|-------|--------------|
| 1 | `POST /api/makypay/initiate` | Signed-in user sends `{ planId, phoneNumber, paymentMethod: "mobile_money" }`. The price is read from the `plans` table on the server, never from the browser. MakyPay sends a payment prompt to the phone. |
| 2 | `POST /api/makypay/status` | The payment page polls until the payment succeeds or fails. |
| 3 | `POST /api/makypay/complete` | Sends `{ transactionId }`. The route checks that the transaction belongs to the user, confirms with MakyPay that it was paid, then activates. |
| 3b | `POST /api/makypay/webhook` | MakyPay calls this (the `callback_url` sent in step 1) when payment completes, so the plan activates even if the user closed the page. MakyPay does not sign webhooks, so the route ignores the payload's status and asks MakyPay for the real one (`GET /transactions/{uuid}`), as MakyPay's docs recommend. |

Both 3 and 3b end in `lib/subscription-activation.ts`, which calls the database
function `activate_makypay_transaction`. That function is the only place that
grants a subscription:

- **Idempotent:** a transaction can activate only once (`activated_at`), so the
  webhook and the page calling at the same time cannot double-credit.
- **Amount-checked:** the paid amount must cover the plan price.
- **Renewals stack:** paying before expiry adds the new period to the time left.

Users cannot change their own `subscription` / `subscription_expiry_date`
columns: the `protect_profile_billing_columns` trigger blocks it.

## Premium access

- **Streams:** `GET /api/get-video-url` returns a stream only to users with an active
  plan or a free unlock for that title. The public `/api/reelplexi` proxy
  refuses stream and download paths.
- **Downloads:** `GET /api/download?type=movie|episode&id=…` requires a signed-in
  user on a plan with `allow_downloads`, and returns `{ url }`. It never
  redirects to a URL given by the caller.

All `/api/*` routes authenticate with the `Authorization: Bearer <access token>`
header (`lib/server-auth.ts`). Browser code gets the headers from
`browserAuthHeaders()` in `lib/api.ts`.

## Referral program ("Share & Watch Free")

- Every user has a code. `ShareButton` and `/referral` share links ending in `?ref=CODE`.
- `ReferralCapture` (in the root layout) reports the visit to `POST /api/referral/visit`.
- **1 credited share = 1 free movie + 2 free episodes.** Rewards are set in `lib/referral-config.ts`.
- A share counts only when a new visitor opens the link:
  - The visitor is identified by a salted hash of IP + user agent.
  - Bots and the referrer's own devices don't count.
  - Each referrer can earn at most 5 credits a day.
- When a non-subscriber presses play, the player offers a free watch.
  `POST /api/referral/redeem` spends one credit and permanently unlocks that movie or episode (`free_unlocks`).
- `GET /api/referral` returns the user's code, link and balance.

Database objects live in `supabase/migrations/20261203000001_referral_program.sql`.
All referral functions can be called with the service role only.

## Environment variables

| Variable | Used for |
|----------|----------|
| `MAKYPAY_API_KEY`, `MAKYPAY_API_SECRET` (or `MAKYPAY_BASE64_AUTH`) | MakyPay API |
| `REFERRAL_HASH_SALT` | Salt for the visitor hash. Any long random string; keep it stable. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-side database access (activation, referrals, access checks) |

## Deploying changes

1. Run the migrations in `supabase/migrations/` in filename order. At minimum, run
   `20261203000000_payment_hardening.sql` and then `20261203000001_referral_program.sql`.
2. Set the environment variables above in Vercel (the MakyPay keys are under **Developers → API Keys** in the MakyPay dashboard).
3. Deploy.
