# Native HYP wallet — implementation & verification report

**Date:** March 2026  
**Scope:** Reliability fixes, configuration, docs, tests (no production deploy, no live charges).

## Changes delivered

### 1. Unresolved reconciliation / charge channel

- `reconcileUnresolvedNativeWalletAttempts` **no longer** calls `clearHypChargeChannel` when the payment is still unpaid.
- Unresolved attempts keep `hyp_charge_channel=native_wallet` until admin or success path clears it.
- Reconciliation records `recordManualReviewException` and logs `reconcile_native_wallet_still_unresolved`.

### 2. Missing transaction Id / ambiguous Soft outcomes

- After financial Soft success, missing `Id` → **`unresolved`** (not `failed`) + manual review exception.
- Soft binding validation failures that may indicate a capture (`missing Id`, amount mismatch, etc.) → **`unresolved`** with channel held.
- Clear declines (e.g. bad `CCode`) remain **`failed`** with channel cleared.

### 3. Hyp transaction lookup

- **No documented Hyp Soft status-query API** in this integration (`HYP_SOFT_TRANSACTION_LOOKUP_AVAILABLE = false`).
- **Admin reconciliation:**
  - `GET /api/admin/payment-reliability/native-wallet-unresolved`
  - `POST /api/admin/payment-reliability/native-wallet-resolve`
    - `resolution: "no_charge"` — mark attempt failed, clear channel (Hyp support confirmed no capture).
    - `resolution: "confirm_paid"` + `hyp_transaction_id` — mark paid, activate order, succeed attempt, clear channel.

### 4. Soft API validation

- Documented: `Sign` optional; `Order` may be backfilled from `payment_request_id`; `Masof` enforced only when present in response.
- `validateSoftWalletFinancialResponse` returns `disposition: failed | unresolved`.

### 5. Google Pay token

- `parseWalletToken` validates JSON but returns the **trimmed client string unchanged** to Hyp `WalletToken`.
- `URLSearchParams` applies **one** HTTP query encoding (unit test added).

### 6. Google Pay environment

- **`HYP_GOOGLE_PAY_ENVIRONMENT=TEST|PRODUCTION`** required when `HYP_NATIVE_WALLET_CHECKOUT=1` (heuristic removed).
- Non-production terminal guard: test terminal `0010362018` / `HYP_NATIVE_WALLET_ALLOWED_MASOF`.

### 7–8. Documentation

- `npm run swagger:hyp-merge` updates `swagger-customer.json` and `gizra_customer.openapi.json` (native_wallet, native_wallet_config, Idempotency-Key, payment-status, native-wallet responses).
- `FLUTTER_INTEGRATION.md` points native wallets to **`FLUTTER_HYP_NATIVE_WALLETS.md`**.

### 9. Local env

- `.env`: `HYP_NATIVE_WALLET_CHECKOUT=1`, `HYP_GOOGLE_PAY_ENVIRONMENT=TEST`, `HYP_MASOF=0010362018`.

## Tests run (local)

| Command | Result |
|---------|--------|
| `npm run build` | Pass |
| `npm run test:hyp-native-wallet` | Pass |
| `npm run test:hyp-payment-reliability` | Pass |
| `npm run test:hyp-embed-checkout` | Pass |
| `npx prisma migrate deploy` (local) | Pass (incl. existing `hyp_native_wallet_attempts` migration when already applied) |

## Development deployment verification

| Check | Status |
|-------|--------|
| Route in dev Swagger (`/consumer/order/hyperpay/native-wallet`) | **Verified** (prior + merge) |
| `HYP_NATIVE_WALLET_CHECKOUT` on dev | **Likely enabled** — authenticated `generate-payment-link` with `native_wallet` returned **Restaurant not found** (past flag gate), not *Native wallet checkout is not enabled* |
| Successful `generate-payment-link` JSON on dev | **Blocked** — dev DB has **no restaurants** in zones probed; need checkout fixtures or `HYP_TEST_RESTAURANT_ID` / `HYP_TEST_FOOD_ID` |
| Dev migration `20261217193000_hyp_native_wallet_attempts` | **Not applied from this machine** — run on dev server: `npm run deploy:dev` (runs `prisma migrate deploy` in dev Postgres) |

### Dev commands (operator)

```bash
# Confirm flag + native_wallet_config (needs valid restaurant/cart fixtures)
HYP_TEST_CUSTOMER_TOKEN="$(node scripts/create-customer-token.js | sed -n '/^ey/p')"
curl -sS -X POST 'https://backend-dev.gizra.app/api/consumer/order/generate-payment-link' \
  -H "Authorization: Bearer $HYP_TEST_CUSTOMER_TOKEN" \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"restaurant_id":<id>,"payment_method":"hyper_pay","checkout_mode":"native_wallet","callback":"gizra://payment-result","payment_platform":"app","order_type":"take_away","is_buy_now":true,"items":[{"item_id":<food_id>,"item_type":"Food","quantity":1}]}'

# Dev DB migration
npm run deploy:dev   # on dev host — applies all pending Prisma migrations

# Confirm table on dev Postgres
SELECT migration_name, finished_at FROM _prisma_migrations
 WHERE migration_name LIKE '%hyp_native_wallet%';
SELECT to_regclass('public.hyp_native_wallet_attempts');
```

## Remaining blockers

1. **Deploy updated backend to dev** — this commit is not on `backend-dev.gizra.app` until `deploy:dev` (or equivalent CI).
2. **Dev env vars** — ensure `HYP_NATIVE_WALLET_CHECKOUT=1`, `HYP_GOOGLE_PAY_ENVIRONMENT=TEST`, and test `HYP_MASOF`.
3. **Dev checkout fixtures** — seed or set restaurant/food IDs for a full `native_wallet_config` response sample.
4. **Hyp / Google / Apple** — terminal wallet enablement, Google Pay Console app signing, Apple Pay merchant cert via Hyp (outside backend).
5. **Flutter** — implement per `FLUTTER_HYP_NATIVE_WALLETS.md` (no WebView for wallets).