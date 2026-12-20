# Flutter Customer — Deals & Promos carousel (Promo Studio)

**Audience:** Gizra consumer (customer) Flutter app  
**Backend:** `gizra-backend`  
**OpenAPI (codegen):** `gizra-backend/gizra_customer.openapi.json` (regenerate via `npm run swagger:gen` in backend repo)  
**Swagger UI:** `{BASE_URL}/swagger/customer` → tag **Consumer Promo Studio**  
**Reference widgets (copy into app repo):** `docs/flutter_reference/promo_studio_carousel/lib/`

**Scope:** `GET` / `POST` under `/consumer/promo-studio/carousel*` only. Legacy `GET /consumer/banners`, `GET /consumer/advertisements`, checkout, GPS, zone resolution, payments, and settlement are **unchanged**.

---

## Summary

Home shows a **Deals & Promos** sponsored carousel when the API returns banners. Banners come from Promo Studio campaigns (separate from legacy home slider ads). Server applies zone, open-hours, delivery, pin order, and shuffle; Flutter **must not** reorder slides. Tap opens the existing restaurant detail flow; impressions and clicks are posted asynchronously and must never block navigation.

---

## Cursor / AI instructions (paste into Flutter repo)

```
Implement Deals & Promos on the Gizra customer home screen per
gizra-backend/docs/FLUTTER_PROMO_STUDIO_CAROUSEL.md.

UI:
- Remove the large orange Find Nearby card.
- Compact top header: selected address + orange location pin + dropdown chevron (same address picker / GPS / zone flow as today).
- Carousel between "What's on your mind" and "Popular Restaurants".
- 2:1 rounded cards, peek next slide, dots + swipe, auto-scroll 4–5s (single banner: no dots, no auto-scroll).
- Do NOT overlay headline or Sponsored text on the image (already baked into banner_url).
- EN + HE RTL.

Lifecycle:
- Fetch on app open (home), pull-to-refresh, and delivery-address change (zone_id + lat/lng).
- Pause auto-scroll and impression tracking when app backgrounded or home not visible.
- Preserve API banner order; never client-shuffle.
- Analytics failures: fire-and-forget; navigate on tap regardless. Retry failed analytics with the SAME client_event_id.

Errors:
- Carousel API failure or empty banners → hide section only; rest of home unchanged.
- Per-banner image error → placeholder for that card only.

Verify paths and types in this doc against backend before coding.
```

---

## Base URL & paths (verified)

| Item | Value |
|------|--------|
| API prefix | `{BASE_URL}/api` (e.g. `https://dev-backend.gizra.app/api`) |
| Carousel fetch | `GET /api/consumer/promo-studio/carousel` |
| Analytics | `POST /api/consumer/promo-studio/carousel/analytics` |
| Route mount | `src/routes/consumer/promo-studio.ts` → `src/routes/index.ts` `/consumer/promo-studio` |

---

## GET `/api/consumer/promo-studio/carousel`

**Auth:** None (public). **Required:** `zone_id` (same as home / discover).

### Query parameters (verified: `parseZoneIdsFromRequest`, `parseCoordinatesFromRequest`)

| Parameter | Type | Required | Notes |
|-----------|------|----------|--------|
| `zone_id` | integer (or array JSON string — app should send single id) | **Yes** | Missing → **403** `"Zone id is required! …"` |
| `latitude` | number | No | Query **or** header `latitude` |
| `longitude` | number | No | Query **or** header `longitude` |

Use the **same** `zone_id` and delivery pin coordinates you already pass to `GET /consumer/restaurants/popular` (and batch delivery-fee). Do not override the user-selected zone.

When lat/lng are present, only restaurants **deliverable** to that pin are included (same rules as checkout quotes). When omitted, eligibility is zone + open + delivery-enabled only.

### Response `200`

```json
{
  "status": true,
  "msg": "Sponsored carousel",
  "data": {
    "enabled": true,
    "max_rotation_banners": 3,
    "carousel_session_id": "550e8400-e29b-41d4-a716-446655440000",
    "carousel_session_token": "eyJ…signature",
    "banners": [
      {
        "campaign_id": 42,
        "restaurant_id": 7,
        "restaurant_name": "Pita Bar",
        "banner_url": "https://cdn…/banner.png",
        "headline": "שווארמה חמה",
        "sponsored_label": "ממומן",
        "expires_at": "2026-12-27T12:00:00.000Z",
        "is_pinned": true
      }
    ]
  }
}
```

### Field types (`buildConsumerPromoStudioCarousel`)

| Field | JSON type | Flutter notes |
|-------|-----------|----------------|
| `data.enabled` | boolean | `false` when Promo Studio disabled — still may return empty `banners` |
| `data.max_rotation_banners` | number | Server cap; length of `banners` ≤ this |
| `data.carousel_session_id` | string | UUID string |
| `data.carousel_session_token` | string | Pass to analytics POST; rotate on every new GET |
| `banners[].campaign_id` | **integer** | Same type as analytics `campaign_id` |
| `banners[].restaurant_id` | **integer** | Restaurant detail navigation |
| `banners[].restaurant_name` | string | Optional UI (not required on banner image) |
| `banners[].banner_url` | string | Full URL — **only** visual asset on card |
| `banners[].headline` | string | Metadata / a11y — **do not draw on image** |
| `banners[].sponsored_label` | string | Metadata / a11y — **do not draw on image** |
| `banners[].expires_at` | string (ISO 8601) | |
| `banners[].is_pinned` | boolean | Informational; order already reflects pin-first |

### Server ordering (do not replicate on client)

1. Eligible active campaigns in zone (+ delivery pin when provided).  
2. **Pinned** eligible banner first, then Fisher–Yates shuffle of the rest (per fetch).  
3. Soft-deleted / ended campaigns excluded.  

**Flutter:** Render `banners` in **array order**. No client shuffle, sort, or pin reordering.

**Impressions are not incremented on this GET.**

### Feature flag

When `promo_studio_enabled` is off: typically `enabled: false`, `banners: []` — hide the whole Deals & Promos section.

---

## POST `/api/consumer/promo-studio/carousel/analytics`

**Middleware:** `verifyConsumer` (`src/middlewares/verifyConsumer.ts`) — see auth modes below.

### Request body (verified: `consumerPromoStudioCarouselAnalyticsSchema`)

| Field | Type | Required | Rules |
|-------|------|----------|--------|
| `event_type` | string | Yes | `"impression"` \| `"click"` |
| `campaign_id` | **integer** | Yes | Positive; use `int.parse(banners[i].campaign_id)` |
| `carousel_session_token` | string | Yes | Length 10–4000; from latest GET |
| `client_event_id` | string | Yes | Length **8–128**; stable across retries |
| `client_session` | string | No | Max 128; optional debug id |
| `visible` | boolean | Impression only | **Must be `true` for `event_type: impression`** or server ignores (`impressions_require_visible_true`) |
| `zone_id` | integer or integer[] | No* | *Required in practice — from query/body or request fails **403** if no zone on request |
| `is_guest` | boolean | Guest mode | `true` bypasses JWT when paired with `guest_id` |
| `guest_id` | integer | Guest mode | Positive; required when `is_guest: true` (body) |

**Clicks:** omit `visible` or leave unset.

### Auth modes (verified: controller + `resolveCartSessionFromRequest`)

**A) Logged-in customer**

- Header: `Authorization: Bearer <customer_jwt>`
- Body: **do not** set `is_guest: true`
- Identity: `user_id` from JWT

```json
{
  "event_type": "click",
  "campaign_id": 42,
  "carousel_session_token": "<from GET>",
  "client_event_id": "550e8400-e29b-41d4-a716-446655440000",
  "zone_id": 2,
  "client_session": "flutter-home-abc"
}
```

**B) Guest — no JWT (body flag)**

- `verifyConsumer` allows request when `body.is_guest === true`
- **Must** include `guest_id` (same id your app uses for guest cart)

```json
{
  "event_type": "impression",
  "campaign_id": 42,
  "carousel_session_token": "<from GET>",
  "client_event_id": "8f3c2a1b-9e4d-4c5b-a1f2-3d4e5f6a7b8c",
  "visible": true,
  "zone_id": 2,
  "is_guest": true,
  "guest_id": 991122
}
```

**C) Guest — Bearer guest JWT**

- Header: `Authorization: Bearer <guest_jwt>` (`role: guest` in token)
- `guest_id` in body optional; server uses token guest id when `is_guest` session from JWT
- You may still send `is_guest: true` + `guest_id` for consistency with cart APIs

**Failure without auth:** If not guest mode and no valid Bearer → **401** `"Not authorized, no token"`.

### Response `200`

```json
{
  "status": true,
  "msg": "Event recorded",
  "data": {
    "recorded": true,
    "duplicate": false
  }
}
```

When ignored: `msg`: `"Event ignored"`, `data.recorded`: `false`, optional `data.reason`:

| `reason` | Meaning |
|----------|---------|
| `duplicate_event` | Same `client_event_id` already stored (`duplicate: true`) |
| `invalid_carousel_session` | Token invalid or zone mismatch |
| `campaign_not_in_session` | Campaign not in that fetch’s session |
| `rate_limited` | >120 events/min per session |
| `impressions_require_visible_true` | Impression without `visible: true` |
| `campaign_not_live` | Campaign no longer active |

**Flutter:** Treat non-`recorded` as success for UX; **retry** with the **same** `client_event_id` (server dedupes via unique `event_key`).

---

## Flutter UI & lifecycle requirements

### Home layout

| # | Requirement |
|---|-------------|
| 1 | **Remove** the large orange **Find Nearby** card from the home body. |
| 2 | **Compact top header:** show selected delivery **address** (truncate), **orange location pin**, **dropdown** icon; same tap target / flow as today’s address selector (preserve GPS, zone-id, checkout pin logic). |
| 3 | Section order: … → **What’s on your mind** (`GET /consumer/categories`) → **Deals & Promos** → **Popular Restaurants** (`GET /consumer/restaurants/popular`). |
| 4 | **2:1** aspect ratio, **rounded** cards (~16dp); **peek** next banner (`PageView` `viewportFraction` ~0.85–0.9). |
| 5 | **Pagination dots** + **manual swipe** when `banners.length > 1`. |
| 6 | **Auto-scroll** every **4–5 seconds** when multiple banners. |
| 7 | **Single banner:** no dots, no auto-scroll, no swipe loop required. |
| 8 | **Order:** strictly API `banners` array order — **never** reshuffle or re-pin on device. |
| 9 | **Refetch** carousel on: cold start / home shown, pull-to-refresh, **delivery address change** (`zone_id` / lat / lng). Replace `carousel_session_token`; drop pending analytics for old token. |
| 10 | **Pause** auto-scroll timer and **do not send impressions** when: app `AppLifecycleState.paused` / `detached`, or home route not visible (`RouteAware` / nested navigator). Resume when visible again (new visibility cycle → new impression `client_event_id`). |
| 11 | **i18n:** section title EN e.g. “Deals & Promos”, HE e.g. “מבצעים ופרסום”; respect `Directionality` for carousel axis. |
| 12 | **Banner artwork only:** display `banner_url` full-bleed; **do not** duplicate `headline` or `sponsored_label` on the image (already in generated asset). Use strings for semantics / screen readers if needed. |
| 13 | **Tap:** `POST` click **without awaiting** before navigation; failures must not block opening restaurant `restaurant_id`. |
| 14 | **Retries:** reuse the **same** `client_event_id` when retrying a failed impression or click. |
| 15 | **Resilience:** carousel GET failure → hide section, show nothing (optional dev log); **shimmer/skeleton** while loading; broken `banner_url` → neutral placeholder **for that slide**; other home sections load independently. |

### Restaurant navigation

On tap: existing restaurant detail / menu entry using `restaurant_id` (same as discover). No new deep link.

### Visibility / impressions

Fire impression only when the banner is **actually visible** (e.g. `VisibilityDetector` ≥ ~60% visible) and home is foreground. One impression per `(carousel_session_token, campaign_id)` visibility cycle unless you intentionally start a new cycle after leaving the screen.

### Hide section

If `banners.isEmpty` (or GET error after load): **zero height** — no fallback to legacy ads on this endpoint.

---

## Integration checklist

1. `GET …/carousel?zone_id={id}&latitude={lat}&longitude={lng}` on home open, refresh, address change.  
2. Insert carousel widget between categories and popular lists.  
3. Impressions: `visible: true`, unique `client_event_id` per visibility cycle; pause when backgrounded.  
4. Clicks: fire-and-forget POST, then navigate.  
5. Guest vs customer analytics per table above.  
6. Run backend integration test on dev DB before release:

```bash
cd gizra-backend
npm run test:promo-studio-carousel:integration
```

Requires migration `20261220230000_promo_studio_carousel_analytics_phase6` on `DATABASE_URL` (not production).

---

## Related docs

- Home delivery fee / address: `FLUTTER_HOME_DELIVERY_FEE.md`  
- Promo Studio campaign ops (web only): `PROMO_STUDIO_CAMPAIGN_MANAGEMENT.md`  
- Sample Dart: `docs/flutter_reference/promo_studio_carousel/README.md`