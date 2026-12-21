# Scheduled orders — what Admin and Driver see

**Audience:** Backend, Super Admin web (`adminPannel`), Driver Flutter  
**Backend:** `gizra-backend`  
**Related:** `FLUTTER_SCHEDULE_ORDER.md` (consumer checkout), `FLUTTER_DRIVER_SCHEDULED_BANNER.md` (driver UI), `ADMIN_ORDER_ALERT_ACK.md` (ack behaviour), Swagger tag **Admin Order Alerts** + `OrderScheduleContract`

---

## Summary

When a customer places a **genuine preorder** (future delivery slot), **Super Admin is notified immediately** (sound, modal, socket, poll) and sees a **scheduled label** on alert, list, and detail. **Drivers do not get pool requests until the existing ~45-minute window** before `schedule_at`; once visible, cards include the same scheduling metadata and the app should show a **scheduled banner** when `is_preorder === true`.

ASAP / instant deliveries behave as before: admin gets a normal new-order alert; drivers see the order in the pool right away; **no** scheduled banner (`is_preorder: false`).

---

## Do not use `schedule_at` alone

| Field | Meaning |
|-------|---------|
| `scheduled` | DB flag from consumer placement |
| `schedule_at` | Customer slot (ISO-8601 UTC). ASAP orders may still have `schedule_at` ≈ `created_at` |
| **`is_preorder`** | **Server-computed.** Same rules as `isMarketplaceDeliveryPreorder()` — slot more than **60s** after `created_at`, and `scheduled !== false` |
| `schedule_timezone` | Business TZ (default `Asia/Jerusalem`) |
| `schedule_display` | English label for UI, e.g. `Sunday, 20/12/2026 at 19:30`; **null** when not a preorder banner case |

**UI rule (admin + driver):** show the scheduled banner only when `is_preorder === true` and `schedule_display` is non-null.

Implementation: `src/utils/order/scheduleContract.ts`, `src/utils/order/marketplacePreorder.ts`.

---

## Timeline: customer places a preorder for tomorrow 19:30

```mermaid
sequenceDiagram
  participant C as Consumer app
  participant API as gizra-backend
  participant A as Super Admin
  participant D as Driver pool

  C->>API: POST /consumer/order/place (schedule_at future)
  API->>API: Order eligible after payment rules
  API->>A: admin_incoming_order + poll pending_alerts
  Note over A: Modal + SCHEDULED ORDER label immediately
  Note over D: No order_request yet (outside 45m window)
  API->>D: ~45 min before schedule_at
  Note over D: FCM + socket order_request, GET /orders/latest
  Note over D: Card shows schedule_display banner
```

Constants:

| Role | Window | Purpose |
|------|--------|---------|
| Driver pool | **45 minutes** before `schedule_at` | `DRIVER_SCHEDULE_POOL_WINDOW_MINUTES` in `orderHelpers.ts` |
| Admin list (some tabs) | **30 minutes** | `orderScheduledInWhere()` — **not** applied to alerts |

---

## Super Admin

### When alerts fire

An order appears in alerts when **all** of the following hold:

- Business setting **`admin_order_notification`** is enabled
- `checked === false`
- Marketplace order (`order_type !== 'pos'`, `is_manual_dispatch === false`)
- Payment gate: not unpaid `digital_payment` with `order_status === 'pending'`

Alerts are **not** gated on the 45-minute driver window or the 30-minute admin list window. A preorder for next week still triggers admin notification as soon as it is eligible.

Emit paths include marketplace fulfillment after payment (`fulfillmentChannelDispatch`, `activatePendingPaymentOrder`). Socket: event **`admin_incoming_order`**, room **`admin:notifications`**, admin JWT with `role_id` + `admins` row.

Eligibility: `src/utils/admin/orders/adminIncomingOrderEligibility.ts`.

### What the admin sees

| Surface | Content |
|---------|---------|
| **New order modal** | Restaurant, amount, order id, payment; **`⏰ SCHEDULED ORDER: {schedule_display}`** when `is_preorder` |
| **Socket / poll** | Same metadata as modal (`pending_alerts[]` items match socket payload) |
| **Order list** | `ScheduledOrderBadge` on rows with `is_preorder` |
| **Order detail** | Full order + schedule contract fields |

Suggested copy (web already uses this):

```text
⏰ SCHEDULED ORDER: {schedule_display}
```

### Admin APIs

Base path: `/api/admin/...` — Bearer admin JWT.

| Method | Path | Body | Response highlights |
|--------|------|------|---------------------|
| GET | `/orders/new-order-alert` | — | `{ status, data: { enabled, new_order, play_sound, latest_order_id, latest_schedule, pending_alerts[], type } }`. Max **25** items in `pending_alerts`. Does **not** set `checked`. |
| POST | `/orders/:orderId/acknowledge` | — | `{ status: true, msg: "Acknowledged" }` — marks **one** order `checked` |
| GET | `/orders` | query filters | Rows include `OrderScheduleContract` fields. Opening list does **not** bulk-ack. |
| GET | `/orders/:orderId` | — | Detail + schedule fields; marks this order `checked` |

**Poll item / socket payload shape** (scheduling + alert identity):

```json
{
  "event_id": "admin_incoming_order:100584",
  "order_id": 100584,
  "restaurant_id": 5,
  "restaurant_name": "Quatta Cafe",
  "order_amount": 89.5,
  "order_type": "delivery",
  "payment_method": "cash_on_delivery",
  "order_status": "confirmed",
  "scheduled": true,
  "schedule_at": "2026-12-20T17:30:00.000Z",
  "created_at": "2026-12-18T09:00:00.000Z",
  "is_preorder": true,
  "schedule_timezone": "Asia/Jerusalem",
  "schedule_display": "Sunday, 20/12/2026 at 19:30"
}
```

On socket wire, `order_id` is a **string**; on poll, `order_id` is a **number**. Dedupe clients on `event_id`.

### Admin list tabs vs far-future preorders

| Tab / filter | Far-future scheduled order in list? |
|--------------|-------------------------------------|
| **All** | Yes (no 30m window) |
| **Scheduled** | Yes (`scheduled: true`) |
| **Processing / Pending / …** (ongoing) | May be hidden until within **~30 minutes** of `schedule_at` (`orderScheduledInWhere`) |
| **Alerts** | Yes, immediately when eligible |

### Acknowledgement (`checked`)

| Action | Sets `orders.checked`? |
|--------|-------------------------|
| POST `/orders/:orderId/acknowledge` | This order only |
| GET `/orders/:orderId` | This order only |
| GET `/orders` (list) | **No** bulk clear |

See `ADMIN_ORDER_ALERT_ACK.md`.

### Admin web references

- `adminPannel/src/features/orders/context/AdminIncomingOrdersContext.jsx` — socket + poll
- `adminPannel/src/features/orders/components/ScheduledOrderBadge.jsx`
- `adminPannel/src/features/orders/components/NewOrderAlertModal.jsx`

---

## Driver

### When the order appears

| Phase | Driver experience |
|-------|-------------------|
| **Right after customer places far-future preorder** | **Not** in `GET /delivery-man/orders/latest`; **no** `order_request` push/socket |
| **Within ~45 minutes of `schedule_at`** | Order enters zone pool: FCM + **`order_request`**, visible on **latest** |
| **After accept** | **Active** list + **detail** include schedule fields |

Policy: `passesDriverPoolSchedulePolicy()` — ASAP orders (`is_preorder === false`) are **not** delayed by `schedule_at`.

### What the driver sees (when the card exists)

Same **`OrderScheduleContract`** on:

| Method | Path |
|--------|------|
| GET | `/api/delivery-man/orders/latest` |
| GET | `/api/delivery-man/orders/active` |
| GET | `/api/delivery-man/orders/:id` |

Socket **`order_request`** includes the same scheduling keys; clients should still refetch **latest** on event.

**Flutter UI:** if `is_preorder`, show banner above pickup/drop-off:

```text
⏰ SCHEDULED ORDER: {schedule_display}
```

Prefer server `schedule_display` (already in `schedule_timezone`). See `FLUTTER_DRIVER_SCHEDULED_BANNER.md`.

### Example — preorder in pool window

```json
{
  "id": "100584",
  "order_status": "confirmed",
  "scheduled": true,
  "schedule_at": "2026-12-20T17:30:00.000Z",
  "created_at": "2026-12-18T09:00:00.000Z",
  "is_preorder": true,
  "schedule_timezone": "Asia/Jerusalem",
  "schedule_display": "Sunday, 20/12/2026 at 19:30"
}
```

### Example — ASAP (no banner)

```json
{
  "scheduled": false,
  "schedule_at": "2026-12-18T10:00:00.000Z",
  "created_at": "2026-12-18T10:00:00.000Z",
  "is_preorder": false,
  "schedule_display": null
}
```

### Driver code references

- `src/utils/deliveryman/orderHelpers.ts` — pool filter + list mapping
- `src/utils/deliveryman/orderDetailMapper.ts` — detail mapping
- `src/utils/deliveryman/orderPoolBroadcast.ts` — broadcast gating

---

## Side-by-side

| | **Super Admin** | **Driver** |
|--|-----------------|------------|
| **Notify timing** | As soon as order is alert-eligible | Pool ~**45 min** before `schedule_at` (preorder only) |
| **Channels** | Modal, sound, `admin_incoming_order`, poll | FCM, `order_request`, REST |
| **Scheduled label** | Modal, list, detail | Request/active/detail when order is shown |
| **Gate field** | `is_preorder` + `schedule_display` | Same |
| **ASAP order** | Normal alert, no scheduled badge | Immediate pool, no banner |

---

## What did **not** change

- Consumer slot validation and `POST /consumer/order/place` body (`FLUTTER_SCHEDULE_ORDER.md`)
- Driver **45-minute** pool window logic (only unified `is_preorder` detection)
- Vendor POS / kitchen flows
- T−45 workers and manual dispatch rules

---

## Swagger

After backend changes, run from `gizra-backend`:

```bash
npm run swagger:gen
```

Overlay: `swagger.scheduled-orders.overlay.json` — paths **Admin Order Alerts**, schemas **`OrderScheduleContract`**, **`AdminNewOrderAlertResponse`**, driver list/detail `allOf` extensions.

---

## Testing

### Automated (no DB)

```bash
cd gizra-backend
npm run test:schedule-contract-admin
npm run build
```

### Manual checklist

| # | Scenario | Expected |
|---|----------|----------|
| 1 | Place **preorder** (tomorrow slot), eligible payment | Admin modal + badge; `new-order-alert` lists order with `is_preorder: true` |
| 2 | Same order, driver **before** T−45 | Not on `orders/latest`, no `order_request` |
| 3 | Same order, driver **inside** T−45 | On `latest`; `is_preorder` + `schedule_display` on card |
| 4 | Place **ASAP** delivery | Admin alert without scheduled badge; driver pool immediate; `is_preorder: false` |
| 5 | Open admin **order list** only | Unchecked preorder still in `new-order-alert` |
| 6 | POST **acknowledge** or open **detail** | That order leaves `pending_alerts`; others remain if unchecked |
| 7 | Unpaid **digital** pending | Not in admin alerts until paid / status moves |

---

## Key backend files

| Area | Path |
|------|------|
| Schedule contract | `src/utils/order/scheduleContract.ts` |
| Preorder detection | `src/utils/order/marketplacePreorder.ts` |
| Admin alert data | `src/utils/admin/orders/newOrderAlert.ts` |
| Admin socket payload | `src/utils/admin/orders/adminIncomingOrderEmit.ts` |
| Admin ack | `src/utils/admin/orders/acknowledgeOrder.ts` |
| Admin list scope | `src/utils/admin/orders/orderScopeHelpers.ts` |
| Driver pool window | `src/utils/deliveryman/orderHelpers.ts` |
| Socket types | `src/types/sockets/realtime.ts` |

---

## Deploy order

1. Deploy **gizra-backend** (schedule contract + admin socket + ack behaviour).  
2. Deploy **adminPannel** (socket, badge, modal, ack).  
3. Ship **driver app** when ready — new fields are backward compatible; hide banner if `is_preorder` is missing.