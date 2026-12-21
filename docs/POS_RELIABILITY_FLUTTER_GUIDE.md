# Gizra POS reliability — Flutter integration guide

Backend phases 2–4: poll recovery, POS acknowledgement, optional escalation (server-side), terminal presence. This document is for the **Flutter vendor POS** app only.

Base path: `/api/vendor/orders` (requires vendor JWT unless noted).

---

## Authentication

- Use the existing **vendor login** flow; JWT must include `restaurant_id` for the active storefront.
- Every request: `Authorization: Bearer <token>`.
- Restaurant scope is taken from the token — never send a different `restaurant_id` in the body for ack or poll.
- When the user switches storefront in the app, obtain a **new token** for that `restaurant_id` before polling or acking.

---

## Stable terminal ID

- Generate once per app install (or per POS profile), e.g. UUID v4, max **64** characters.
- Persist in secure/local storage (`SharedPreferences` / `flutter_secure_storage`).
- Reuse the same value across restarts, upgrades, and polls.
- Send as `terminal_id` on poll and heartbeat (see below).
- **Multi-storefront:** the same physical tablet may use the **same** `terminal_id` on different restaurants; the server stores one row per `(restaurant_id, terminal_id)`.

Optional: send `app_version` (e.g. `package_info.version`, max 64 chars) for support diagnostics.

---

## Polling (every 10 seconds)

Recommended interval: **10s** while the POS session is active (kitchen / incoming-order screen).

### Request

```http
GET /api/vendor/orders/recent?after_id={latest_id}&limit=20&include_unacked=1&unacked_after_id=0&terminal_id={terminal_id}&app_version=2.4.1
Authorization: Bearer …
```

| Query | Required | Notes |
|-------|----------|--------|
| `after_id` | Yes | Last `latest_id` from previous response (0 on cold start). |
| `limit` | No | Default 20, max 50. |
| `include_unacked` | No | `1` / `true` enables recovery stream. |
| `unacked_after_id` | With recovery | Keyset cursor; use `next_unacked_after_id` from prior page. **Do not use offset.** |
| `terminal_id` | Recommended | Registers/updates terminal presence. Omit only on legacy builds. |
| `app_version` | Optional | Diagnostic. |

### Response (shape)

```json
{
  "status": true,
  "data": {
    "orders": [
      {
        "id": "12345",
        "event_id": "pos:12:new_order:12345",
        "event_type": "new_order",
        "pos_acknowledged": false,
        "recovery": true
      }
    ],
    "latest_id": 12345,
    "limit": 20,
    "unacked_returned": 1,
    "unacked_has_more": false,
    "next_unacked_after_id": 12340
  }
}
```

- Advance **`latest_id`** only from incremental orders actually returned (server already caps this).
- For recovery pages, loop with `unacked_after_id = data.next_unacked_after_id` while `unacked_has_more` is true.
- Poll with **no orders** still updates presence when `terminal_id` is sent.

### Standalone heartbeat (optional)

If the app is open but not polling orders (e.g. settings-only session):

```http
POST /api/vendor/orders/pos-heartbeat
Content-Type: application/json
Authorization: Bearer …

{ "terminal_id": "…", "app_version": "2.4.1" }
```

---

## POS acknowledgement

Record that the tablet **received** the order (not accept/confirm in kitchen workflow).

### Request

```http
POST /api/vendor/orders/12345/pos-ack
Content-Type: application/json
Authorization: Bearer …

{
  "event_id": "pos:12:new_order:12345",
  "source": "fcm",
  "terminal_id": "your-terminal-id"
}
```

`source`: `fcm` | `socket` | `poll` (how the client first learned of the order).

### Success

```json
{
  "status": true,
  "msg": "POS acknowledgement recorded",
  "data": {
    "order_id": "12345",
    "acknowledged_at": "2026-12-12T18:00:00.000Z",
    "first_ack": true
  }
}
```

Idempotent retries return `first_ack: false` with HTTP 200.

### Errors

| HTTP | `code` | Action |
|------|--------|--------|
| 404 | `order_not_found` | Wrong restaurant or order id. |
| 400 | `invalid_event_id` | Use `event_id` from FCM/socket/poll for this order. |
| 400 | `not_eligible` | Order not yet eligible (e.g. unpaid HYP). |
| 409 | `terminal_order` | Order already terminal (cancelled/delivered/etc.). |

Call ack **after** showing the incoming order UI, for each order once per `event_id`.

---

## Dedup: FCM, Socket.io, polling

Stable **`event_id`** format (same on all channels):

```text
pos:{restaurant_id}:{variant}:{order_id}
```

`variant`: `new_order`, `scheduled_order`, or `scheduled_reminder` (scheduled T-45 reminder).

Rules:

1. Maintain a local set (or DB) of handled `event_id` values (persist across restart).
2. On FCM **or** socket **or** poll, if `event_id` already handled → skip alarm/print; optionally re-ack (idempotent).
3. Always ack the channel you consumed first with matching `source`.
4. Do not use raw `order_id` alone for dedup across scheduled vs reminder variants.

---

## Auto-print (once per order)

- Key print dedup on **`event_id`** (not only `order_id`).
- Print at most **once per `event_id`** per device.
- If the same order appears in poll recovery (`recovery: true`), skip print if that `event_id` was already printed or acked.

---

## Ring / alarm every 15 seconds until acceptance

Product behavior on the client (server does not ring):

- Start looping alarm when an unaccepted order is active on the POS queue.
- Repeat every **15 seconds** until the vendor **accepts** the order in the normal workflow (`PUT …/status` → `accepted` / `confirmed` / processing per your UX).
- Stop when order leaves pending/confirmed incoming state or is removed from the active queue.
- Combine with `pos_acknowledged`: alarm may continue until **acceptance** even after ack (ack = “seen on device”, not “accepted”).

---

## Restart and reconnection

1. On cold start: `after_id=0`, `include_unacked=1`, `unacked_after_id=0`, full recovery pagination.
2. Reload handled `event_id` set from local storage.
3. Re-subscribe FCM / socket for the current `restaurant_id`.
4. Resume 10s poll with `terminal_id`.
5. For each recovery order with unknown `event_id`, treat as new for alarm; skip if already in handled set.

---

## Multi-storefront

- One login per storefront → distinct JWT `restaurant_id`.
- Reset local `latest_id` / recovery cursors when switching storefront (or keep per-restaurant state in a map).
- `event_id` embeds `restaurant_id` — never reuse ack payloads across stores.

---

## Error handling and retries

| Operation | Retry |
|-----------|--------|
| Poll | Exponential backoff on 5xx; keep polling every 10s on success. |
| pos-ack | Retry on 5xx; do not retry 400/404 except after fixing `event_id`. |
| pos-heartbeat | Same as poll; low priority. |

Network loss: polling is the source of truth for recovery (`include_unacked=1`).

---

## Integration test checklist (client QA)

1. Legacy poll without `terminal_id` still works.
2. Poll with `terminal_id` registers terminal; repeat poll does not duplicate registration.
3. Empty poll updates `last_seen_at` (visible in admin after Phase 4).
4. `include_unacked=1` returns stale unacked orders; pagination with `unacked_after_id` survives ack mid-pagination.
5. `latest_id` does not skip orders when `limit` cuts incremental batch.
6. pos-ack with FCM `event_id` succeeds; duplicate ack idempotent.
7. Wrong `event_id` → 400; wrong restaurant token → 404.
8. COD + wallet orders appear in poll; unpaid HYP excluded from incremental poll.
9. FCM + socket + poll same order → single alarm/print via `event_id` dedup.
10. App restart → recovery fetch + no duplicate print.
11. Switch storefront → isolated orders and terminal rows.
12. Accept order → 15s ring stops.

---

## Related docs

- Admin monitoring: `docs/POS_RELIABILITY_ADMIN_GUIDE.md`
- Deploy / escalation flags: `docs/POS_RELIABILITY_DEPLOYMENT.md`