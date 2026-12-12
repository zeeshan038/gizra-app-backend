# Gizra POS reliability — React Super Admin guide

Monitoring only. POS presence does **not** block orders or escalation.

---

## Restaurant list

```http
GET /api/admin/restaurants/list?page=1&limit=15
Authorization: Bearer <admin token>
```

Existing filters and pagination unchanged. Each restaurant object now includes:

| Field | Type | Meaning |
|-------|------|---------|
| `pos_status` | string | `online` \| `offline` \| `not_registered` \| `not_applicable` |
| `pos_last_seen_at` | ISO8601 \| null | Latest `last_seen_at` across terminals |
| `pos_last_ack_at` | ISO8601 \| null | Latest `last_ack_at` across terminals |
| `pos_terminal_count` | number | Registered tablets for this storefront |
| `pos_online_terminal_count` | number | Terminals seen within online threshold |

Example row fragment:

```json
{
  "id": 12,
  "name": "Cafe Example",
  "pos_status": "online",
  "pos_last_seen_at": "2026-12-12T18:05:12.000Z",
  "pos_last_ack_at": "2026-12-12T18:04:55.000Z",
  "pos_terminal_count": 2,
  "pos_online_terminal_count": 1
}
```

Aggregates are loaded in **one batched query** per list page (no per-row terminal queries).

---

## `pos_status` meanings

| Status | When |
|--------|------|
| `not_applicable` | `restaurant.pos_system` is not true (third-party POS or non-Gizra POS). |
| `not_registered` | Gizra POS restaurant, no `pos_terminals` rows yet. |
| `online` | At least one terminal `last_seen_at` within threshold (default **30s**). |
| `offline` | Terminals exist, all stale vs threshold. |

Computed at request time — there is no stored “online boolean”.

Configurable: `POS_TERMINAL_ONLINE_THRESHOLD_SEC` (server env).

---

## Terminal diagnostics

```http
GET /api/admin/restaurants/{restaurant_id}/pos-terminals
Authorization: Bearer <admin token>
```

### Response

```json
{
  "status": true,
  "data": {
    "restaurant_id": 12,
    "pos_system": true,
    "pos_status": "online",
    "pos_last_seen_at": "2026-12-12T18:05:12.000Z",
    "pos_last_ack_at": "2026-12-12T18:04:55.000Z",
    "pos_terminal_count": 2,
    "pos_online_terminal_count": 1,
    "terminals": [
      {
        "id": "1",
        "terminal_id": "uuid-tablet-a",
        "vendor_id": 99,
        "app_version": "2.4.1",
        "online": true,
        "last_seen_at": "2026-12-12T18:05:12.000Z",
        "last_ack_at": "2026-12-12T18:04:55.000Z",
        "created_at": "2026-12-01T10:00:00.000Z",
        "updated_at": "2026-12-12T18:05:12.000Z"
      }
    ]
  }
}
```

404 if restaurant id invalid/missing.

---

## Green / red indicator (UI suggestion)

| Indicator | Condition |
|-----------|-----------|
| Gray / hidden | `pos_status === 'not_applicable'` |
| Yellow | `not_registered` (POS enabled, no tablet yet) |
| Green | `online` |
| Red | `offline` |

Optional detail: show `pos_online_terminal_count` / `pos_terminal_count` as subtitle (e.g. `1/2 online`).

---

## Last seen display and refresh

- Display `pos_last_seen_at` as relative time (“30s ago”) in local timezone.
- **List refresh:** on page load and manual refresh; optional auto-refresh every **30–60s** on restaurant list (matches server threshold).
- **Detail drawer:** call `pos-terminals` when opening a row; refresh every **15s** while drawer open for live diagnostics.
- `last_ack_at` indicates last successful **POS order acknowledgement** (device received order), not kitchen accept.

---

## Multiple terminals

- Several rows per restaurant are normal (kitchen + counter, backup tablet).
- `pos_online_terminal_count` &lt; `pos_terminal_count` → partial outage (one tablet asleep).
- Same `terminal_id` on different restaurants are **different rows** (multi-storefront chain on one device).

---

## What this does not show

- FCM/socket delivery success (see fulfillment/outbox tooling separately).
- Escalation voice/WhatsApp history (future ops tooling; escalation is off by default).
- Third-party POS connectivity.

---

## Related docs

- Flutter client: `docs/POS_RELIABILITY_FLUTTER_GUIDE.md`
- Deployment: `docs/POS_RELIABILITY_DEPLOYMENT.md`