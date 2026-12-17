# HYP deployment, migrations, and rollback

## Migration order (apply once, in timestamp order)

1. `20261203120000_hyp_payment_reliability`
2. `20261203140000_hyp_payment_financial_exceptions`
3. `20261203160000_hyp_phase2_completion`
4. `20261203180000_hyp_backend_hardening`
5. `20261217193000_hyp_native_wallet_attempts` (native Google/Apple Pay — requires `HYP_NATIVE_WALLET_CHECKOUT=1`)

Run `scripts/preflight/hyp-payment-preflight.sql` manually with `psql` before production apply.

### Prisma CLI on the server (avoid Prisma 8 `npx prisma`)

Bare `npx prisma migrate deploy` on the host may install **Prisma 8**, which rejects `migrate deploy`. Use the **project’s Prisma 5** (from `package.json`):

```sh
cd ~/gizra-dev   # gizra-backend checkout on server
npm run deploy:dev          # preferred — migrate runs inside Docker (Prisma 5)
```

Host-only migrate (requires `npm ci` once, or use pinned CLI):

```sh
npm run db:migrate-deploy        # uses ./node_modules/prisma after npm ci
npm run db:migrate-deploy:host   # npx prisma@5.22.0 — no local install; not Prisma 8
```

Do **not** use bare `npx prisma migrate deploy` on the server (installs Prisma 8).

**Recommended (dev Docker stack):** from repo root with `deploy-dev.sh` / compose:

```sh
docker compose --env-file .env --env-file .env.compose -f docker-compose.dev.yml \
  run --rm --no-deps -T backend npx --no-install prisma migrate deploy
```

Then restart backend: `docker compose … up -d --force-recreate backend` `npm run deploy:dev` applies pending Prisma migrations to the dev Compose database before replacing the backend container.

If `20261203180000_hyp_backend_hardening` previously failed with `P3018` on `payment_requests_unpaid_order_unique`, verify the database target and retry with the corrected migration:

```sh
npx prisma migrate resolve --rolled-back 20261203180000_hyp_backend_hardening
npx prisma migrate deploy
npx prisma migrate status
```

The migration keeps the most recently created unpaid request per order active for checkout. It marks the other requests as superseded and retains their order links for gateway callbacks.

## Feature flags vs recovery

| Flag | Effect when **off** |
|------|---------------------|
| `HYP_PENDING_ORDER_CHECKOUT` | New checkouts use legacy `order_checkout` (no pre-HYP pending order). **Does not** stop reconciliation of already-created pending orders. |
| `HYP_AUTO_COMPLETE_CHECKOUT` | Worker skips auto `completePaidCheckoutSnapshot` for orphan `order_checkout` rows only. |
| `HYP_PAYMENT_RECONCILIATION=0` | Disables entire reconciliation timer (avoid in production unless necessary). |

With reconciliation enabled (default), these run **regardless** of new-checkout flags:

- Stuck `pending_payment` + paid payment recovery
- Missing fulfillment outbox repair
- Outbox worker claims and channel retries
- Dispatch / POS exhaustion alerts

## Rollback

- **App rollback:** Safe; additive DB columns/tables remain unused by older code.
- **Do not** drop HYP tables on rollback without backup — in-flight payments may reference them.
- Re-disable flags after rollback to prevent new pending-checkout behavior.

## BLOCKED

Independent HYP transaction **inquiry** API — unresolved payments surface via Admin `/unresolved-payments` and financial exceptions; no automated gateway poll.
