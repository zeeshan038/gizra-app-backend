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
| New order request | `gizra_new_order_request_v2_he/en` | `WHATSAPP_RESTAURANT_NEW_ORDER_ENABLED=1` | On `sendNewOrderNotification` (valid new order) |
| Daily sales report | `gizra_daily_sales_report_he/en` | `WHATSAPP_RESTAURANT_DAILY_SALES_ENABLED=1` | Worker: after `closeing_time` (default) or midnight Israel |

**New order v2 variables:** `1` name · `2` order # · `3` amount · `4` **order id only**  
Twilio button URL: `https://restaurant.gizra.app/orders/detail/{{4}}`  
Restaurant Panel: unauthenticated deep links go to `/login?redirect=/orders/detail/{id}`, then back after login. Vendor API still scopes orders to the logged-in restaurant.

Phone: `restaurants.phone`, fallback `vendors.phone`.  
Language: `WHATSAPP_RESTAURANT_DEFAULT_LANG` (default `he`) — restaurants have no language column yet.  
Idempotency: `restaurant_new_order:{orderId}`, `restaurant_daily_sales:{restaurantId}:{YYYY-MM-DD}`.

```env
WHATSAPP_RESTAURANT_NEW_ORDER_ENABLED=1
WHATSAPP_RESTAURANT_DAILY_SALES_ENABLED=1
WHATSAPP_RESTAURANT_DAILY_SALES_MODE=closing
WHATSAPP_RESTAURANT_DEFAULT_LANG=he
TWILIO_CONTENT_SID_NEW_ORDER_REQUEST_HE=HX…
TWILIO_CONTENT_SID_NEW_ORDER_REQUEST_EN=HX…
TWILIO_CONTENT_SID_DAILY_SALES_REPORT_HE=HX…
TWILIO_CONTENT_SID_DAILY_SALES_REPORT_EN=HX…
```

## Notes

- Login OTP still sends **SMS**; WhatsApp OTP is additive when `WHATSAPP_OTP_ENABLED=1`.
- OTP codes are **not** stored in `whatsapp_messages` variables.
- Media banners: set `TWILIO_WHATSAPP_MEDIA_ENABLED=1` only after Twilio verifies media URLs.
- Restaurant new-order / daily sales are **utility** (no marketing opt-in).
