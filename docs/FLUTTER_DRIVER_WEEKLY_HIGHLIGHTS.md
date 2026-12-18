# Flutter — Weekly zone highlights (Phase 3)

## APIs

### `GET /api/delivery-man/highlights/weekly`

Returns the latest **published** highlight for the driver’s zone.

Key fields:

- `data.highlight.id` — stable UUID (`highlight_public_id`) for deduplication
- `data.highlight.acknowledged` — whether this driver dismissed the popup
- `data.highlight.metrics` — most deliveries, fastest (optional), punch-card achievers count
- No customer names, addresses, or order IDs in the payload (fastest omits order id)

### `POST /api/delivery-man/highlights/weekly/:id/acknowledge`

`:id` = `highlight_public_id` from GET. Idempotent per driver.

## FCM

- `type`: `driver_weekly_highlights`
- `event_id` / `highlight_id`: same UUID as API `highlight.id`
- `title` (Hebrew): `סיכום השבוע {week_key}`
- `body`: summary counts (Hebrew)
- `title_en` / `body_en` / `description_en`: English mirror for bilingual clients
- **Default server config:** push is skipped unless `DM_WEEKLY_HIGHLIGHTS_PUSH_ENABLED=1` on backend

## Socket.io

Event: `driver_weekly_highlights`

Subscribe to the same FCM zone topic rooms (`topic:{deliveryman_wise_topic}`) used at login.

```json
{
  "highlight_id": "uuid",
  "zone_id": 3,
  "week_key": "2026-12-14",
  "period_id": 12,
  "metrics": { "most_deliveries_count": 42, "most_deliveries_tie": false, "fastest_duration_seconds": 620, "punch_card_achievers_count": 5 }
}
```

## Popup rules

1. On home open, call GET highlights.
2. If `highlight != null` && `!acknowledged`, show modal.
3. On socket/FCM with matching `zone_id`, refetch GET and show if not acknowledged.
4. On dismiss, POST acknowledge with `highlight.id`.
5. Store last seen `highlight.id` locally to avoid repeat if API lags.

## Home screen

- Pull-to-refresh triggers GET.
- Optional badge when new highlight exists and not acknowledged.