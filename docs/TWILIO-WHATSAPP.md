# Twilio WhatsApp (Gizra backend)

Direct Twilio Content Template sending — OTP, order lifecycle, abandoned cart, coupon winner, admin broadcast. Feature-flagged; SMS + FCM unchanged.

## Setup

1. Apply schema: `scripts/sql/add-twilio-whatsapp.sql` (via `apply-schema-patches.sh` / deploy).
2. Fill `.env` Twilio credentials + **16 Content SIDs**.
3. Point Twilio console webhooks to:
   - Status: `POST /api/webhooks/twilio/whatsapp/status`
   - Inbound: `POST /api/webhooks/twilio/whatsapp/inbound`
4. Enable flags gradually after Meta approval:

```env
WHATSAPP_ENABLED=1
WHATSAPP_ORDER_ENABLED=1          # confirmed / out for delivery / delivered / canceled
WHATSAPP_CART_TWILIO_ENABLED=1    # abandoned cart (needs marketing opt-in)
WHATSAPP_OTP_ENABLED=1            # only after OTP templates approved
WHATSAPP_MARKETING_ENABLED=1
WHATSAPP_COUPON_ENABLED=1
```

## Admin APIs (`verifyAdmin`)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/admin/whatsapp/status` | Flags + which Content SIDs are set |
| GET | `/api/admin/whatsapp/messages` | Message log |
| POST | `/api/admin/whatsapp/broadcasts/preview` | Recipient count (opted-in only) |
| POST | `/api/admin/whatsapp/broadcasts` | Queue zone/all/specific broadcast |
| GET | `/api/admin/whatsapp/broadcasts` | History |
| GET | `/api/admin/whatsapp/broadcasts/:id` | Detail + per-status counts |
| POST | `/api/admin/whatsapp/coupon-winner` | `{ user_id, coupon_id }` |

## Consumer

- Profile includes `whatsapp_marketing_opt_in`
- `PUT /api/consumer/update-profile` with `whatsapp_marketing_opt_in: true|false`
- App prompts and signup/checkout checkbox: [FLUTTER-WHATSAPP-OPT-IN.md](./FLUTTER-WHATSAPP-OPT-IN.md)
- Inbound WhatsApp `STOP` / `הסרה` opts out; `START` / `הצטרף` opts in
- Marketing / abandoned cart / coupon **require** opt-in; OTP + order statuses do **not**

## Order triggers

| Order status | Template |
|--------------|----------|
| `confirmed` | order_confirmed |
| `handover` / `picked_up` | out_for_delivery |
| `delivered` | order_delivered |
| `canceled` | order_cancelled |

Idempotent: one send per `order:{id}:{message_type}`.

## Restaurant notifications

| Event | Templates | Flag | Trigger |
|-------|-----------|------|---------|
| New order request (V2) | `gizra_new_order_request_v2_he/en` | `WHATSAPP_RESTAURANT_NEW_ORDER_ENABLED=1` | Fulfillment outbox (default) |
| New order request (V3) | `gizra_new_order_request_v3_he/en` | `WHATSAPP_RESTAURANT_NEW_ORDER_V3_ENABLED=1` | Fulfillment outbox when V3 enabled |
| Super Admin new order | `gizra_super_admin_new_order_he/en` | `WHATSAPP_SUPER_ADMIN_NEW_ORDER_ENABLED=1` + admin settings | Fulfillment outbox (admin leg) |
| Daily sales report | `gizra_daily_sales_report_he/en` | `WHATSAPP_RESTAURANT_DAILY_SALES_ENABLED=1` | Worker: after `closeing_time` (default) or midnight Israel |

**New order v2 variables:** `1` name · `2` order # · `3` amount · `4` **order id only**  
Twilio button URL: `https://restaurant.gizra.app/orders/detail/{{4}}`  
Restaurant Panel: unauthenticated deep links go to `/login?redirect=/orders/detail/{id}`, then back after login. Vendor API still scopes orders to the logged-in restaurant.

Phone: `restaurants.phone`, fallback `vendors.phone`.  
Language: `WHATSAPP_RESTAURANT_DEFAULT_LANG` (default `he`) — restaurants have no language column yet.  
Idempotency: `restaurant_new_order:{orderId}` (V2), `restaurant_new_order_v3:{orderId}:{E164}` (V3 per phone), `super_admin_new_order:{orderId}:{E164}`, `restaurant_daily_sales:{restaurantId}:{YYYY-MM-DD}`.

**V3 variables:** `1` restaurant name · `2` order number · `3` ILS total · `4` localized order type · `5` platform order id  
**Super Admin variables:** `1` restaurant name · `2` drop-off town · `3` ILS total  

Admin APIs (Bearer admin JWT):

- `GET|PUT /api/admin/whatsapp/order-notify/restaurants/:restaurant_id` — up to 2 phones + locales
- `GET|PUT /api/admin/whatsapp/order-notify/super-admin` — super-admin recipients, stuck-order, driver global, and **`restaurant_whatsapp_notifications_enabled`** (global restaurant WhatsApp on/off without redeploy; env flags still required per message type)

Fulfillment outbox tracks `notify_whatsapp_restaurant_at` and `notify_whatsapp_admin_at` independently (legacy `notify_whatsapp_at` when both complete).

### Phase 2 — order cancelled / rejected

Triggered **after** a committed cancel (consumer, vendor, POS reject, driver cancel). Reuses Phase 1 recipient settings, `whatsapp_messages` queue, worker retries, and Twilio status webhooks. Customer `order_cancelled` WhatsApp is unchanged.

| Event | Templates | Flag | Idempotency |
|-------|-----------|------|-------------|
| Restaurant cancel alert | `gizra_restaurant_order_cancelled_he/en` | `WHATSAPP_RESTAURANT_ORDER_CANCELLED_ENABLED=1` | `restaurant_order_cancelled:{orderId}:{E164}` |
| Super Admin cancel/reject | `gizra_super_admin_order_cancelled_he/en` | `WHATSAPP_SUPER_ADMIN_ORDER_CANCELLED_ENABLED=1` + super-admin recipients | `super_admin_order_cancelled:{orderId}:{E164}` |

**Restaurant variables:** `1` order number · `2` ILS total · `3` localized order type · `4` cancellation reason · `5` platform order id  

**Super Admin variables:** `1` order number · `2` restaurant name · `3` cancellation/rejection reason  

Restaurants **do not** receive cancel WhatsApp for unpaid `digital_payment` (abandoned / unconfirmed HYP). Incoming-order fulfillment WhatsApp legs are stamped closed on cancel and skipped while the order is `canceled` / `failed` / `pending_payment` so pending new-order retries cannot fire stale alerts.

`GET /api/admin/whatsapp/status` includes `restaurant_order_cancelled_enabled`, `super_admin_order_cancelled_enabled`, and Content SID presence for the new message types.

```env
WHATSAPP_RESTAURANT_ORDER_CANCELLED_ENABLED=0
WHATSAPP_SUPER_ADMIN_ORDER_CANCELLED_ENABLED=0
TWILIO_CONTENT_SID_RESTAURANT_ORDER_CANCELLED_HE=HX5dfbba424f352bc51e436bdf674a87ff
TWILIO_CONTENT_SID_RESTAURANT_ORDER_CANCELLED_EN=HXc9fe049f41661bb3f61fb696e548067d
TWILIO_CONTENT_SID_SUPER_ADMIN_ORDER_CANCELLED_HE=HX4b905d8aa7fcc34aa1d0b45eb44738e7
TWILIO_CONTENT_SID_SUPER_ADMIN_ORDER_CANCELLED_EN=HX43f59e62cf91673d4ce8238348e9860f
```

### Phase 3 — Super Admin stuck-order alerts

Periodic scan (60s) when `WHATSAPP_SUPER_ADMIN_STUCK_ORDER_ENABLED=1`. Reuses super-admin recipients, queue, worker retries, and status webhooks.

| Delay type | Default threshold | When it fires |
|------------|-------------------|---------------|
| `restaurant_confirm_pending` | 5 min (configurable) | Marketplace `pending`, restaurant not confirmed, past threshold since order became pending |
| `driver_unassigned` | 10 min (configurable) | Platform delivery eligible, no driver, past threshold since assignment eligibility (confirmed workflow or deliveryman-model COD pending) |

**Template variables:** `1` order number · `2` restaurant name · `3` localized delay reason  

**Idempotency:** `super_admin_stuck_order:restaurant_confirm_pending:{orderId}:{E164}` and `…:driver_unassigned:…` (one alert per order, delay type, and phone).

Excludes unpaid `digital_payment`, `pending_payment`, terminal statuses, POS orders, manual dispatch (driver leg), and scheduled orders outside the driver pool window. Delay is measured from `max(condition_anchor, stuck_order_monitoring_started_at)` so enabling the feature does not flood alerts for old stuck orders.

Admin `PUT /api/admin/whatsapp/order-notify/super-admin` accepts `stuck_order_alerts_enabled`, `restaurant_confirm_pending_minutes` (1–120), `driver_unassigned_minutes` (1–180). Turning `stuck_order_alerts_enabled` on sets `stuck_order_monitoring_started_at` to now. Queued sends are revalidated before Twilio dispatch.

```env
WHATSAPP_SUPER_ADMIN_STUCK_ORDER_ENABLED=0
TWILIO_CONTENT_SID_SUPER_ADMIN_STUCK_ORDER_HE=HXf537e9538494fce8bf6130485c186f57
TWILIO_CONTENT_SID_SUPER_ADMIN_STUCK_ORDER_EN=HX8ab709244ffdae95247fc716d9109513
```

### Phase 4 — Driver new-order WhatsApp

Hooks **`persistOrderRequestForZoneDrivers`** only (FCM/socket unchanged). See **`docs/DRIVER_WHATSAPP.md`** for Flutter profile + deep links.

| Gate | Control |
|------|---------|
| Deployment | `WHATSAPP_DRIVER_NEW_ORDER_ENABLED=1` |
| Runtime (no redeploy) | `driver_whatsapp_notifications_enabled` on super-admin settings row |
| Per driver | `delivery_men.whatsapp_order_notify_opt_in` (default **false**) + `whatsapp_locale` |

**Template variables:** `1` restaurant name · `2` drop-off town · `3` payout ILS (`deliveryEarningFromOrder`) · `4` order id  

**Idempotency:** `driver_order_request:{orderId}:{deliveryManId}`

**Super Admin `GET|PUT /api/admin/whatsapp/order-notify/super-admin`** also includes:

```json
{
  "driver_whatsapp_notifications_enabled": false,
  "settings": {
    "driverWhatsapp": {
      "envEnabled": false,
      "notificationsEnabled": false,
      "notificationsStartedAt": null
    }
  }
}
```

Enabling `driver_whatsapp_notifications_enabled` sets `driver_whatsapp_notifications_started_at` (no historical queued sends after re-enable).

```env
WHATSAPP_DRIVER_NEW_ORDER_ENABLED=0
TWILIO_CONTENT_SID_DRIVER_ORDER_REQUEST_HE=HX5d77f3dfe6d2448afe58f7f79c8657be
TWILIO_CONTENT_SID_DRIVER_ORDER_REQUEST_EN=HX805922f6b90bf8f21a1a405f6184e774
```

```env
WHATSAPP_RESTAURANT_NEW_ORDER_ENABLED=1
WHATSAPP_RESTAURANT_NEW_ORDER_V3_ENABLED=0
WHATSAPP_SUPER_ADMIN_NEW_ORDER_ENABLED=0
WHATSAPP_RESTAURANT_DAILY_SALES_ENABLED=1
WHATSAPP_RESTAURANT_DAILY_SALES_MODE=closing
WHATSAPP_RESTAURANT_DEFAULT_LANG=he
TWILIO_CONTENT_SID_NEW_ORDER_REQUEST_HE=HX…
TWILIO_CONTENT_SID_NEW_ORDER_REQUEST_EN=HX…
TWILIO_CONTENT_SID_NEW_ORDER_REQUEST_V3_HE=HX116d3814af35dedb1bedf9bd8e71c9ed
TWILIO_CONTENT_SID_NEW_ORDER_REQUEST_V3_EN=HXc5541ee2aa4c4ac3c049da805306a320
TWILIO_CONTENT_SID_SUPER_ADMIN_NEW_ORDER_HE=HXa7e8659c8e361547137632e3f2849911
TWILIO_CONTENT_SID_SUPER_ADMIN_NEW_ORDER_EN=HX27bc974df0824734492b49f13a73620b
TWILIO_CONTENT_SID_DAILY_SALES_REPORT_HE=HX…
TWILIO_CONTENT_SID_DAILY_SALES_REPORT_EN=HX…
```

## Post-delivery app store review

Requires marketing opt-in (same as abandoned cart). Does **not** change `order_delivered` templates.

| Gate | Control |
|------|---------|
| Deployment | `WHATSAPP_APP_REVIEW_ENABLED=1` |
| Runtime | Admin panel → WhatsApp → Post-delivery app store review |
| Delay / cooldown | Panel minutes & days (defaults from `WHATSAPP_APP_REVIEW_DELAY_MINUTES`, `WHATSAPP_APP_REVIEW_COOLDOWN_DAYS`) |

**Template variables:** `1` customer name · `2` restaurant · `3` primary store URL · `4` secondary URL (unknown platform: both stores)  
**Idempotency:** `app_store_review:order:{orderId}` · rolling cooldown per customer from last successful send

```env
WHATSAPP_APP_REVIEW_ENABLED=0
WHATSAPP_APP_REVIEW_DELAY_MINUTES=20
WHATSAPP_APP_REVIEW_COOLDOWN_DAYS=60
TWILIO_CONTENT_SID_APP_STORE_REVIEW_HE=
TWILIO_CONTENT_SID_APP_STORE_REVIEW_EN=
```

Admin: `GET|PUT /api/admin/whatsapp/app-review`

## Notes

- Login OTP still sends **SMS**; WhatsApp OTP is additive when `WHATSAPP_OTP_ENABLED=1`.
- OTP codes are **not** stored in `whatsapp_messages` variables.
- Media banners: set `TWILIO_WHATSAPP_MEDIA_ENABLED=1` only after Twilio verifies media URLs.
- Restaurant new-order / daily sales are **utility** (no marketing opt-in).
