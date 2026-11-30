# POS Partner UAT & Go-Live Checklist

Gizra-side code for v1 is complete. These steps require the POS partner and ops — not more feature code.

---

## A) Confirm with the POS partner (before UAT)

Send / ask:

1. **Inbound webhooks** — Do they accept HTTPS POSTs from Gizra (`order.created` / `updated` / `cancelled`), or must Gizra call **their** push API instead?
2. **Event list** — Which events do they need?
   - `order.created` (required)
   - `order.updated` (status changes)
   - `order.cancelled`
   - Ready via REST `POST .../ready` (maps to Gizra `handover`)
3. **Sandbox** — Partner sandbox webhook URL + test merchant / store IDs
4. **Auth to Gizra** — They will use Bearer `gz_test_…` / `gz_live_…` on all `/api/v1/pos/*` routes (orders, temporary-pause, request-driver). Full reference: `PARTNER-API.md`.
5. **Race policy** — If both Restaurant Panel and POS accept/reject: **first valid status transition wins** on Gizra. Confirm they handle 409 / already-accepted safely.
6. **Idempotency** — They must ignore duplicate webhook `event_id` values.
7. **Kitchen / POS item codes** — Partner should give the restaurant the External POS IDs to enter in Restaurant Panel (product, variation options, add-ons). See `PARTNER-API.md` §4.5.

Share with them:

- Full API doc: `PARTNER-API.md`
- Swagger: `{BASE}/swagger/pos`
- Postman: `Gizra-POS-API.postman_collection.json`
- This folder’s `HOW-TO-TEST.md`

---

## B) Sandbox UAT (staging / dev)

1. Super Admin → **3rd Party POS**: create **sandbox** token + connection (webhook.site or partner sandbox URL). Subscribe events: `order.created`, `order.updated`, `order.cancelled`.
2. Give partner: sandbox API host, `gz_test_…` token, restaurant id, merchant mapping.
3. Restaurant Panel → **Third-Party POS**: enable + set merchant ID.
4. Restaurant Panel → **Menu / Listing**: for test items, set **External POS ID** on product, variation options, and add-ons (codes from the partner). See `PARTNER-API.md` §4.5.
5. Create a test order on staging (Postman place-order / staging tools — **not** live Play Store app).
6. Partner receives `order.created` → confirm `external_pos_id` / `variation_lines` / `addon_lines` → calls accept (then optional ready).
7. Verify order in **dev restaurant panel** + webhook delivery logs (Admin → deliveries / replay).
8. Test reject path, wrong token (401), and cross-restaurant order (404).
9. Test customer/vendor cancel → partner should get `order.cancelled` if subscribed.

---

## C) Production go-live

1. Run POS SQL on prod (if not already):

```bash
psql "$DATABASE_URL" -f scripts/sql/add-pos-integration-columns.sql
psql "$DATABASE_URL" -f scripts/sql/add-external-pos-id.sql
# also dual-env / token encrypt scripts if this env never had them
```

2. Set `POS_API_ENV=live` on the production API host.
3. Super Admin: create **live** token (`gz_live_…`) + live webhook URL + real merchant ID.
4. Restaurant Panel: enable POS for that restaurant.
5. Restaurant Panel: enter live External POS IDs on menu products / variations / add-ons.
6. Controlled real order → confirm webhook carries POS codes + accept/reject/ready end-to-end.
7. Watch Admin delivery logs for failures; use **Replay** if needed.
8. Keep sandbox credentials separate — never use `gz_test_…` against prod DB.

---

## D) Gizra race / status map (for partner docs)

| POS action | Gizra `order_status` |
|---|---|
| accept | `confirmed` |
| reject | `canceled` |
| ready | `handover` |

Outbound webhooks are signed (HMAC). Delivery retries are automatic; Admin can replay failed deliveries.
