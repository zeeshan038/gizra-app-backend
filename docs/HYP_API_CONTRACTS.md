# HYP consumer & admin API contracts (implementation truth)

Base: `/api` · Auth: `Authorization: Bearer <token>` unless noted.

## Consumer

### POST `/consumer/order/generate-payment-link`

- **Body (payment-first):** `placeOrder` checkout fields + `payment_method: hyper_pay`, `callback`, `payment_platform`.
- **Body (B2):** `order_id`, `payment_method: hyper_pay`, `callback`, `payment_platform`.
- **Header (optional):** `Idempotency-Key` — scoped per authenticated customer (`user_id` + key).
- **200:** `{ redirect_link, payment_request_id, amount?, order_id?, checkout_flow, pending_order?, next_step?, idempotent_replay? }`
- **409:** idempotency payload conflict.

### GET `/consumer/order/payment-status?payment_request_id=`

- **200:** `{ status: true, payment_request_id, payment_status, order_id?, order_status?, order_payment_status?, dispatch_status?, message }`
- **`payment_status`:** `awaiting_payment` | `unresolved` | `failed` | `paid_processing` | `confirmed`

### GET `/consumer/order/track`

- **Query:** `order_id` **xor** `payment_request_id` (+ guest fields when guest).

### POST `/consumer/order/place`

- Prepaid: `payment_method: digital_payment`, `payment_request_id` — idempotent when payment already linked to paid order.

### POST `/consumer/order/complete-checkout-payment`

- **Body:** `{ payment_request_id }` — never succeeds for unpaid; idempotent when order exists.

### POST `/consumer/order/attach-checkout-payment`

- **Body:** `{ order_id, payment_request_id }` — ownership + verified payment.

## Admin (`verifyAdmin`)

Prefix: `/admin/payment-reliability`

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/dispatch-alerts?status=open` | Dispatch / POS delay alerts |
| POST | `/dispatch-alerts/:alertId/resolve` | Manual resolve (audited) |
| POST | `/orders/:orderId/retry-fulfillment` | Re-run outbox dispatch |
| GET | `/financial-exceptions` | Duplicate charges, manual review |
| GET | `/unresolved-payments` | Stuck / unprocessed gateway events |
| GET | `/audit-log` | Admin actions audit |
| POST | `/recover-stuck-payment` | Body: `{ payment_request_id }` |

See also `FRONTEND_CHECKOUT_AND_PAYMENT.md` and merge `docs/HYP_SWAGGER_SNIPPETS.json` into `swagger-customer.json` for OpenAPI paths.