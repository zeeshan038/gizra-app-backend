# Flutter — Driver monthly zone leaderboard (Phase 2)

Base path: authenticated delivery-man API (`Authorization: Bearer <driver_token>`).

## Endpoint

`GET /api/delivery-man/leaderboard/monthly`

Query (optional):

| Param | Description |
|--------|-------------|
| `month_key` | `YYYY-MM` Israel calendar month (default: current month) |

## Response shape (example)

```json
{
  "status": true,
  "msg": "Success",
  "data": {
    "feature_enabled": true,
    "leaderboard_enabled": true,
    "bonus_enabled": true,
    "zone_id": 3,
    "month_key": "2026-12",
    "month_starts_at": "2026-11-30T22:00:00.000Z",
    "month_ends_at": "2026-12-31T22:00:00.000Z",
    "timezone": "Asia/Jerusalem",
    "top_couriers": [
      { "rank": 1, "name": "David C.", "delivery_count": 42, "is_you": false, "winner_badge": true }
    ],
    "self": {
      "rank": 4,
      "delivery_count": 31,
      "leader_delivery_count": 42,
      "gap_to_first": 11,
      "in_program": true
    },
    "bonus_amount_nis": "500.00",
    "period_finalized": false,
    "winner_status": null,
    "bonus_grant_status": null,
    "refresh_hint": "Poll after marking an order delivered; counts use delivered_at in Asia/Jerusalem."
  }
}
```

When the zone has no leaderboard configured:

```json
{
  "data": {
    "feature_enabled": false,
    "leaderboard_enabled": false,
    "zone_id": 3,
    "month_key": "2026-12",
    "timezone": "Asia/Jerusalem"
  }
}
```

## Privacy

- Top list includes **rank, display name, delivery count only** (no phone, wallet, or customer data).
- Couriers only see competition for **their assigned zone** (`delivery_men.zone_id`).

## Rankings & ties

- Counts use **completed deliveries** with `delivered_at` in the Israel month (`Asia/Jerusalem`).
- Each order counts once toward the zone where the order was fulfilled (order `zone_id` at delivery time).
- **Ties for first place:** month-end outcome is `tie_pending_review`; bonus is not auto-paid to multiple couriers.
- After month close, `period_finalized: true` and `winner_status` reflects admin outcome.

## Feature flags (zone-level)

Configured in Super Admin → Courier Performance → Zone Rewards:

- `leaderboard_enabled` — tracking + UI
- `bonus_enabled` — monthly prize eligible (still requires admin approval before wallet credit)

## Refresh after delivery

1. Driver completes delivery (`PUT …/orders/:id/status` → `delivered`) or admin/vendor delivers.
2. Backend credits monthly ledger asynchronously in the same DB transaction as deliver.
3. Flutter: refresh leaderboard on deliver success (e.g. pull-to-refresh or `GET` after 1–2s).
4. Optional polling while the driver app is on the leaderboard screen (30–60s).

## Bonus display

- `bonus_amount_nis` is the configured/snapshotted prize for the zone-month.
- `bonus_grant_status` may be `pending_approval`, `tie_pending_review`, `approved`, `credited`, etc.
- Wallet credit uses transaction type `dm_monthly_leaderboard_bonus` (separate from per-order settlement).

## Weekly punch-card independence

Monthly tracking runs even when the weekly punch-card feature is off. Weekly exemptions do not reduce monthly delivery counts.