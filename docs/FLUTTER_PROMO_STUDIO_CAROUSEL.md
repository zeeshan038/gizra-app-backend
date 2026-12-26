# Promo Studio: Deals & Promos carousel (Flutter Customer App)

Everything the Customer App needs to show sponsored promotions on the home screen. No other document is required.

**Contents:** [1 Overview](#1-feature-overview) · [2 API](#2-api-contract) · [3 UI](#3-ui-requirements) · [4 Navigation](#4-product-navigation) · [5 Discounts](#5-product-discounts) · [6 Behaviour](#6-carousel-behaviour) · [7 Analytics](#7-analytics) · [8 Code](#8-flutter-implementation) · [9 Tests](#9-manual-test-cases) · [10 Checklist](#10-implementation-checklist)

### The five rules that matter most

1. Show banners in the order the server returns them. Never sort or shuffle.
2. Draw a discount badge only when `discount != null && discount_in_banner == false`.
3. Never use a banner's `discounted_price` as the cart price. Checkout applies the discount itself ([section 5](#5-product-discounts)).
4. Tapping opens `product_id`; if it is null or cannot be loaded, open `restaurant_id`.
5. Analytics must never delay or block navigation.


## 1. Feature overview

Restaurants pay to promote a product. After Gizra approves a campaign, its banner appears in the **Deals & Promos** carousel on the customer home screen.

- **Product promotions:** current campaigns promote one menu product, so a tap opens that product.
- **Restaurant promotions:** older campaigns may have no product, so a tap opens the restaurant.
- **AI-generated and uploaded banners:** both arrive as one finished image in the same fields. The app does not need to know which is which.
- **Text is already in the image:** the headline, supporting text, footer and Sponsored label are part of the artwork.

This carousel is separate from the older `GET /consumer/banners` and `GET /consumer/advertisements`. Leave those unchanged.

### Recent changes

| Added | What the app does |
|---|---|
| `product_id`, `product_name` | Open the product on tap |
| `discount`, `discount_in_banner` | Show a badge when allowed |
| `supporting_text`, `footer_text` | Use for accessibility only |
| `language`, including Urdu (`ur`) | Choose the badge side |
| Uploaded banners | Nothing extra |
| Banners hidden when the product or advertised discount is no longer valid | Accept that a banner can disappear after a refresh |

All changes are additions. No field was removed or renamed, and the analytics API is unchanged.

> **Check your environment first.** Call the carousel endpoint. If banners have no `product_id` key at all, that server does not have the latest backend yet. Your parser must handle both cases.


## 2. API contract

| Environment | Base URL |
|---|---|
| Development | `https://backend-dev.gizra.app/api` |
| Production | `https://backend-prod.gizra.app/api` |

| Purpose | Endpoint | Authentication |
|---|---|---|
| Load banners | `GET /consumer/promo-studio/carousel` | None |
| Record a view or tap | `POST /consumer/promo-studio/carousel/analytics` | Customer token or guest |
| Load the tapped product | `GET /consumer/foods/details/{product_id}` | None |

### 2.1 Load banners

`GET /consumer/promo-studio/carousel?zone_id=2&latitude=32.0853&longitude=34.7818`

| Parameter | Type | Required | Notes |
|---|---|---|---|
| `zone_id` | integer | Yes | The zone already used for the home screen |
| `latitude` | number | No | Selected delivery address |
| `longitude` | number | No | Send both coordinates or neither |

- **Send the coordinates whenever you have them.** The server then returns only restaurants that can deliver to that address. Without them it checks only the zone, opening status and whether the restaurant offers delivery.
- `latitude` and `longitude` are also accepted as headers, and **headers win over the query**. If your HTTP client adds them to every request, make sure they match the selected address.
- A `zoneId` header also works, but the query value wins.

**Response `200`** showing the three kinds of banner:

```json
{
  "status": true,
  "msg": "Sponsored carousel",
  "data": {
    "enabled": true,
    "max_rotation_banners": 3,
    "carousel_session_id": "550e8400-e29b-41d4-a716-446655440000",
    "carousel_session_token": "eyJzaWQiOiI1NTBlODQwMCJ9.c2lnbmF0dXJl",
    "banners": [
      {
        "campaign_id": 42,
        "restaurant_id": 7,
        "restaurant_name": "Pita Bar",
        "banner_url": "https://cdn.example/promo-studio/restaurants/7/campaigns/42/banners/a.jpg",
        "headline": "שווארמה חמה",
        "sponsored_label": "ממומן",
        "expires_at": "2026-12-30T12:00:00.000Z",
        "is_pinned": true,
        "product_id": 315,
        "product_name": "שווארמה",
        "supporting_text": "ישר מהגריל",
        "footer_text": null,
        "language": "he",
        "discount": { "type": "percent", "value": 20, "original_price": 50, "discounted_price": 40 },
        "discount_in_banner": false
      },
      {
        "campaign_id": 43,
        "restaurant_id": 9,
        "restaurant_name": "Burger Lab",
        "banner_url": "https://cdn.example/promo-studio/restaurants/9/campaigns/43/banners/b.jpg",
        "headline": "Save ₪10 today",
        "sponsored_label": "Sponsored",
        "expires_at": "2027-01-02T09:30:00.000Z",
        "is_pinned": false,
        "product_id": 402,
        "product_name": "Classic burger",
        "supporting_text": "Freshly grilled",
        "footer_text": "Limited time only",
        "language": "en",
        "discount": { "type": "amount", "value": 10, "original_price": 45, "discounted_price": 35 },
        "discount_in_banner": true
      },
      {
        "campaign_id": 18,
        "restaurant_id": 3,
        "restaurant_name": "Nickel Barn",
        "banner_url": "https://cdn.example/promo-studio/restaurants/3/campaigns/18/banners/c.jpg",
        "headline": "Fresh pizza",
        "sponsored_label": "Sponsored",
        "expires_at": "2026-12-31T08:00:00.000Z",
        "is_pinned": false,
        "product_id": null,
        "product_name": null,
        "supporting_text": null,
        "footer_text": null,
        "language": "en",
        "discount": null,
        "discount_in_banner": false
      }
    ]
  }
}
```

**Fields in `data`**

| Field | Type | Notes |
|---|---|---|
| `enabled` | boolean | `false` when the feature is switched off |
| `max_rotation_banners` | integer | Most banners the server will return |
| `carousel_session_id` | string (UUID) | For debugging |
| `carousel_session_token` | string | Needed for analytics. Valid for 2 hours. Changes on every load |
| `banners` | array | Can be empty |

**Fields in each banner**

| Field | Type | Can be null | Notes |
|---|---|---|---|
| `campaign_id` | integer | No | Send back in analytics |
| `restaurant_id` | integer | No | Fallback destination |
| `restaurant_name` | string | No | |
| `banner_url` | string | No | Full image URL. A changed banner gets a new URL, so caching is safe |
| `headline` | string | No | Accessibility only. For uploaded banners it may differ from the text in the image |
| `sponsored_label` | string | No | Accessibility only: already in the image |
| `expires_at` | string (ISO 8601, UTC) | No | |
| `is_pinned` | boolean | No | Information only: already placed first |
| `product_id` | integer | **Yes** | Product to open |
| `product_name` | string | **Yes** | |
| `supporting_text` | string | **Yes** | Accessibility only |
| `footer_text` | string | **Yes** | Accessibility only |
| `language` | `en`, `he` or `ur` | No | Language of the banner, not of the app |
| `discount` | object | **Yes** | See below |
| `discount_in_banner` | boolean | No | `true` when the image already shows the discount |

**Fields in `discount`**

| Field | Type | Notes |
|---|---|---|
| `type` | `percent` or `amount` | |
| `value` | number | `20` means 20% or ₪20. Can be a decimal |
| `original_price` | number | Base product price, before options and add-ons |
| `discounted_price` | number | Base price after the discount. Display only |

Parse prices and `value` as `num`, never `int`. From `product_id` down, the fields are missing on servers without the latest backend, so treat every one as optional.

**Nothing to show.** This is also a `200`. Hide the section. `enabled` is `false` when the feature is off, and `true` when it is on but no promotion is available.

```json
{
  "status": true,
  "msg": "Sponsored carousel",
  "data": {
    "enabled": false,
    "max_rotation_banners": 3,
    "carousel_session_id": "0b0f6f6e-3a51-4a55-9d0e-0a4c5f0f7a11",
    "carousel_session_token": "eyJzaWQiOiIwYjBmNmY2ZSJ9.c2lnbmF0dXJl",
    "banners": []
  }
}
```

**Errors:** `403` when `zone_id` is missing, `500` for a server problem. Hide the section in both cases.

```json
{
  "status": false,
  "msg": "Zone id is required! Pass query zone_id (e.g. ?zone_id=2) from GET /consumer/config/zone-id."
}
```

### 2.2 Load the tapped product

`GET /consumer/foods/details/315` is the existing product endpoint. Main fields:

```json
{
  "status": true,
  "data": {
    "id": "315",
    "name": "שווארמה",
    "restaurant_id": "7",
    "restaurant_name": "Pita Bar",
    "price": 50,
    "discount": 20,
    "discount_type": "percent",
    "status": true,
    "variations": [],
    "add_ons": [],
    "is_available_now": true,
    "is_in_stock": true
  }
}
```

Two differences from the carousel:

- `id` and `restaurant_id` are **strings** here and integers in the carousel.
- `discount` is a **number** here (`0` means none), with a separate `discount_type`.

An inactive or deleted product returns `404`:

```json
{ "status": false, "msg": "Food not found" }
```

The analytics endpoint is described in [section 7](#7-analytics).

---

## 3. UI requirements

**Position:** directly below **What's on your mind** and above **Popular Restaurants**.

| Item | Requirement |
|---|---|
| Title | EN "Deals & Promos", HE "מבצעים ופרסום" |
| Card | 2:1 ratio with rounded corners, about 16 px |
| Next banner | Slightly visible, `viewportFraction` about 0.88 |
| Swiping | Always available when there are 2 or more banners |
| Dots | One per banner, current one highlighted |
| Auto-scroll | Every 4–5 seconds. Pause while the user is dragging, the app is in the background or home is not visible |
| One banner | No dots and no auto-scroll |
| Loading | A 2:1 placeholder |
| Image fails | Neutral placeholder on that card only. It stays tappable |
| No banners or request failed | Hide the whole section, including its title and spacing |

The rest of the home screen must load normally whatever happens here.

**Do not draw** the headline, supporting text, footer or Sponsored label on the image.

**RTL**

- `PageView` follows the app's `Directionality`, so in Hebrew the swipe direction reverses automatically.
- The badge side follows the **banner's** `language`, not the app language, because the Sponsored label is inside the image:

| Banner language | Sponsored label in the image | Discount badge |
|---|---|---|
| `en` | Top left | Top **right** |
| `he`, `ur` | Top right | Top **left** |

Use physical `left` and `right` for the badge, not `start` and `end`. Force its text to LTR so `-20%` keeps the minus sign in front.

---

## 4. Product navigation

When a banner is tapped:

1. Send the click event without waiting for it.
2. If `product_id` is null, open the restaurant.
3. Otherwise load `GET /consumer/foods/details/{product_id}`.
4. On success, open the restaurant with the **existing** product screen or sheet on top, so Back returns to the restaurant.
5. On `404`, any other error or a timeout, open the restaurant only. Do not show an error page.

Reuse the existing product details and add-to-cart flow, including options, add-ons, stock and opening hours. The carousel does not check product stock or selling hours, so a promoted product can be out of stock. Use `is_in_stock` and `is_available_now` as the product screen does today.

---

## 5. Product discounts

`discount` is the product's current discount, read from the menu when the carousel loads. It is not an extra promotion.

### When to draw a badge

| `discount` | `discount_in_banner` | Badge |
|---|---|---|
| null | `false` | No |
| set | `false` | **Yes** |
| set | `true` | No, the image already shows it |

Text: `-20%` for `percent`, `-₪10` for `amount`. Draw nothing for an unknown `type`. If `original_price` is `0`, the price comes from product options: a badge is fine, but do not show prices.

### Do not apply the discount yourself

Checkout calculates the discount from the product. The banner adds nothing to it.

> **Risk of a double discount.** `POST /consumer/cart/add` takes a `price`, and checkout subtracts the product discount from it. For a ₪50 product with 20% off, send `50`. Sending `40` could charge the customer ₪32.

- Let the existing add-to-cart flow set `price`, using the price **before** discount, including selected options.
- Never pass `discounted_price` from the banner into the cart or checkout.
- Never read a discount from the headline or image.
- Do not save the banner discount. The product screen and checkout are always the reference.
- Coupons and restaurant-wide offers are not included in `discount`.

---

## 6. Carousel behaviour

**Order.** The server puts the pinned banner first and shuffles the rest on every load. Show the array exactly as received. A different order after a refresh is expected.

**When to reload**

- Home opens
- Pull to refresh
- The delivery address changes (zone or coordinates)
- The app returns to the foreground and the data is over 2 hours old, or a banner has expired

Use the new token after every load. If the address changes while a request is running, ignore the older response.

**What the server already removes**

| Situation | Result |
|---|---|
| Expired, ended or deleted campaign | Not returned |
| Restaurant closed, inactive or without delivery | Not returned |
| Restaurant cannot deliver to the coordinates sent | Not returned |
| Product unavailable or deleted | Not returned |
| Advertised discount no longer matches the product | Not returned until it matches again |

Older campaigns skip the last two checks: the banner still appears, with `product_id: null` if the product is unavailable.

A promotion can still end while it is on screen. Tapping it must work: open the product or restaurant as usual. The server ignores its analytics.

**Known limit:** older campaigns always return `discount_in_banner: false`, even if their image mentions a discount. If their product also has a discount, both can appear. The app cannot detect this, and it ends when those campaigns expire.

---

## 7. Analytics

`POST /consumer/promo-studio/carousel/analytics` records both impressions and clicks. Loading the carousel does not count as a view.

| Field | Type | Required | Notes |
|---|---|---|---|
| `event_type` | `impression` or `click` | Yes | |
| `campaign_id` | integer | Yes | From the banner |
| `carousel_session_token` | string | Yes | From the same load as the banner |
| `client_event_id` | string, 8–128 characters | Yes | Use a UUID |
| `zone_id` | integer | Yes | Must be the zone used to load the carousel |
| `visible` | boolean | For impressions | Must be `true` |
| `client_session` | string, up to 128 | No | For debugging |
| `is_guest` | boolean | Guests | See below |
| `guest_id` | integer | Guests | See below |

**Logged-in customer.** Send `Authorization: Bearer <customer token>`. Do not send `is_guest`.

```json
{
  "event_type": "impression",
  "campaign_id": 42,
  "carousel_session_token": "eyJzaWQiOiI1NTBlODQwMCJ9.c2lnbmF0dXJl",
  "client_event_id": "8f3c2a1b-9e4d-4c5b-a1f2-3d4e5f6a7b8c",
  "zone_id": 2,
  "visible": true
}
```

```json
{
  "event_type": "click",
  "campaign_id": 42,
  "carousel_session_token": "eyJzaWQiOiI1NTBlODQwMCJ9.c2lnbmF0dXJl",
  "client_event_id": "1d2c3b4a-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
  "zone_id": 2
}
```

**Guest.** Use the guest ID the app already has for the cart. No token is needed.

```json
{
  "event_type": "click",
  "campaign_id": 42,
  "carousel_session_token": "eyJzaWQiOiI1NTBlODQwMCJ9.c2lnbmF0dXJl",
  "client_event_id": "5b6c7d8e-1f2a-4b3c-9d4e-5f6a7b8c9d0e",
  "zone_id": 2,
  "is_guest": true,
  "guest_id": 991122
}
```

**Response `200`**

```json
{
  "status": true,
  "msg": "Event recorded",
  "data": { "recorded": true, "duplicate": false }
}
```

An ignored event is also a `200`:

```json
{
  "status": true,
  "msg": "Event ignored",
  "data": { "recorded": false, "duplicate": true, "reason": "duplicate_event" }
}
```

| `reason` | Meaning |
|---|---|
| `duplicate_event` | This event was already counted |
| `invalid_carousel_session` | Token is invalid, over 2 hours old, or for another zone |
| `campaign_not_in_session` | The banner did not come with this token |
| `campaign_not_live` | The campaign has ended |
| `rate_limited` | Over 120 events in a minute for this token |

### Rules

- **Impression:** send when at least 60% of the card is on screen, the image has not failed, home is visible and the app is in the foreground.
- **Count once:** send one impression per banner per carousel load. Auto-scroll returning to a banner is not a new view.
- **Click:** send one per tap, with a new ID.
- **Retry** only after a network error or a `5xx`, with the **same** `client_event_id` and token. That is how the server avoids counting twice.
- **Do not retry** a `200` with `recorded: false`, or a `400`, `401` or `403`. Those status codes mean the request is wrong, so log them in debug builds.
- Never show analytics errors to the user.

---

## 8. Flutter implementation

Working reference code. Adapt the HTTP client, state management and routes to the app.

```yaml
dependencies:
  http: ^1.2.0
  uuid: ^4.4.0
  visibility_detector: ^0.4.0+2
```

### 8.1 Models

```dart
// lib/promo/promo_models.dart
class PromoDiscount {
  const PromoDiscount({
    required this.type,
    required this.value,
    required this.originalPrice,
    required this.discountedPrice,
  });

  final String type;
  final num value;
  final num originalPrice;

  /// Display only. Never send this to the cart.
  final num discountedPrice;

  static PromoDiscount? tryParse(Object? raw) {
    if (raw is! Map) return null;
    final type = raw['type'];
    final value = raw['value'];
    if ((type != 'percent' && type != 'amount') || value is! num || value <= 0) {
      return null;
    }
    return PromoDiscount(
      type: type as String,
      value: value,
      originalPrice: raw['original_price'] as num? ?? 0,
      discountedPrice: raw['discounted_price'] as num? ?? 0,
    );
  }

  String get label {
    final n = value == value.roundToDouble() ? '${value.toInt()}' : '$value';
    return type == 'percent' ? '-$n%' : '-₪$n';
  }
}

class PromoBanner {
  const PromoBanner({
    required this.campaignId,
    required this.restaurantId,
    required this.restaurantName,
    required this.bannerUrl,
    required this.headline,
    required this.sponsoredLabel,
    required this.expiresAt,
    required this.isPinned,
    required this.productId,
    required this.productName,
    required this.supportingText,
    required this.footerText,
    required this.language,
    required this.discount,
    required this.discountInBanner,
  });

  factory PromoBanner.fromJson(Map<String, dynamic> j) => PromoBanner(
        campaignId: (j['campaign_id'] as num).toInt(),
        restaurantId: (j['restaurant_id'] as num).toInt(),
        restaurantName: j['restaurant_name'] as String? ?? '',
        bannerUrl: j['banner_url'] as String? ?? '',
        headline: j['headline'] as String? ?? '',
        sponsoredLabel: j['sponsored_label'] as String? ?? 'Sponsored',
        expiresAt: DateTime.tryParse(j['expires_at'] as String? ?? ''),
        isPinned: j['is_pinned'] as bool? ?? false,
        // Everything below is missing on servers without the latest backend.
        productId: (j['product_id'] as num?)?.toInt(),
        productName: j['product_name'] as String?,
        supportingText: j['supporting_text'] as String?,
        footerText: j['footer_text'] as String?,
        language: j['language'] as String? ?? 'en',
        discount: PromoDiscount.tryParse(j['discount']),
        discountInBanner: j['discount_in_banner'] as bool? ?? false,
      );

  final int campaignId;
  final int restaurantId;
  final String restaurantName;
  final String bannerUrl;
  final String headline;
  final String sponsoredLabel;
  final DateTime? expiresAt;
  final bool isPinned;
  final int? productId;
  final String? productName;
  final String? supportingText;
  final String? footerText;
  final String language;
  final PromoDiscount? discount;
  final bool discountInBanner;

  bool get isRtl => language == 'he' || language == 'ur';

  /// Null means: draw no badge.
  String? get badgeLabel => discountInBanner ? null : discount?.label;

  String get semanticsLabel => [
        sponsoredLabel,
        restaurantName,
        headline,
        supportingText,
        footerText,
        badgeLabel,
      ].whereType<String>().where((s) => s.isNotEmpty).join(', ');
}

class PromoCarousel {
  PromoCarousel({
    required this.zoneId,
    required this.sessionToken,
    required this.banners,
  }) : loadedAt = DateTime.now();

  factory PromoCarousel.fromJson(Map<String, dynamic> data, {required int zoneId}) {
    final banners = <PromoBanner>[];
    if (data['enabled'] == true) {
      for (final raw in data['banners'] as List? ?? const []) {
        try {
          banners.add(PromoBanner.fromJson(raw as Map<String, dynamic>));
        } catch (_) {
          // One bad banner must not hide the others.
        }
      }
    }
    return PromoCarousel(
      zoneId: zoneId,
      sessionToken: data['carousel_session_token'] as String? ?? '',
      banners: banners, // server order: do not sort or shuffle
    );
  }

  final int zoneId;
  final String sessionToken;
  final List<PromoBanner> banners;
  final DateTime loadedAt;

  bool get isStale {
    final now = DateTime.now();
    return now.difference(loadedAt) >= const Duration(hours: 2) ||
        banners.any((b) => b.expiresAt != null && b.expiresAt!.isBefore(now));
  }
}
```

### 8.2 API service

```dart
// lib/promo/promo_api.dart
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'promo_models.dart';

/// Thrown for failures worth retrying (HTTP 5xx).
class PromoServerException implements Exception {
  const PromoServerException(this.statusCode);
  final int statusCode;
}

class PromoApi {
  PromoApi({
    required this.baseUrl,
    required this.client,
    required this.customerToken,
    required this.guestId,
  });

  /// Includes `/api`, for example https://backend-dev.gizra.app/api
  final String baseUrl;
  final http.Client client;

  /// Current customer token, or null for a guest.
  final String? Function() customerToken;
  final int? Function() guestId;

  Future<PromoCarousel> fetchCarousel({
    required int zoneId,
    double? latitude,
    double? longitude,
  }) async {
    final hasPin = latitude != null && longitude != null;
    final uri = Uri.parse('$baseUrl/consumer/promo-studio/carousel').replace(
      queryParameters: {
        'zone_id': '$zoneId',
        if (hasPin) 'latitude': '$latitude',
        if (hasPin) 'longitude': '$longitude',
      },
    );
    final res = await client.get(uri).timeout(const Duration(seconds: 10));
    if (res.statusCode != 200) throw PromoServerException(res.statusCode);
    final body = jsonDecode(utf8.decode(res.bodyBytes)) as Map<String, dynamic>;
    return PromoCarousel.fromJson(
      body['data'] as Map<String, dynamic>,
      zoneId: zoneId,
    );
  }

  /// Returns null on any failure, so the caller can open the restaurant.
  Future<Map<String, dynamic>?> fetchProduct(int productId) async {
    try {
      final res = await client
          .get(Uri.parse('$baseUrl/consumer/foods/details/$productId'))
          .timeout(const Duration(seconds: 6));
      if (res.statusCode != 200) return null;
      final body = jsonDecode(utf8.decode(res.bodyBytes)) as Map<String, dynamic>;
      return body['data'] as Map<String, dynamic>?;
    } catch (_) {
      return null;
    }
  }

  /// Completes for any final answer. Throws only when a retry makes sense.
  Future<void> sendEvent(Map<String, dynamic> event) async {
    final token = customerToken();
    final guest = guestId();
    if (token == null && guest == null) return;
    final res = await client
        .post(
          Uri.parse('$baseUrl/consumer/promo-studio/carousel/analytics'),
          headers: {
            'Content-Type': 'application/json',
            if (token != null) 'Authorization': 'Bearer $token',
          },
          body: jsonEncode({
            ...event,
            if (token == null) 'is_guest': true,
            if (token == null) 'guest_id': guest,
          }),
        )
        .timeout(const Duration(seconds: 10));
    if (res.statusCode >= 500) throw PromoServerException(res.statusCode);
  }
}
```

### 8.3 Analytics

```dart
// lib/promo/promo_analytics.dart
import 'dart:async';

import 'package:uuid/uuid.dart';

import 'promo_api.dart';
import 'promo_models.dart';

class PromoAnalytics {
  PromoAnalytics(
    this._api, {
    this.retryDelays = const [Duration(seconds: 2), Duration(seconds: 6)],
  });

  final PromoApi _api;
  final List<Duration> retryDelays;
  final _uuid = const Uuid();
  final _seen = <int>{};
  String? _token;

  /// Call after every carousel load.
  void startSession(PromoCarousel carousel) {
    _token = carousel.sessionToken;
    _seen.clear();
  }

  /// Sends at most one impression per banner per carousel load.
  void impression(PromoCarousel carousel, PromoBanner banner) {
    if (carousel.sessionToken != _token || !_seen.add(banner.campaignId)) return;
    unawaited(_send('impression', carousel, banner));
  }

  /// Returns immediately, so it can never delay navigation.
  void click(PromoCarousel carousel, PromoBanner banner) {
    unawaited(_send('click', carousel, banner));
  }

  Future<void> _send(String type, PromoCarousel carousel, PromoBanner banner) async {
    // Built once: every retry reuses the same client_event_id and token.
    final event = <String, dynamic>{
      'event_type': type,
      'campaign_id': banner.campaignId,
      'carousel_session_token': carousel.sessionToken,
      'client_event_id': _uuid.v4(),
      'zone_id': carousel.zoneId,
      if (type == 'impression') 'visible': true,
    };
    for (var attempt = 0; ; attempt++) {
      try {
        await _api.sendEvent(event);
        return;
      } catch (_) {
        if (attempt >= retryDelays.length) return;
        await Future<void>.delayed(retryDelays[attempt]);
        // Drop waiting impressions once a newer carousel is loaded.
        if (type == 'impression' && carousel.sessionToken != _token) return;
      }
    }
  }
}
```

### 8.4 Product navigation

```dart
// lib/promo/promo_navigation.dart
import 'promo_api.dart';
import 'promo_models.dart';

/// Connect these two callbacks to the app's existing screens.
class PromoNavigator {
  const PromoNavigator({
    required this.api,
    required this.openRestaurant,
    required this.openProduct,
  });

  final PromoApi api;
  final void Function(int restaurantId) openRestaurant;

  /// Opens the existing product screen or sheet, above the restaurant.
  final void Function(int restaurantId, Map<String, dynamic> product) openProduct;

  Future<void> open(PromoBanner banner, {required bool Function() isActive}) async {
    final productId = banner.productId;
    final product = productId == null ? null : await api.fetchProduct(productId);
    if (!isActive()) return; // the user left home while the product was loading
    openRestaurant(banner.restaurantId);
    if (product != null) openProduct(banner.restaurantId, product);
  }
}
```

### 8.5 Carousel widget

```dart
// lib/promo/promo_carousel_section.dart
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:visibility_detector/visibility_detector.dart';

import 'promo_analytics.dart';
import 'promo_api.dart';
import 'promo_models.dart';
import 'promo_navigation.dart';

class PromoCarouselSection extends StatefulWidget {
  const PromoCarouselSection({
    super.key,
    required this.api,
    required this.analytics,
    required this.navigator,
    required this.title,
    required this.zoneId,
    this.latitude,
    this.longitude,
    this.isHomeVisible = true,
  });

  final PromoApi api;
  final PromoAnalytics analytics;
  final PromoNavigator navigator;
  final String title;
  final int zoneId;
  final double? latitude;
  final double? longitude;

  /// False when another tab or route covers home.
  final bool isHomeVisible;

  @override
  State<PromoCarouselSection> createState() => PromoCarouselSectionState();
}

class PromoCarouselSectionState extends State<PromoCarouselSection>
    with WidgetsBindingObserver {
  static const _fraction = 0.88;

  PageController _pages = PageController(viewportFraction: _fraction);
  final _onScreen = <int>{};
  final _brokenImages = <int>{};
  Timer? _timer;
  PromoCarousel? _carousel;
  bool _loading = true;
  bool _foreground = true;
  int _page = 0;
  int _request = 0;
  int? _openingId;

  List<PromoBanner> get _banners => _carousel?.banners ?? const [];
  bool get _active => mounted && _foreground && widget.isHomeVisible;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(reload());
  }

  @override
  void didUpdateWidget(PromoCarouselSection old) {
    super.didUpdateWidget(old);
    if (old.zoneId != widget.zoneId ||
        old.latitude != widget.latitude ||
        old.longitude != widget.longitude) {
      _carousel = null; // these banners belong to the previous address
      unawaited(reload());
    } else if (old.isHomeVisible != widget.isHomeVisible) {
      _onActiveChanged();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final foreground = state == AppLifecycleState.resumed;
    if (foreground == _foreground) return;
    _foreground = foreground;
    _onActiveChanged();
  }

  void _onActiveChanged() {
    if (_active && (_carousel?.isStale ?? false)) {
      unawaited(reload());
      return;
    }
    _restartTimer();
    _onScreen.forEach(_trackImpression);
  }

  /// Also call this from pull to refresh.
  Future<void> reload() async {
    final request = ++_request;
    _timer?.cancel();
    if (_carousel == null) _loading = true;
    PromoCarousel? result;
    try {
      result = await widget.api.fetchCarousel(
        zoneId: widget.zoneId,
        latitude: widget.latitude,
        longitude: widget.longitude,
      );
    } catch (_) {
      result = null; // hide the section; the rest of home is unaffected
    }
    if (!mounted || request != _request) return; // a newer request replaced this one
    final oldPages = _pages;
    setState(() {
      _carousel = result;
      _loading = false;
      _page = 0;
      _onScreen.clear();
      _brokenImages.clear();
      _pages = PageController(viewportFraction: _fraction);
    });
    WidgetsBinding.instance.addPostFrameCallback((_) => oldPages.dispose());
    if (result != null) widget.analytics.startSession(result);
    _restartTimer();
  }

  void _restartTimer() {
    _timer?.cancel();
    if (!_active || _banners.length < 2) return;
    _timer = Timer.periodic(const Duration(milliseconds: 4500), (_) {
      if (!_pages.hasClients || MediaQuery.of(context).disableAnimations) return;
      _pages.animateToPage(
        (_page + 1) % _banners.length,
        duration: const Duration(milliseconds: 350),
        curve: Curves.easeInOut,
      );
    });
  }

  void _onVisibility(PromoBanner banner, double fraction) {
    if (!mounted) return;
    if (fraction >= 0.6) {
      _onScreen.add(banner.campaignId);
      _trackImpression(banner.campaignId);
    } else {
      _onScreen.remove(banner.campaignId);
    }
  }

  void _trackImpression(int campaignId) {
    final carousel = _carousel;
    if (!_active || carousel == null || _brokenImages.contains(campaignId)) return;
    for (final banner in carousel.banners) {
      if (banner.campaignId == campaignId) widget.analytics.impression(carousel, banner);
    }
  }

  Future<void> _onTap(PromoBanner banner) async {
    final carousel = _carousel;
    if (carousel == null || _openingId != null) return; // ignore double taps
    widget.analytics.click(carousel, banner); // not awaited
    setState(() => _openingId = banner.campaignId);
    try {
      await widget.navigator.open(banner, isActive: () => _active);
    } finally {
      if (mounted) setState(() => _openingId = null);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timer?.cancel();
    _pages.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!_loading && _banners.isEmpty) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 12),
          child: Text(widget.title, style: Theme.of(context).textTheme.titleMedium),
        ),
        if (_loading)
          const Padding(
            padding: EdgeInsets.symmetric(horizontal: 16),
            child: AspectRatio(aspectRatio: 2, child: _Placeholder()),
          )
        else if (_banners.length == 1)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: AspectRatio(aspectRatio: 2, child: _card(_banners.first)),
          )
        else ...[
          LayoutBuilder(
            builder: (context, box) => SizedBox(
              height: (box.maxWidth * _fraction - 12) / 2,
              child: Listener(
                onPointerDown: (_) => _timer?.cancel(),
                onPointerUp: (_) => _restartTimer(),
                onPointerCancel: (_) => _restartTimer(),
                child: PageView.builder(
                  key: ValueKey(_carousel!.sessionToken),
                  controller: _pages,
                  itemCount: _banners.length,
                  onPageChanged: (i) => setState(() => _page = i),
                  itemBuilder: (_, i) => Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 6),
                    child: _card(_banners[i]),
                  ),
                ),
              ),
            ),
          ),
          const SizedBox(height: 10),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              for (var i = 0; i < _banners.length; i++)
                AnimatedContainer(
                  duration: const Duration(milliseconds: 200),
                  margin: const EdgeInsets.symmetric(horizontal: 3),
                  width: i == _page ? 18 : 6,
                  height: 6,
                  decoration: BoxDecoration(
                    color: i == _page
                        ? Theme.of(context).colorScheme.primary
                        : Colors.black26,
                    borderRadius: BorderRadius.circular(3),
                  ),
                ),
            ],
          ),
        ],
      ],
    );
  }

  Widget _card(PromoBanner banner) {
    final badge = banner.badgeLabel;
    return VisibilityDetector(
      key: ValueKey('${_carousel!.sessionToken}-${banner.campaignId}'),
      onVisibilityChanged: (info) => _onVisibility(banner, info.visibleFraction),
      child: Semantics(
        button: true,
        label: banner.semanticsLabel,
        excludeSemantics: true,
        onTap: () => _onTap(banner),
        child: GestureDetector(
          onTap: () => _onTap(banner),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(16),
            child: Stack(
              fit: StackFit.expand,
              children: [
                Image.network(
                  banner.bannerUrl,
                  fit: BoxFit.cover,
                  loadingBuilder: (_, child, progress) =>
                      progress == null ? child : const _Placeholder(),
                  errorBuilder: (_, __, ___) {
                    _brokenImages.add(banner.campaignId);
                    return const _Placeholder(icon: Icons.image_not_supported_outlined);
                  },
                ),
                if (badge != null)
                  Positioned(
                    top: 12,
                    // Physical side, opposite the Sponsored label in the image.
                    left: banner.isRtl ? 12 : null,
                    right: banner.isRtl ? null : 12,
                    child: _DiscountBadge(badge),
                  ),
                if (_openingId == banner.campaignId)
                  const ColoredBox(
                    color: Colors.black26,
                    child: Center(child: CircularProgressIndicator(color: Colors.white)),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _DiscountBadge extends StatelessWidget {
  const _DiscountBadge(this.label);
  final String label;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
        decoration: BoxDecoration(
          color: const Color(0xFFD92D20),
          borderRadius: BorderRadius.circular(8),
        ),
        child: Text(
          label,
          textDirection: TextDirection.ltr,
          style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700),
        ),
      );
}

class _Placeholder extends StatelessWidget {
  const _Placeholder({this.icon});
  final IconData? icon;

  @override
  Widget build(BuildContext context) => DecoratedBox(
        decoration: BoxDecoration(
          color: const Color(0xFFEDEFF2),
          borderRadius: BorderRadius.circular(16),
        ),
        child: icon == null ? null : Center(child: Icon(icon, color: Colors.black38)),
      );
}
```

### 8.6 Add it to home

The names below that are not defined above (`address`, `CategoriesSection` and so on) stand for the app's own code.

```text
final promoKey = GlobalKey<PromoCarouselSectionState>();

RefreshIndicator(
  onRefresh: () => Future.wait([
    reloadHome(),
    promoKey.currentState?.reload() ?? Future.value(),
  ]),
  child: ListView(
    children: [
      CategoriesSection(),          // What's on your mind
      PromoCarouselSection(
        key: promoKey,
        api: promoApi,
        analytics: promoAnalytics,
        navigator: promoNavigator,
        title: isHebrew ? 'מבצעים ופרסום' : 'Deals & Promos',
        zoneId: address.zoneId,
        latitude: address.latitude,
        longitude: address.longitude,
        isHomeVisible: homeIsVisible,
      ),
      PopularRestaurantsSection(),
    ],
  ),
)
```

- Create `PromoApi`, `PromoAnalytics` and `PromoNavigator` once, not inside `build`.
- Set `homeIsVisible` from the app's tab index and `RouteAware`.
- Changing the address rebuilds the widget with new values, which reloads the carousel.

---

## 9. Manual test cases

Ask the backend team for campaigns that cover these cases.

**Display**

| # | Do this | Expect |
|---|---|---|
| 1 | Open home with an AI banner and an uploaded banner | Both look the same in size and style, with no text drawn over them |
| 2 | Load 3 banners | Next one peeks in, dots match, auto-scroll every 4–5 seconds |
| 3 | Swipe, and hold a banner | Swiping works. Auto-scroll pauses while touching |
| 4 | Load 1 banner | No dots, no auto-scroll |
| 5 | No banners, or feature off | No title, no gap |
| 6 | Switch the app to Hebrew | Hebrew title, reversed swipe direction |
| 7 | Break one image URL | Placeholder on that card only, and tapping still works |

**Navigation**

| # | Do this | Expect |
|---|---|---|
| 8 | Tap a banner with a product | Product opens. Back returns to the restaurant |
| 9 | Tap an older banner with `product_id: null` | Restaurant opens, with no product request |
| 10 | Make the product unavailable after loading, then tap | Restaurant opens, no error page |
| 11 | Double-tap quickly | Opens once |
| 12 | Tap a product that is out of stock | Product screen shows its normal unavailable state |

**Discounts**

| # | Do this | Expect |
|---|---|---|
| 13 | 20% discount, `discount_in_banner: false` | One `-20%` badge: top right for English, top left for Hebrew and Urdu |
| 14 | `discount_in_banner: true` | No badge |
| 15 | No discount | No badge |
| 16 | Order a ₪50 product with 20% off from the banner | Product, cart and checkout all show ₪40. **Not ₪32** |
| 17 | Order the same product from the normal menu | Same final price |
| 18 | Change the discount in the menu, then refresh | Badge updates, or the banner disappears if its image showed the old discount |

**Order and refresh**

| # | Do this | Expect |
|---|---|---|
| 19 | Pin a campaign, refresh several times | Pinned stays first. Others may change order |
| 20 | Compare the screen with the API response | Same order |
| 21 | Change to another zone | Old banners go, new ones load |
| 22 | Change address within the same zone | Reloads with the new coordinates |
| 23 | Change address twice quickly | Only the last address's banners appear |
| 24 | End or delete a campaign, then refresh | Banner is gone |

**Analytics**

| # | Do this | Expect |
|---|---|---|
| 25 | Load home without scrolling to the carousel | No impression sent |
| 26 | Scroll to it and let it loop | One impression per banner |
| 27 | Tap a banner | One click, sent with the customer token |
| 28 | Repeat as a guest | Events include `is_guest` and `guest_id` |
| 29 | Fail the first analytics request with a `500` | Retried with the same `client_event_id` |
| 30 | Block the analytics endpoint and tap | Navigation is instant |

**Network and lifecycle**

| # | Do this | Expect |
|---|---|---|
| 31 | Open home offline | Section hidden, rest of home behaves normally |
| 32 | Send the app to the background, or open another tab | Auto-scroll and impressions stop |
| 33 | Return after more than 2 hours | Carousel reloads with a new token |
| 34 | Use a server without the new fields | Banners show, tapping opens the restaurant, no crash |

---

## 10. Implementation checklist

**API**
- [ ] Carousel request with zone and delivery coordinates
- [ ] Models handle null and missing fields, and decimal prices
- [ ] Both `enabled: false` and an empty list hide the section

**UI**
- [ ] Placed between What's on your mind and Popular Restaurants
- [ ] 2:1 rounded cards, next banner peeking, dots, swipe, auto-scroll
- [ ] Loading and broken-image states
- [ ] English and Hebrew titles, RTL checked
- [ ] No text or Sponsored label drawn on the image

**Navigation and prices**
- [ ] Product opens through the existing screen, with restaurant fallback
- [ ] Badge follows `discount_in_banner` and sits on the correct side
- [ ] Cart receives the price before discount
- [ ] Checkout total matches the same order made from the menu

**Behaviour**
- [ ] Server order kept
- [ ] Reloads on home open, pull to refresh, address change and stale resume
- [ ] Older responses ignored after an address change

**Analytics**
- [ ] One impression per banner per load, only when visible
- [ ] Clicks sent without waiting
- [ ] Retries reuse the same event ID and token
- [ ] Customer and guest requests both work

**Before release**
- [ ] All cases in section 9 pass on Android and iOS
- [ ] Production backend returns `product_id`
