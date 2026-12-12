# Flutter POS — incoming order alarm (FCM data-only + Socket)

**Audience:** Gizra Restaurant POS (Flutter / Android-first)  
**Backend:** `gizra-backend`  
**Wire contract (FCM fields, topics, dedup):** [FLUTTER_POS_FCM.md](./FLUTTER_POS_FCM.md)  
**Realtime while app is open:** [FLUTTER_SOCKETS.md](./FLUTTER_SOCKETS.md) (vendor `new_order`)  
**Scheduled / reminder pushes:** [FLUTTER_SCHEDULE_ORDER.md](./FLUTTER_SCHEDULE_ORDER.md)

**App:** Android package `com.restaurant.gizraapp`, Firebase project `gizra-f2738`.

---

## Summary

When a consumer places a marketplace order, the vendor must hear a **looping kitchen alarm** even if the POS is **backgrounded or force-stopped**. That only works if:

1. The server sends **data-only**, **high-priority** FCM to `vendors.firebase_token` (mobile POS). **No** top-level FCM `notification` block on that message.
2. The Flutter app registers a **top-level** `FirebaseMessaging.onBackgroundMessage` handler, posts its own Android notification on channel **`gizra_vendor_orders_v2`**, and loops **`notification.mp3`** until the vendor opens Active Orders and accepts/declines (or equivalent).

When the app is **foreground** on Active Orders, **Socket.IO `new_order`** (and optional poll fallback) should start the same alarm path — do not depend on FCM alone.

---

## Why data-only FCM (Android rule)

| Server payload | Android behavior | Kitchen loop |
|----------------|------------------|--------------|
| `notification` + `data` | OS shows tray; Dart **background isolate does not run** | ❌ Silent until user opens app |
| **Data-only** + `android.priority: high` | `onBackgroundMessage` runs | ✅ App shows tray + loops sound |

The backend default for mobile POS is data-only. Legacy hybrid is only if ops sets `POS_FCM_NEW_ORDER_DATA_ONLY=0`.

**Do not** rely on the system tray from FCM for new orders. The POS owns the tray and sound on channel `gizra_vendor_orders_v2`.

---

## Dependencies

```yaml
dependencies:
  firebase_core: ^3.8.0
  firebase_messaging: ^15.1.0
  flutter_local_notifications: ^18.0.0
  just_audio: ^0.9.40          # or audioplayers — pick one loop implementation
  socket_io_client: ^3.0.0
```

Add `android/app/src/main/res/raw/notification.mp3` (same asset name the app loops in foreground).

---

## Backend registration (required)

Run on **every** login and on **every** FCM token refresh.

1. `GET /api/vendor/whoami` (mobile) → read `data.fcm_topics` (usually one string).
2. `PUT /api/vendor/fcm-token` with:

```json
{
  "fcm_token": "<FirebaseMessaging.instance.getToken()>",
  "platform": "mobile"
}
```

This updates `vendors.firebase_token`. Web panel uses `platform: "web"` → `fcm_token_web` (different FCM shape; not covered here).

3. Subscribe the device to the topic from step 1, e.g. `restaurant_panel_{restaurantId}_message`:

```dart
await FirebaseMessaging.instance.subscribeToTopic(fcmTopics.first);
```

4. Respect vendor preference: if `is_notification_on` is false, the server skips FCM; the app should still allow socket/poll for in-session alerts per product rules.

**Debug:** `POST /api/vendor/notifications/test-push` — confirms Firebase accepted the message (not the same as hearing sound on device).

---

## Incoming-order signal sources

| Source | When | Payload |
|--------|------|---------|
| **FCM** `data` | Background / killed / another screen | See [FLUTTER_POS_FCM.md](./FLUTTER_POS_FCM.md) |
| **Socket** `new_order` | Foreground, connected | `order_id`, `restaurant_id`, `order_amount`, `order_type`, `payment_method`, optional `scheduled`, `schedule_at`, `reminder`, **`event_id`** |
| **Poll** `GET /api/vendor/orders/recent?after_id=` | Fallback ~10s while logged in | Same orders as REST; use for missed socket/FCM |

Route **all three** into one function, e.g. `onIncomingVendorOrder(IncomingOrderEvent e)`.

---

## Dedup with `event_id`

FCM may deliver **twice** (topic + device token). Socket adds a third copy. Use the same key everywhere:

```text
pos:{restaurant_id}:{variant}:{order_id}
```

| `variant` | When |
|-----------|------|
| `new_order` | Immediate order |
| `scheduled_order` | First scheduled alert |
| `scheduled_reminder` | ~45 min before `schedule_at` |

Keep an in-memory LRU or short TTL set (and persist last N ids if you want protection across process restarts). If `event_id` was already handled, skip sound + notification but still refresh list if needed.

Socket payloads may omit `type`; treat socket `new_order` as `type: new_order` when merging with FCM.

---

## FCM `data` handling

All values are **strings**. Minimum for alarm + UI:

| Key | Action |
|-----|--------|
| `type` | `new_order` or `scheduled_order` — ignore unknown types |
| `order_id` | Required |
| `restaurant_id` | Must match logged-in restaurant; ignore otherwise |
| `event_id` | Dedup |
| `title`, `body` (and/or `description`) | Tray text; prefer `body` then `description` |
| `order_type` | Optional badge / routing |

Ignore hybrid-only system notifications if an old server build still sends `notification` + `data` (tray from Android without background handler).

---

## Architecture (recommended)

```text
main.dart
  └─ @pragma('vm:entry-point') firebaseBackgroundHandler
       └─ IncomingOrderAlarmService.handleBackgroundData(Map data)

app bootstrap
  └─ FirebaseMessaging.onBackgroundMessage(firebaseBackgroundHandler)
  └─ FirebaseMessaging.onMessage → handleForegroundData (if not on Active Orders UI)
  └─ Socket on('new_order') → onIncomingVendorOrder
  └─ Poll timer → onIncomingVendorOrder

IncomingOrderAlarmService (singleton)
  ├─ shouldHandle(restaurantId, event_id)
  ├─ showAndroidNotification(title, body, orderId)  // channel gizra_vendor_orders_v2
  ├─ startLoopingAlarm()
  └─ stopLoopingAlarm()  // accept, decline, logout, user dismiss policy
```

Use one audio player instance for loop; guard with `isPlaying` to avoid double-start from FCM + socket.

---

## Android: notification channel

Create once at startup (API 26+). **Id must be** `gizra_vendor_orders_v2` (v2 if you migrated off legacy `stackfood`).

```dart
const AndroidNotificationChannel vendorOrdersChannel = AndroidNotificationChannel(
  'gizra_vendor_orders_v2',
  'New orders',
  description: 'Kitchen alerts for incoming marketplace orders',
  importance: Importance.max,
  playSound: true,
  sound: RawResourceAndroidNotificationSound('notification'),
  enableVibration: true,
);
```

Register with `flutter_local_notifications` and use the same channel id when showing the data-message notification from background/foreground handlers.

**Permissions (Android 13+):** request `POST_NOTIFICATIONS` so the app-posted tray is visible.

---

## Background handler (mandatory)

Must be a **top-level** or **static** function, annotated for tree shaking:

```dart
@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  await Firebase.initializeApp();
  final data = message.data;
  if (!_isVendorNewOrderData(data)) return;
  await IncomingOrderAlarmService.instance.handleDataMessage(data);
}
```

In `main()`:

```dart
WidgetsFlutterBinding.ensureInitialized();
await Firebase.initializeApp();
FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);
```

`handleDataMessage` should:

1. Parse `type`, `order_id`, `restaurant_id`, `event_id`, title/body.
2. Dedup on `event_id`.
3. Show local notification (channel above).
4. Start looping `notification.mp3` (background isolate: use a plugin that supports background audio, or `flutter_local_notifications` sound on the notification plus a short repeat strategy your product accepts).

If full loop in the background isolate is unreliable on some OEMs, prioritize **high-importance notification sound** plus **wake-up** when the user opens the app from the tray; the production POS should still target continuous loop while process is alive.

---

## Foreground

| App state | Behavior |
|-----------|----------|
| Active Orders visible | Socket `new_order` → loop + refresh list; FCM data can be deduped against socket |
| Other vendor screen | FCM `onMessage` → same alarm service |
| Socket connected | Do not wait for FCM |

Connect socket after `POST /api/vendor/login` per [FLUTTER_SOCKETS.md](./FLUTTER_SOCKETS.md).

---

## Stop the alarm

Stop looping when any of:

- Vendor **accepts** or **declines** the order (`PUT /api/vendor/orders/:id/status` or your accept endpoint).
- User opens Active Orders and the order is **acted on** (product choice).
- Optional: single “Silence” action on the ongoing notification (do not drop the order from queue).

Cancel the matching notification id (e.g. hash of `order_id`) when stopping.

---

## iOS (if you ship POS on iOS)

Server sends APNS background push (`content-available: 1`, high priority) with `sound: notification.mp3` in payload for data-only path. You still need:

- Background modes / push capability
- Local notification + in-app loop when woken
- Same `event_id` dedup and `PUT /vendor/fcm-token` with `platform: mobile`

Android is the critical path for kitchen hardware tablets.

---

## Accept / decline and REST

Alarm is only the alert layer. Always load detail with:

`GET /api/vendor/orders/:id`

List refresh:

`GET /api/vendor/orders` (active tab) and counts as needed.

Status changes go through vendor REST only (not socket emit).

---

## Testing checklist

1. Login on POS APK; confirm `PUT /vendor/fcm-token` and topic subscription succeed.
2. **Force-stop** the app (Settings → Apps → Gizra Restaurant → Force stop).
3. Place a consumer marketplace order.
4. **Before opening POS:** device should play looping alarm and show a notification on channel `gizra_vendor_orders_v2`.
5. Open app → order appears on Active Orders; loop continues until accept/decline.
6. Repeat with app in **background** (recent apps, not force-stop).
7. Repeat with app **foreground** on Active Orders — socket should ring immediately (FCM optional).
8. Place two orders quickly — dedup should not suppress the second `event_id`.
9. Call `POST /api/vendor/notifications/test-push` — should behave like step 4–5 for test payload.

**Failure modes**

| Symptom | Likely cause |
|---------|----------------|
| Tray says “New order” from **Android system**, no loop until open | Server still sending FCM `notification` block or old backend build |
| No tray, no sound, killed app | Missing `onBackgroundMessage`, wrong channel, or notification permission off |
| Sound only when app open | Data-only OK but background handler not registered or dedup bug |
| Double sound | FCM topic + device both fired — fix `event_id` dedup |

---

## Checklist for Flutter PR

- [ ] Top-level `FirebaseMessaging.onBackgroundMessage` registered before `runApp`
- [ ] `PUT /vendor/fcm-token` on login + token refresh (`platform: mobile`)
- [ ] Topic `restaurant_panel_{id}_message` subscribed
- [ ] Channel `gizra_vendor_orders_v2` + `res/raw/notification.mp3`
- [ ] Single `IncomingOrderAlarmService` used from FCM + socket + poll
- [ ] `event_id` dedup across FCM and socket
- [ ] Stop loop on accept/decline
- [ ] Poll fallback while logged in ([FLUTTER_SOCKETS.md](./FLUTTER_SOCKETS.md) §6.2)

---

## Related server behavior

- Mobile token: **data-only** FCM, `android.priority` high, `ttl` 0, `data.type` = `new_order` | `scheduled_order`.
- Web `fcm_token_web`: unchanged notification + data (browser panel).
- Vendor `is_notification_on === false` → server skips FCM; socket may still fire if connected.

After backend deploy with default data-only POS FCM, no POS UI redesign is required — only correct handlers and channel/sound as above.