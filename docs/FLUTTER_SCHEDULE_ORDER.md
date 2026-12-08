# Flutter — Scheduled / pre-order delivery

**Audience:** Consumer Flutter app  
**Backend:** `gizra-backend` (Asia/Jerusalem default timezone)

---

## Config (`GET /api/consumer/config`)

| Field | Use |
|-------|-----|
| `schedule_order` | Global kill switch (defaults **on** if unset) |
| `schedule_order_slot_duration` | Slot step in **minutes** (defaults **30** if unset/0) |
| `instant_order` | Global instant orders |
| `customer_date_order_sratus` / `customer_order_date` | Max days ahead (when enabled) |

---

## Restaurant payloads (list, discover, detail)

New fields on restaurant objects:

| Field | Meaning |
|-------|---------|
| `schedule_order` | This restaurant allows schedule **and** global is on |
| `instant_order` | Restaurant + global instant |
| `can_schedule` | User may pick `schedule_at` |
| `preorder_available` | Restaurant closed by hours but **`can_schedule`** — show **Pre-order / Schedule** badge |
| `schedules` | Weekly hours: `{ day, opening_time, closing_time }` (`day` 0=Sun…6=Sat) |
| `schedules` + config slot duration | Build date/slot picker in app timezone from `config.timezone` |

**UX:** Do **not** block restaurant entry when `can_order === false` if `can_schedule === true`. Show badge when `preorder_available`.

---

## Checkout

`POST /consumer/order/quote`  
`POST /consumer/order/place`  
`POST /consumer/order/generate-payment-link` (same body + `schedule_at` ISO-8601)

| Field | Required for schedule |
|-------|------------------------|
| `schedule_at` | ISO datetime with offset (e.g. `2026-06-15T18:30:00+03:00`) |

Server validates:

- Global + restaurant schedule enabled  
- Not in the past  
- Within max days (`customer_order_date`)  
- Not during active temporary pause window  
- **Inside weekly `restaurant_schedule` at `schedule_at`** (Israel timezone)  
- Item `food_selling_time` at scheduled moment  

Instant orders (no `schedule_at`) require `instant_order` on restaurant + global.

**Backend `scheduled` flag:** set only when `schedule_at` is a genuine pre-order slot (materially after placement). Do **not** send `schedule_at` on instant checkout — ETA-only timestamps incorrectly delay driver dispatch.

### HyperPay

Payment-first flow stores checkout including `schedule_at`; `complete-checkout-payment` uses the same validation.

---

## Error codes

| `code` | When |
|--------|------|
| `schedule_at` | Schedule disabled or horizon exceeded |
| `order_time` | Closed at selected time or paused |
| `instant_order` | Instant off — user must schedule |
| `food_selling_time` | Item not sold at scheduled time |

---

## Restaurant panel

- `new_order` socket/FCM includes `scheduled`, `schedule_at`.  
- **~45 minutes before** `schedule_at`, worker sends another `new_order` with `reminder: true` (FCM title “Scheduled order soon”).

### Vendor order list (Web Panel + Flutter vendor/POS)

`GET /vendor/orders`

| Query | Meaning |
|-------|---------|
| `type=scheduled` | Future pre-orders only (`schedule_at` more than **45** minutes away) — **Scheduled** tab |
| `type=active` | Operational queue (excludes that scheduled bucket) |
| `status=scheduled` | Same bucket as `type=scheduled` (backward compatible) |
| `status=pending` (etc.) | Status filter **and** active queue (future pre-orders hidden from Pending) |

List rows include `scheduled` and `schedule_at` (ISO). Scheduled tab sorts by `schedule_at` ascending.

`GET /vendor/orders/counts` — `scheduled` count uses the same scheduled bucket.

---

## Driver app

| When | What |
|------|------|
| At **place order** | No `order_request` push (job is not in the pool yet). |
| **~45 minutes before** `schedule_at` | Backend worker sends **FCM `order_request`** + socket `order_request` (same as instant pool), if the order is still unassigned and status is pool-eligible (`confirmed`, `accepted`, `processing`, `handover`, or special `pending` rules). |
| Status change in window | Same push path if the T-45 worker has not run yet; `driver_broadcast_sent_at` prevents duplicate FCM. |

`GET /delivery-man/orders/latest` only returns scheduled jobs inside the **45-minute** window (`DRIVER_SCHEDULE_POOL_WINDOW_MINUTES`).

FCM payload: `type: order_request`, description mentions scheduled time when `scheduled=true`.