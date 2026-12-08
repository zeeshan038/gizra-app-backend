# Flutter — App rating, internal feedback & store review prompts

**Audience:** Customer (Gizra) app developers  
**OpenAPI:** `gizra_customer.openapi.json` → tag **Consumer App Feedback**  
**Swagger UI:** `{BASE}/swagger/customer`  
**Base URL (dev):** `https://backend-dev.gizra.app/api`  
**Base URL (prod):** `https://backend.gizra.app/api`

---

## 1. Read this first — two separate systems

| System | Purpose | API base |
|--------|---------|----------|
| **App feedback (this doc)** | Internal 1–5 star rating + optional comment; optional **native** App Store / Play in-app review prompt | `/consumer/app-feedback` |
| **Order / food / driver reviews** | Rate meals and delivery after an order | `/consumer/reviews` (tag **Consumer Reviews** in OpenAPI) |

Do **not** mix them:

- Submitting **app feedback** does **not** affect food or driver reviews.
- **Native store review eligibility** is **not** based on the internal star rating — only on **completed order count** and **cooldown** (see §4).

---

## 2. Product rules

| Rule | Detail |
|------|--------|
| **Registered customers only** | Guest JWT cannot submit feedback or use store-review endpoints (`401`). |
| **One internal feedback row per user** | Repeated `POST /app-feedback` **updates** the same record (safe to retry). Identical body → `msg: "Feedback already recorded"`. |
| **Low ratings (≤ 3)** | Stored as `status: "pending"` for super-admin follow-up (no extra Flutter action). |
| **High ratings (4–5)** | Stored as `status: "resolved"` automatically. |
| **Store prompt** | Call eligibility **before** showing `InAppReview`; call **prompted** after you trigger the native prompt. |
| **Min orders for store prompt** | Customer must have **`order_count` ≥ 3** on the server (incremented when orders are **delivered**). |
| **Cooldown** | **90 days** since last recorded prompt (server-side). |
| **Prompt dedup** | If `POST .../prompted` is called twice within **~60 seconds** for the same platform, the server updates one row (`deduplicated: true`) — still safe to call after every `requestReview()` attempt. |

**Recommended packages**

- `in_app_review` — `InAppReview.instance.isAvailable()` / `requestReview()`
- `package_info_plus` — `version` for `app_version` field

---

## 3. Suggested UX flow

### A. Internal app feedback (your UI)

Use after a positive moment (e.g. order delivered, profile “Rate the app”), **not** on every launch.

```
┌─────────────────────────────────────┐
│  How do you like Gizra?             │
│  ★ ★ ★ ★ ☆                          │
│  [ optional comment ]               │
│  [ Submit ]                         │
└─────────────────────────────────────┘
```

1. Collect 1–5 stars + optional comment (max 1000 chars).  
2. `POST /consumer/app-feedback` with `platform` (`android` \| `ios`) and `app_version`.  
3. Show success from `msg` (`Feedback submitted` \| `Feedback updated` \| `Feedback already recorded`).  
4. **Optional:** If rating is **4–5**, you *may* continue to flow B (store prompt) — **not required** and **not blocked** by low internal ratings for flow B.

### B. Native App Store / Play review (system UI)

1. User is **logged in** (non-guest).  
2. `GET /consumer/app-feedback/eligibility`  
3. If `data.eligible == true` and `InAppReview.instance.isAvailable()` → `requestReview()`.  
4. **Always** after attempting the native prompt:  
   `POST /consumer/app-feedback/prompted` with `{ "platform": "android" | "ios" }`.  
5. If not eligible, **do not** spam the store URL unless product asks; optional fallback: open `store_url_android` / `store_url_ios` from eligibility response (from business settings).

**Do not** call `requestReview()` on every app open. Prefer: post-delivery, after 3+ lifetime orders, and only when eligibility returns `eligible: true`.

---

## 4. API reference

All paths are under **`/api`**. Send customer JWT:

```http
Authorization: Bearer <customer JWT>
```

### 4.1 Submit or update internal feedback

| | |
|--|--|
| **Method** | `POST` |
| **Path** | `/consumer/app-feedback` |

**Body**

```json
{
  "rating": 4,
  "comment": "Great app!",
  "platform": "android",
  "app_version": "2.4.1"
}
```

| Field | Required | Notes |
|-------|----------|--------|
| `rating` | Yes | Integer 1–5 |
| `platform` | Yes | `android` or `ios` |
| `comment` | No | Max 1000 characters |
| `app_version` | No | Max 32 characters |

**Success `200`**

```json
{
  "status": true,
  "msg": "Feedback submitted",
  "data": {
    "id": 1,
    "user_id": 42,
    "rating": 4,
    "comment": "Great app!",
    "platform": "android",
    "app_version": "2.4.1",
    "status": "resolved",
    "resolved_at": null,
    "resolved_by": null,
    "created_at": "2026-12-08T10:00:00.000Z",
    "updated_at": "2026-12-08T10:00:00.000Z"
  }
}
```

| HTTP | When |
|------|------|
| `401` | No token, invalid token, or **guest** session |
| `422` | Validation (rating out of range, bad platform, etc.) |

---

### 4.2 Check native store review eligibility

| | |
|--|--|
| **Method** | `GET` |
| **Path** | `/consumer/app-feedback/eligibility` |

**Legacy alias (same handler):** `GET /consumer/app-review/eligibility`

**Success `200`**

```json
{
  "status": true,
  "msg": "Success",
  "data": {
    "eligible": false,
    "reason": "Need at least 3 completed orders",
    "last_prompted_at": null,
    "store_url_android": "https://play.google.com/store/apps/details?id=...",
    "store_url_ios": "https://apps.apple.com/app/..."
  }
}
```

| `reason` (examples) | Meaning |
|---------------------|--------|
| `eligible` | May show native in-app review (subject to OS quota) |
| `Need at least 3 completed orders` | `order_count` &lt; 3 |
| `Cooldown: 90 days between prompts` | Prompt recorded within last 90 days |

Internal app star ratings **do not** appear in this response and **do not** change eligibility.

---

### 4.3 Record native prompt shown

| | |
|--|--|
| **Method** | `POST` |
| **Path** | `/consumer/app-feedback/prompted` |

**Legacy alias (same handler):** `POST /consumer/app-review/prompted`

**Body**

```json
{
  "platform": "ios"
}
```

**Success `200`**

```json
{
  "status": true,
  "msg": "Prompt recorded",
  "data": {
    "id": 7,
    "deduplicated": false
  }
}
```

Call this **after** `InAppReview.requestReview()` (even if the OS does not show UI — the attempt still counts for cooldown).  
If `deduplicated: true`, the server coalesced a duplicate call within ~60s; cooldown is still anchored to the updated timestamp.

---

## 5. Dart / integration sketch

```dart
import 'dart:io' show Platform;
import 'package:in_app_review/in_app_review.dart';
import 'package:package_info_plus/package_info_plus.dart';

String get _platform => Platform.isIOS ? 'ios' : 'android';

Future<void> submitInternalAppFeedback({
  required int rating,
  String? comment,
  required Future<Map<String, dynamic>> Function(String method, String path, {Map<String, dynamic>? body}) api,
}) async {
  final info = await PackageInfo.fromPlatform();
  await api('POST', '/consumer/app-feedback', body: {
    'rating': rating,
    'comment': comment,
    'platform': _platform,
    'app_version': info.version,
  });
}

Future<void> maybeRequestStoreReview({
  required Future<Map<String, dynamic>> Function(String method, String path, {Map<String, dynamic>? body}) api,
}) async {
  final res = await api('GET', '/consumer/app-feedback/eligibility');
  final data = res['data'] as Map<String, dynamic>?;
  if (data?['eligible'] != true) return;

  final inAppReview = InAppReview.instance;
  if (await inAppReview.isAvailable()) {
    await inAppReview.requestReview();
  }
  await api('POST', '/consumer/app-feedback/prompted', body: {'platform': _platform});
}
```

Use your existing HTTP client and auth interceptor. Regenerate models from **`gizra_customer.openapi.json`** if you use OpenAPI codegen.

---

## 6. Order reviews (food & driver) — pointer only

Not part of app-feedback, but often shown on the same “after delivery” screen:

| Action | Endpoint |
|--------|----------|
| Pending items to rate | `GET /consumer/reviews?order_id=` (JWT) |
| Submit food review | `POST /consumer/reviews` body with `food_id`, `order_id`, `rating`, … |
| Submit driver review | `POST /consumer/reviews` body with `delivery_man_id`, `order_id`, `rating`, … |
| Public food review list | `GET /consumer/reviews?food_id=` (no auth) |

See OpenAPI tag **Consumer Reviews** in `gizra_customer.openapi.json`.

---

## 7. Errors & edge cases

| Scenario | Flutter behavior |
|----------|------------------|
| Guest user | Hide app feedback and store prompt flows; show login CTA if needed |
| `401` on eligibility | Refresh token or send user to login |
| `422` on submit | Show first validation message from `msg` |
| Network failure on `prompted` | Queue/retry in background if you already called `requestReview()` — cooldown should still be recorded when possible |
| User denies / OS hides review UI | Still call `prompted` once per attempt (product decision) |
| Identical feedback resubmit | `200` + `"Feedback already recorded"` — treat as success |

---

## 8. Backend / deploy checklist (for mobile QA)

- [ ] Migrations applied: `app_feedback`, `app_review_prompts` tables exist on target API host  
- [ ] Pull latest **`gizra_customer.openapi.json`** and regenerate Dart client if applicable  
- [ ] Test with **registered** user (`order_count` 0, 2, 3+) for eligibility messages  
- [ ] Verify **guest** cannot POST app-feedback (`401`)  
- [ ] Confirm **food/driver** reviews still work via `/consumer/reviews`  

---

## 9. Flutter implementation checklist

- [ ] Internal rating UI (1–5) + optional comment  
- [ ] `POST /consumer/app-feedback` with `platform` + `app_version`  
- [ ] Handle `msg` for submit / update / unchanged  
- [ ] After suitable trigger, `GET .../eligibility` before native review  
- [ ] `in_app_review` only when `eligible == true`  
- [ ] `POST .../prompted` after each `requestReview()` attempt  
- [ ] No store prompt for guests  
- [ ] Do not tie store eligibility to internal star rating in client logic  
- [ ] Keep **order** food/driver reviews on `/consumer/reviews` (separate screens/APIs)  
- [ ] Optional: Hebrew / RTL layout for feedback sheets (`Directionality` / `locale`)  

---

## 10. Changelog

| Date | Note |
|------|------|
| 2026-12-08 | App feedback + store prompt APIs; legacy `/consumer/app-review/*` aliases documented |