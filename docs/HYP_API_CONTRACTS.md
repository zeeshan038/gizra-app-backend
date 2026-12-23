# HYP consumer & admin API contracts (implementation truth)

Base: `/api` · Auth: `Authorization: Bearer <token>` unless noted.

## Consumer

### POST `/consumer/order/generate-payment-link`

- **Body (payment-first):** `placeOrder` checkout fields + `payment_method: hyper_pay`, `callback`, `payment_platform`.
- **Body (B2):** `order_id`, `payment_method: hyper_pay`, `callback`, `payment_platform`.
- **Header (optional):** `Idempotency-Key` — scoped per authenticated customer (`user_id` + key).
- **Body (optional):** `checkout_mode`: `redirect` (default) | `embed` — embed requires `HYP_EMBED_CHECKOUT=1` on server.
- **200:** `{ redirect_link, payment_request_id, checkout_mode, amount?, order_id?, checkout_flow, pending_order?, next_step?, idempotent_replay?, embedded_checkout_url? }`
- **409:** idempotency payload conflict.
- **Retry after a decline:** reusing the key (or sending the same `order_id`) keeps the order but returns a **new** `payment_request_id`. Always open the `redirect_link` from the latest response and poll `payment-status` with its id.

### GET `/consumer/order/payment-status?payment_request_id=`

- **200:** `{ status: true, payment_request_id, payment_status, order_id?, order_status?, order_payment_status?, dispatch_status?, message }`
- **`payment_status`:** `awaiting_payment` | `unresolved` | `failed` | `paid_processing` | `confirmed`

### GET `/consumer/order/track`

- Use `order_id` or `payment_request_id`. Existing clients can use `payment_id` as an alias for `payment_request_id`. If both payment parameters are supplied, they must match. Tracking by payment requires the authenticated owner. Guest tracking uses `order_id` with the guest fields.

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
