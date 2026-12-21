# Flutter Driver — scheduled delivery banner

**Audience:** Driver Flutter app  
**Backend:** `gizra-backend`  
**Deploy order:** Ship backend first, then update the driver app to read new fields (backward compatible).

---

## Rule (do not use `schedule_at` alone)

Show the scheduled banner only when:

```text
is_preorder == true
```

`is_preorder` is computed server-side with the same rules as `isMarketplaceDeliveryPreorder()` (60s lead time, respects `scheduled: false`). ASAP orders may still have non-null `schedule_at` equal to placement time.

---

## REST endpoints (updated fields)

| Method | Path | Cards |
|--------|------|--------|
| GET | `/api/delivery-man/orders/latest` | Available / request pool |
| GET | `/api/delivery-man/orders/active` | Active deliveries |
| GET | `/api/delivery-man/orders/:id` | Detail |

### Scheduling fields (all above)

| Field | Type | Notes |
|-------|------|--------|
| `scheduled` | boolean | DB flag at placement |
| `schedule_at` | string \| null | ISO-8601 UTC |
| `created_at` | string \| null | ISO-8601 UTC |
| `is_preorder` | boolean | **Use for banner** |
| `schedule_timezone` | string | e.g. `Asia/Jerusalem` |
| `schedule_display` | string \| null | Pre-formatted English label |

---

## Socket.IO — `order_request`

Same scheduling fields are included on `order_request` (driver pool). Refetch `GET /delivery-man/orders/latest` on event; optional: read fields from socket for faster UI.

**Unchanged:** Drivers still receive pool pushes only inside the existing **45-minute** window (`passesDriverPoolSchedulePolicy`). Far-future scheduled jobs appear in REST only after policy allows — banner applies when the card is shown.

---

## Example — ASAP (list card)

```json
{
  "id": "100001",
  "order_status": "confirmed",
  "scheduled": false,
  "schedule_at": "2026-12-18T10:00:00.000Z",
  "created_at": "2026-12-18T10:00:00.000Z",
  "is_preorder": false,
  "schedule_timezone": "Asia/Jerusalem",
  "schedule_display": null
}
```

## Example — scheduled (in pool window)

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

---

## UI placement

On **available** (`latest`) and **active** cards:

1. If `is_preorder`, show banner **above** pickup and drop-off addresses.
2. Prefer `schedule_display` from API (already in `schedule_timezone`).
3. If formatting locally, use `schedule_timezone` with `Intl` / `timezone` package — **not** device local TZ for the delivery slot.

Suggested copy (match Super Admin):

```text
⏰ SCHEDULED ORDER: {schedule_display}
```

---

## Order notes vs address

| Field | Use in driver UI |
|-------|------------------|
| `customer.address` / `delivery_address_parsed` | Drop-off location |
| `delivery_instruction` | **Note to driver** (הערה לשליח) from checkout |
| `order_note` | Optional order / restaurant note — **not** the formatted address |

Some consumer app versions mistakenly sent the piped address string (`… \| Street: … \| House: …`) in `order_note`. The API now strips that duplicate on **GET detail / latest / active** and on new **place order** writes. Prefer `delivery_instruction` for driver messaging; treat `order_note: null` as “no extra note”.

---

## Backward compatibility

- Older backends: omit `is_preorder` — hide banner or treat as false; do not infer from `schedule_at` alone.
- New backend + old app: unchanged behavior until app reads `is_preorder`.

---

## Related docs

- `docs/FLUTTER_SCHEDULE_ORDER.md` — consumer scheduling & vendor POS
- Driver pool policy: `DRIVER_SCHEDULE_POOL_WINDOW_MINUTES` (45) — **not modified** by this work