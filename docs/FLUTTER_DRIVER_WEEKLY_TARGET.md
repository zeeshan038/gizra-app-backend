# Flutter Driver — Weekly Punch-Card & Target Lock (Phase 1)

Backend-only contract. **No Flutter changes in this phase** — integrate when ready.

## Feature flags (defaults)

- Weekly tracking: **off** until Super Admin enables `dm_weekly_target_enabled`.
- Auto-lock: **off** until Super Admin enables `dm_weekly_target_enforcement_enabled` (monitoring-only when feature on, enforcement off).

## Timezone & week

- **Timezone:** `Asia/Jerusalem` (DST-safe).
- **Week:** Sunday 00:00 Israel through **before** next Sunday 00:00 (half-open interval in UTC in API timestamps).

## Driver HTTP APIs

### `GET /api/delivery-man/weekly-target`

**Auth:** Bearer delivery-man JWT (existing).

**Response `data` (example):**

```json
{
  "feature_enabled": true,
  "enforcement_enabled": false,
  "monitoring_only": true,
  "timezone": "Asia/Jerusalem",
  "week_key": "2025-12-14",
  "week_starts_at": "2025-12-13T22:00:00.000Z",
  "week_ends_at": "2025-12-20T22:00:00.000Z",
  "next_reset_at": "2025-12-20T22:00:00.000Z",
  "target_deliveries": 6,
  "completed_deliveries": 3,
  "remaining_deliveries": 3,
  "target_met": false,
  "in_program": true,
  "counting_this_week": true,
  "grace": {
    "first_counting_week_starts_at": "2025-12-13T22:00:00.000Z"
  },
  "exempt_this_week": false,
  "restriction": {
    "active": false,
    "restriction_type": null,
    "locked_at": null,
    "explanation_submitted": false,
    "explanation_submitted_at": null
  },
  "failed_week": null,
  "first_enforceable_week_starts_at": "2025-12-20T22:00:00.000Z"
}
```

When locked, `restriction.active === true` and `failed_week` may describe the missed week.

### `POST /api/delivery-man/weekly-target/explanation`

**Auth:** Bearer JWT.

**Body:**

```json
{
  "explanation": "Reserve duty slip attached in office; deliveries blocked mid-week."
}
```

**Success:** `200` — does **not** unlock the account.

**Errors:** `400` if no active weekly restriction.

## Error code — new orders / go online

HTTP **403** with:

```json
{
  "status": false,
  "msg": "Weekly delivery target not met. New orders are blocked until admin unlock.",
  "code": "COURIER_WEEKLY_TARGET_LOCKED"
}
```

**Applies to:**

- `PUT /api/delivery-man/profile/status` when going **online**
- `PUT /api/delivery-man/orders/:id/accept`
- Admin assignment to this courier (driver sees fewer pool jobs: `GET /api/delivery-man/orders/latest` returns `[]` while locked)

**Does not block:**

- Login / `whoami` / profile / earnings
- `PUT /api/delivery-man/orders/:id/status` for **already assigned** trips (including `delivered`)

## Punch-card UI (recommended)

1. Poll or refresh `GET /weekly-target` on home open and after each deliver.
2. Progress ring: `completed_deliveries` / `target_deliveries`.
3. Countdown: `DateTime.parse(next_reset_at).difference(DateTime.now().toUtc())` (display in Israel local).
4. If `!feature_enabled`, hide module (old apps unaffected).

## Restriction screen

Show when `restriction.active`:

- Failed week summary from `failed_week`
- Explanation form → `POST .../explanation` if `!explanation_submitted`
- Copy: unlock requires Super Admin

## Active deliveries

Do not block in-app navigation to in-flight orders. Backend still allows status updates for assigned orders.

## Socket.io (optional)

**Event:** `driver_restriction_changed`  
**Room:** existing `delivery_man:{id}` session.

**Payload example:**

```json
{
  "restriction_type": "weekly_delivery_target",
  "active": true,
  "code": "COURIER_WEEKLY_TARGET_LOCKED"
}
```

Refresh `GET /weekly-target` on this event.

## FCM / topic pool (important)

Zone **topic** `order_request` broadcasts are **not** suppressed server-side for locked couriers. The app **must not call accept** when `restriction.active` (accept API returns 403). Optionally hide/disable pool UI when locked.

## Backward compatibility

- New routes only; existing endpoints unchanged.
- Unknown JSON fields: ignore.
- Socket event: ignore if unhandled.

## Deployment sequence (recommended)

1. Deploy backend + admin (feature **off**).
2. Run DB migration on **dev/staging** only until sign-off.
3. Enable feature (monitoring-only) → verify counts vs support reports.
4. Enable enforcement after one full Israel week.
5. Ship Flutter UI reading `weekly-target` + 403 handling.
6. Document support unlock flow in Super Admin → Courier Performance → Locked Couriers.

## Credits & counting rules

- Counts use **`orders.delivered`** for the assigned courier at completion.
- Not `accepted` timestamps or `delivery_men.order_count`.
- POS orders excluded; delivery + manual dispatch included when a courier is assigned.