# Driver app — new-order WhatsApp (Phase 4)

## Profile API (Flutter)

### `GET /api/delivery-man/profile`

Bearer JWT (delivery man). Returns profile including:

| Field | Type | Notes |
|-------|------|--------|
| `whatsapp_order_notify_opt_in` | boolean | **Default `false`** — must opt in explicitly |
| `whatsapp_locale` | `"he"` \| `"en"` | Template language for driver WhatsApp |

### `PUT /api/delivery-man/profile`  
### `PUT /api/delivery-man/update-profile`

Same body as today, plus optional:

```json
{
  "whatsapp_order_notify_opt_in": true,
  "whatsapp_locale": "he"
}
```

Opt-in uses the driver’s existing **`phone`** on `delivery_men` (E.164 normalization server-side).

## Template (Twilio)

- Variables: `1` pickup restaurant name · `2` drop-off town · `3` driver payout ILS · `4` **platform order id only**
- Button URL (configured in Twilio): `https://driver.gizra.app/orders/{{4}}`

**Important:** Opening the link must **only** navigate to order detail — it must **not** auto-accept the order. Acceptance stays on existing driver APIs.

## Deep linking (HTTPS App Links / Universal Links)

Configure on **`driver.gizra.app`**:

1. **Android App Links** — `/.well-known/assetlinks.json` with your app package + SHA-256 cert fingerprints.
2. **iOS Universal Links** — `/.well-known/apple-app-site-association` with app team ID + bundle ID for path `/orders/*`.

Flutter should handle `/orders/:id` as a **view** route; do not call accept-order endpoints from cold start unless the user confirms.

## When WhatsApp is sent

Only when **all** are true:

- Env: `WHATSAPP_DRIVER_NEW_ORDER_ENABLED=1` and master WhatsApp + Twilio configured
- Super Admin DB: `driver_whatsapp_notifications_enabled` (via admin API, no redeploy)
- Driver: `whatsapp_order_notify_opt_in === true`, `active === true`, approved, valid phone
- Same pool eligibility as existing `order_request` FCM (zone/cluster, schedule window, not unpaid digital, unassigned, etc.)

Dedup: one message per `orderId` + `driverId`. Queued sends are **revalidated** before Twilio (order still in pool, admin flag still on, opt-in still on).

## Super Admin API

See `docs/TWILIO-WHATSAPP.md` — `GET|PUT /api/admin/whatsapp/order-notify/super-admin` field `driver_whatsapp_notifications_enabled`.