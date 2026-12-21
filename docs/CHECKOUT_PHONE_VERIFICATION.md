# Checkout phone verification (investigation — no enforcement yet)

## Current behavior

| Layer | Behavior |
|-------|----------|
| **Database** | `users.is_phone_verified` (boolean), `users.phone` |
| **Consumer API** | `consumerIsPhoneVerifiedForApi()` treats any non-empty `phone` as verified in JSON (`is_phone_verified: 1`) even when the DB flag is false (`profileHelpers.ts`). Profile update sets `is_phone_verified` when phone is changed. |
| **Login** | OTP paths set verification on successful login (`User.ts`). |
| **Business settings** | `phone_verification_status` in business setup / app configuration — exposed to apps; **not** enforced in `placeOrderLogic.ts` or abandoned-cart recovery today. |
| **Abandoned cart** | Uses `users.phone` at cart touch time; no verification gate. |
| **WhatsApp recovery / review** | Requires normalizable E.164 phone + marketing opt-in; does **not** check `is_phone_verified`. |

## What would be required to require verified phone at checkout

1. **Product / legal** — Decide whether checkout blocks, warns, or redirects when `is_phone_verified` is false while `phone_verification_status` is on.
2. **Flutter** — On checkout entry, read app config `phone_verification_status` and profile `is_phone_verified`; run OTP or block with UX copy (Hebrew/English). No backend change alone is sufficient.
3. **Backend (future)** — In `placeOrderLogic` / HYP checkout start, when `phone_verification_status` is active, reject guests or users with `!is_phone_verified` and a consistent error code (e.g. `phone_not_verified`). Mirror in cart/abandon only if product wants recovery limited to verified phones.
4. **Rollout** — Feature flag or setting default off; monitor conversion; backfill verified state for OTP-logged-in users before hard enforcement.

**This implementation deliberately does not add checkout validation** until Flutter compatibility and rollout are confirmed.