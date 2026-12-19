# HYP payment reliability (implementation)

## Architecture

| Layer | Responsibility |
|--------|----------------|
| `generate-payment-link` | Idempotency key, optional **pending order** (`order_status=pending_payment`) before HYP |
| `confirmAndCompleteHyperPayPayment` | VERIFY via existing APISign, mark paid, activate order, fulfillment outbox |
| `HyperPayController` | Success / notify / failed → centralized confirm (no separate notify logic) |
| `order_fulfillment_outbox` | Durable restaurant + POS notification after paid |
| `paymentReconciliationWorker` (60s) | Legacy paid `order_checkout` auto-complete, outbox replay, admin dispatch alerts |

## Feature flags

| Flag | Env | Business setting |
|------|-----|------------------|
| Pending order before HYP | `HYP_PENDING_ORDER_CHECKOUT=1` | `hyp_pending_order_checkout` |
| Auto-complete legacy B1 snapshots | `HYP_AUTO_COMPLETE_CHECKOUT=1` | `hyp_auto_complete_checkout` |
| Reconciliation worker | default on; `HYP_PAYMENT_RECONCILIATION=0` disables | — |
| Notification outbox rollout cutoff | `NOTIFICATION_OUTBOX_ROLLOUT_CUTOFF_AT` (env) or `business_settings.notification_outbox_rollout_cutoff_at` | set at migration deploy time |

**Recommended production rollout**

1. Deploy migration `20261203120000_hyp_payment_reliability`.
2. Set `HYP_AUTO_COMPLETE_CHECKOUT=1` (recovers existing B1 without Flutter).
3. Set `HYP_PENDING_ORDER_CHECKOUT=1` (new checkouts persist order before HYP).
4. Monitor `docker logs … \| grep hyperpay` and `payment_dispatch_admin_alerts`.

## Flutter contract (additions)

- Header: `Idempotency-Key: <uuid>` on `POST /api/consumer/order/generate-payment-link`.
- After HYP: poll `GET /api/consumer/order/payment-status?payment_request_id=…` (do not rely on `flag=success` alone).
- Deep link may return `flag=pending` while VERIFY/notify completes.
- Optional embedded checkout: `checkout_mode: "embed"` when `HYP_EMBED_CHECKOUT=1` — see `FLUTTER_INTEGRATION.md`.

## APIs

### `GET /api/consumer/order/payment-status?payment_request_id={uuid}`

Authenticated consumer. Returns `payment_status`, `order_id`, `order_status`, `pos_status`, `message`.

## Migrations

See `prisma/migrations/20261203120000_hyp_payment_reliability/migration.sql`.

## Tests

```bash
npm run build
node ./node_modules/ts-node/dist/bin.js scripts/test-hyp-payment-reliability.ts
```

## HYP provider note

Independent transaction **lookup** beyond APISign VERIFY is **not implemented** for native Soft wallet — recovery uses paid `payment_requests`, server snapshot, and notify/success VERIFY only.

**Native wallet unresolved:** checkout stays blocked (charge channel is not cleared) until an attempt is `succeeded` or `failed`. Admin: `GET /admin/payment-reliability/native-wallet-unresolved`, `POST /admin/payment-reliability/native-wallet-resolve` with `resolution: no_charge | confirm_paid` (Hyp support required).

## Rollback

1. Set `HYP_PENDING_ORDER_CHECKOUT=0` and `HYP_AUTO_COMPLETE_CHECKOUT=0`.
2. Set `HYP_PAYMENT_RECONCILIATION=0`.
3. Redeploy previous image (HyperPay handlers remain backward compatible with B2).

## Files (critical)

| File | Role |
|------|------|
| `src/utils/payment/confirmHyperPayPayment.ts` | Central confirmation |
| `src/controllers/payment/HyperPayController.ts` | Routes → confirm |
| `src/utils/payment/orderFulfillmentOutbox.ts` | POS + panel notify |
| `src/utils/payment/paymentReconciliationWorker.ts` | 60s worker |
| `src/controllers/consumer/PaymentLink.ts` | Pending order + idempotency |