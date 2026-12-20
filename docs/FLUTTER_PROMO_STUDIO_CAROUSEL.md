# Flutter Customer — Promo Studio sponsored carousel

**Audience:** Customer (consumer) Flutter app  
**Backend:** `gizra-backend`  
**Scope:** New endpoints only — legacy `GET /consumer/banners`, `GET /consumer/advertisements`, checkout, GPS, payments, and settlement are unchanged.

---

## Feature flag

When business setting `promo_studio_enabled` is off, carousel returns `data.banners: []` with `enabled: false`.

---

## Endpoints

| Method | Path | Auth |
|--------|------|------|
| GET | `/api/consumer/promo-studio/carousel` | Public — **`zone_id` required** (same as home/discover) |
| POST | `/api/consumer/promo-studio/carousel/analytics` | Guest: `is_guest: true` + `guest_id`, or Bearer customer/guest JWT |

### Zone and location (do not override user-selected zone)

- Pass **`zone_id`** from the customer’s chosen address/zone (query `?zone_id=2` or header/body patterns used elsewhere).
- Optional **`latitude` / `longitude`** (headers or query) — when present, only restaurants **able to deliver** to that pin are included (same delivery quote rules as checkout).
- When coordinates are omitted, eligibility is **zone + open + delivery-enabled** only.

---

## GET carousel — response

```json
{
  "status": true,
  "msg": "Sponsored carousel",
  "data": {
    "enabled": true,
    "max_rotation_banners": 3,
    "carousel_session_id": "uuid",
    "carousel_session_token": "base64url.payload.hmac",
    "banners": [
      {
        "campaign_id": "42",
        "restaurant_id": "7",
        "restaurant_name": "Pita Bar",
        "banner_url": "https://cdn.example/promo-studio/.../banner.png",
        "headline": "שווארמה חמה",
        "sponsored_label": "ממומן",
        "expires_at": "2026-12-27T12:00:00.000Z",
        "is_pinned": true
      }
    ]
  }
}
```

### Selection rules (server)

1. Active, admin-approved, unexpired campaigns with a banner image — **not** soft-deleted (`deleted_at` set) and not ended early (status `expired` / past `expires_at`). No client-side filter needed; server drops these on the next carousel fetch.
2. Restaurant: `status`, `active`, `delivery`, in customer **zone** (primary or `restaurant_zone`).
3. **Open now** (`can_order`) — respects weekly hours and **temporary pause** (`paused_until`).
4. Optional pin-aware **Fisher–Yates shuffle** on each home refresh; **admin-pinned** eligible banner first.
5. Cap at **`max_rotation_banners`** (`promo_studio_max_active_banners` setting).

**Impressions are not incremented on this GET.**

---

## Restaurant navigation

On tap, open the existing restaurant detail flow using `restaurant_id` (same as discover cards). No new deep-link schema.

---

## Analytics — POST body

```json
{
  "event_type": "impression",
  "campaign_id": 42,
  "carousel_session_token": "<from GET carousel>",
  "client_event_id": "550e8400-e29b-41d4-a716-446655440000",
  "client_session": "flutter-session-abc",
  "visible": true,
  "zone_id": 2,
  "is_guest": true,
  "guest_id": 991122
}
```

| Field | Notes |
|-------|--------|
| `event_type` | `impression` \| `click` |
| `visible` | **Required `true` for impressions** — report only when the banner is actually on screen (e.g. `VisibilityDetector` / viewport threshold). |
| `carousel_session_token` | Must match the latest carousel fetch for that zone; binds events to campaigns shown in that response. |
| `client_event_id` | Stable UUID per visibility cycle / tap — duplicates are ignored. |
| `client_session` | Optional app session id for debugging. |

### Click example

```json
{
  "event_type": "click",
  "campaign_id": 42,
  "carousel_session_token": "...",
  "client_event_id": "tap-42-1734700000",
  "zone_id": 2,
  "is_guest": true,
  "guest_id": 991122
}
```

### Response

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

Ignored events return `recorded: false` with `reason` such as `duplicate_event`, `invalid_carousel_session`, `campaign_not_in_session`, `rate_limited`.

---

## Flutter integration checklist

1. On home open / pull-to-refresh: `GET /consumer/promo-studio/carousel` with current `zone_id` (+ lat/lng if known).
2. Render `banners` in a carousel; show `sponsored_label` and `headline` per design.
3. When a slide becomes visible: POST impression with `visible: true` and a **new** `client_event_id` per visibility session.
4. On tap: POST `click`, then navigate to restaurant `restaurant_id`.
5. After refresh, replace `carousel_session_token` and discard analytics for the old token.
6. If `banners` is empty, hide the widget — no fallback to legacy ads on this endpoint.

---

## Tests (dev DB)

```bash
cd gizra-backend
npm run test:promo-studio-carousel:integration
```

Requires Phase 6 migration `20261220230000_promo_studio_carousel_analytics_phase6` on your `DATABASE_URL` (do not run against production).