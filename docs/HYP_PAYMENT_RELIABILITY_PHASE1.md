# HYP Payment Reliability — Phase 1 Report

## Transaction boundary (after)

```
APISign VERIFY (HTTP, no DB lock)
  → validateHyperPayCallbackBinding
  → prisma.$transaction
        advisory_lock(payment_id)
        advisory_lock(order_id)
        SELECT payment_requests FOR UPDATE
        SELECT orders FOR UPDATE
        mark payment_requests paid (conditional)
        UPDATE orders activate
        UPSERT order_payments
        INSERT order_fulfillment_outbox ON CONFLICT
  → runFulfillmentOutboxOnce (notifications, post-commit only)
```

## Same transaction client

All mutations in `commitVerifiedOrderPaymentInTransaction` use the passed `tx: Prisma.TransactionClient` (including raw SQL on `tx.$executeRaw` / `tx.$queryRaw` and `tx.order_payments`).

`ensureFulfillmentOutboxRow` on global `prisma` is **not** used in the confirm path anymore.

## Migrations (additive)

- `20261203140000_hyp_payment_financial_exceptions/migration.sql`

## Tests

- `npm run test:hyp-payment-reliability` — unit
- `npm run test:hyp-payment-confirm-integration` — requires local DB + migrations

## Phase 1 readiness: CONDITIONAL

Atomic order-linked confirm is implemented. Legacy `order_checkout` auto-complete removed from confirm path (deferred). Full audit matrix not all automated yet.