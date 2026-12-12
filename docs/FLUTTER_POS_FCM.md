# Flutter POS — FCM & Socket incoming-order contract

**Implementation guide (alarm, channels, handlers):** [FLUTTER_POS_INCOMING_ORDER_ALARM.md](./FLUTTER_POS_INCOMING_ORDER_ALARM.md)

## Registration

1. After login / `GET /api/vendor/whoami` (mobile), read `data.fcm_topics` (usually one entry).
2. `PUT /api/vendor/fcm-token` with `{ "fcm_token": "<token>", "platform": "mobile" }` on every FCM refresh.
3. Subscribe the device to **`restaurant_panel_{restaurantId}_message`** (same as `fcm_topics[0]`).
4. Do **not** use login `zone_wise_topic` for new orders.

## Dedup — `event_id`

The same logical incoming-order signal may arrive **twice via FCM** (topic + device token) and **once via Socket.IO**.

| Channel | Where |
|---------|--------|
| FCM `data.event_id` | All vendor new-order / scheduled pushes |
| Socket `new_order` | `event_id` on payload |

Format:

```text
pos:{restaurant_id}:{variant}:{order_id}
```

| `variant` | When |
|-----------|------|
| `new_order` | Immediate marketplace order |
| `scheduled_order` | Scheduled order first alert |
| `scheduled_reminder` | ~45 min prep reminder worker |

Flutter should keep a short-lived set (or LRU) of seen `event_id` values and ignore duplicates across FCM and socket.

## FCM `data` fields (vendor new order)

All values are strings.

| Key | Required | Notes |
|-----|----------|--------|
| `event_id` | Yes | Dedup key (see above) |
| `type` | Yes | `new_order` or `scheduled_order` |
| `order_id` | Yes | Platform order id |
| `restaurant_id` | Yes | Must match logged-in restaurant |
| `order_type` | Yes | e.g. `delivery`, `take_away` |
| `title` | Yes | Notification title |
| `body` | Yes | Same text as `description` |
| `description` | Yes | Order message |
| `sound` | Yes | `notification.wav` (app must map to channel sound) |
| `image` / `image_full_url` | Optional | Often omitted |

Legacy keys `title_loc_key` / `body_loc_key` may appear; prefer `body` + `type`.

## Android

- **Mobile POS (`firebase_token`)** — default: **data-only** + `android.priority` high + `ttl` 0. No top-level FCM `notification` (Android would not run `onBackgroundMessage`). The app posts its own tray on channel **`gizra_vendor_orders_v2`** and loops `notification.mp3`.
- **Web panel (`fcm_token_web`)** — unchanged: notification + data, channel id **`stackfood`**.
- Opt-out (legacy hybrid on mobile): `POS_FCM_NEW_ORDER_DATA_ONLY=0`.

Create notification channels as above for each client surface.

## Debug

`POST /api/vendor/notifications/test-push` — includes masked tokens and `fcm_test` diagnostics (Firebase acceptance ≠ device tray delivery).