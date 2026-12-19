# Gizra Customer App — Flutter HyperPay Integration

**Audience:** Flutter developers  
**Backend:** `gizra-backend`  
**Gateway:** Hyp Pay (APISign, `pay.hyp.co.il`)  
**Last updated:** March 2026  

This document covers **card checkout** for the customer app: the existing **full-screen redirect** flow (all app versions) and the optional **embedded iframe** flow (Phase 1, server flag required).

**Native Google Pay / Apple Pay on the checkout screen (no WebView, Hyp Soft API):** do **not** use this file alone. Follow **[FLUTTER_HYP_NATIVE_WALLETS.md](./FLUTTER_HYP_NATIVE_WALLETS.md)** (`checkout_mode: native_wallet`, `POST /consumer/order/hyperpay/native-wallet`). Use this document only for the separate **credit card** button (`redirect` or `embed`).

For COD, wallet, and place-order field details, see also `FRONTEND_CHECKOUT_AND_PAYMENT.md` and `CONSUMER_PAYMENT_INTEGRATION.md`.

OpenAPI: `swagger-customer.json` / `gizra_customer.openapi.json` — tag **Consumer Digital Payment (HyperPay)** (`checkout_mode`, `embedded_checkout_url`, `GET /payment/hyperpay/embed`).

---

## 1. Base URLs

| Environment | REST API | Payment pages (no `/api`) |
|-------------|----------|---------------------------|
| Production | `https://backend-prod.gizra.app/api` | `https://backend-prod.gizra.app` |
| Dev | `https://backend-dev.gizra.app/api` | `https://backend-dev.gizra.app` |
| Local | `http://localhost:3000/api` | `http://localhost:3000` |

Every authenticated request:

```http
Authorization: Bearer <access_token>
Content-Type: application/json
```

Card payment requires a **logged-in** customer (not guest) for `generate-payment-link`.

---

## 2. Payment method strings (do not mix)

| Step | Endpoint | `payment_method` |
|------|----------|------------------|
| Start Hyp checkout | `POST /consumer/order/generate-payment-link` | **`hyper_pay`** |
| Place order after pay (legacy B1 without pending order) | `POST /consumer/order/place` | `digital_payment` |
| COD / wallet | `POST /consumer/order/place` | `cash_on_delivery` / `wallet` |

Never send `hyper_pay` on place order. Never send `digital_payment` on generate-payment-link.

---

## 3. Recommended flow (payment-first + pending order)

When the server has `HYP_PENDING_ORDER_CHECKOUT=1` (typical on dev/prod):

1. `POST /consumer/order/generate-payment-link` with **full checkout body** (no `order_id`), `payment_method: hyper_pay`, `callback`, `payment_platform: app`.
2. Store `payment_request_id` (and `order_id` if returned).
3. Open payment UI (redirect **or** embed WebView).
4. Poll `GET /consumer/order/payment-status?payment_request_id=…` until `payment_status` is `confirmed` (or `failed`).
5. Navigate to order track — **no** separate place-order call when `pending_order: true`.

**Header (strongly recommended):** `Idempotency-Key: <uuid>` on step 1 (stable across retries).

```mermaid
sequenceDiagram
  participant App as Flutter
  participant API as Backend
  participant HYP as Hyp Pay

  App->>API: POST generate-payment-link (+ Idempotency-Key)
  API-->>App: payment_request_id, order_id?, redirect_link / embedded_checkout_url
  App->>HYP: Redirect or WebView embed
  HYP->>API: success/failed (VERIFY server-side)
  loop Poll every 2–4s, backoff to 10s
    App->>API: GET payment-status
    API-->>App: awaiting_payment | unresolved | paid_processing | confirmed | failed
  end
  App->>App: Navigate on confirmed
```

---

## 4. POST `/api/consumer/order/generate-payment-link`

### Request (payment-first, embed optional)

```json
{
  "restaurant_id": 4,
  "payment_method": "hyper_pay",
  "checkout_mode": "embed",
  "callback": "gizra://payment-result",
  "payment_platform": "app",
  "order_type": "delivery",
  "distance": 2.5,
  "delivery_address_id": 12,
  "dm_tips": 0,
  "coupon_code": ""
}
```

| Field | Required | Notes |
|-------|----------|--------|
| `checkout_mode` | No | `"redirect"` (default) or `"embed"`. Embed needs server `HYP_EMBED_CHECKOUT=1`. |
| `callback` | Yes | Deep link, e.g. `gizra://payment-result` |
| `payment_platform` | Yes | `"app"` |

Omit `checkout_mode` entirely for **legacy apps** — behavior unchanged.

### Response `200` (redirect — default)

```json
{
  "redirect_link": "https://backend-dev.gizra.app/payment/hyperpay/pay?payment_id=<uuid>",
  "payment_request_id": "<uuid>",
  "checkout_mode": "redirect",
  "amount": 45.5,
  "order_id": "100042",
  "checkout_flow": "payment_first",
  "pending_order": true,
  "next_step": "payment_only_then_backend_auto_activates"
}
```

### Response `200` (embed — when server enabled)

```json
{
  "redirect_link": "https://backend-dev.gizra.app/payment/hyperpay/pay?payment_id=<uuid>",
  "payment_request_id": "<uuid>",
  "embedded_checkout_url": "https://backend-dev.gizra.app/payment/hyperpay/embed?session=<token>",
  "checkout_mode": "embed",
  "order_id": "100042",
  "pending_order": true,
  "amount": 45.5,
  "checkout_flow": "payment_first",
  "next_step": "payment_only_then_backend_auto_activates"
}
```

Always keep **`redirect_link`** as fallback even when `embedded_checkout_url` is present.

### Errors

| HTTP | Meaning |
|------|---------|
| `401` | Guest or missing JWT |
| `403` | `checkout_mode: embed` but embed disabled on server |
| `409` | `Idempotency-Key` reused with different checkout body |
| `404` | Order not found / already paid (B2) |

---

## 5. GET `/api/consumer/order/payment-status`

```http
GET /api/consumer/order/payment-status?payment_request_id=<uuid>
Authorization: Bearer <token>
```

| `payment_status` | Flutter UI |
|------------------|------------|
| `awaiting_payment` | Show payment / WebView still open |
| `unresolved` | “Confirming with bank…” — keep polling |
| `paid_processing` | Paid; order activating — keep polling |
| `confirmed` | Success — go to order |
| `failed` | Show error + optional retry |

**Rule:** Do **not** treat deep-link `flag=success`, WebView `onPageFinished`, or JavaScript messages as proof of payment. Only `payment-status` (and eventually track API) reflects server-verified state.

**Rule:** If status is `unresolved` or unknown, do **not** call generate-payment-link again automatically (no second charge). Wait or let the user explicitly retry.

### Suggested polling (pseudocode)

```dart
Future<void> pollUntilTerminal(String paymentRequestId) async {
  const delays = [2, 2, 3, 4, 5, 8, 10]; // seconds, then repeat last
  var i = 0;
  while (true) {
    final body = await api.getPaymentStatus(paymentRequestId);
    final status = body['payment_status'] as String;
    switch (status) {
      case 'confirmed':
        return goToOrder(body['order_id']);
      case 'failed':
        return showPaymentFailed();
      case 'awaiting_payment':
      case 'unresolved':
      case 'paid_processing':
        break;
    }
    await Future.delayed(Duration(seconds: delays[i.clamp(0, delays.length - 1)]));
    i++;
    if (i > 40) return showStillProcessing(); // ~3–5 min; no auto-retry charge
  }
}
```

---

## 6. Redirect checkout (legacy — all versions)

1. `GET` or open `redirect_link` in **WebView** or external browser (current production behavior).
2. Backend redirects to Hyp; on completion Hyp hits backend → deep link `callback?flag=success|fail|pending&…`.
3. Start **polling** `payment-status` when the app resumes or receives the deep link.

Deep link `flag=pending` is normal while VERIFY/notify completes.

---

## 7. Embedded checkout (Phase 1)

**When to use:** New app version + server `HYP_EMBED_CHECKOUT=1` + `checkout_mode: embed` in request.

1. Load **`embedded_checkout_url`** in `WebView` (not raw `pay.hyp.co.il`).
2. Same polling as redirect after navigation to success URL or deep link.
3. On `403` or missing `embedded_checkout_url`, fall back to **`redirect_link`**.

### WebView requirements

| Item | Detail |
|------|--------|
| URL | Only `embedded_checkout_url` from API |
| JavaScript | Enabled (3DS) |
| Package | `webview_flutter` or existing Hyp WebView |
| Navigation | On URL containing `/payment/hyperpay/success` or `failed`, or app scheme → start poll |
| User closes WebView | Poll once; if `awaiting_payment`, show “Payment not completed” |

Server renders inner iframe with `allow="payment"` for Google Pay per [Hyp docs](https://developers.hyp.co.il/pay/common-use-cases/digital-wallets).

### Apple Pay / Google Pay in WebView

**Flutter implementation guide (embed + Android Payment Request + Apple domain checks):** **[FLUTTER_HYP_EMBED_WALLETS.md](./FLUTTER_HYP_EMBED_WALLETS.md)**.

**Not verified** in Flutter WebView in this project. Before marketing wallets in embed mode:

- Test on real devices (see matrix in embed wallets doc).
- If wallets fail in WebView, fall back to `redirect_link` (full-page Hyp).

| Environment | Cards | Apple Pay | Google Pay |
|-------------|-------|-----------|------------|
| iOS in-app WebView | Manual test | Unverified | N/A |
| Android WebView | Manual test | N/A | Unverified |
| External Safari / Chrome | Optional | Optional | Optional |

---

## 8. Legacy flow B2 (order first)

Still supported for old clients:

1. `POST /place` with `digital_payment` → `order_id`
2. `POST /generate-payment-link` with `order_id` + `hyper_pay`
3. Open `redirect_link`
4. Poll or track until `payment_status` paid

Embed: pass `checkout_mode: embed` on step 2 when enabled.

---

## 9. Cancellation, retry, idempotency

| Scenario | Action |
|----------|--------|
| User backs out of WebView | Poll; show unpaid state |
| `payment-status: failed` | User taps “Try again” → new generate-payment-link |
| Same cart, retry | **Same** `Idempotency-Key` + same body → same `payment_request_id` (replay) |
| Changed cart | **New** `Idempotency-Key` |

---

## 10. Flutter implementation checklist

- [ ] Config: API base URL per flavor (prod/dev).
- [ ] Login required before card checkout.
- [ ] `generate-payment-link` with checkout fields + `hyper_pay`.
- [ ] Persist `payment_request_id` across app resume.
- [ ] `Idempotency-Key` on payment-first start.
- [ ] Payment UI: redirect **or** embed based on `checkout_mode` / feature flag in app.
- [ ] Deep link handler → start poll, not instant success UI.
- [ ] `payment-status` polling with backoff until terminal state.
- [ ] Fallback to `redirect_link` if embed unavailable.
- [ ] Do not auto-retry payment on `unresolved`.
- [ ] QA: COD and wallet unchanged (no generate-payment-link).

---

## 11. Server / DevOps (when enabling embed)

| Variable | Production |
|----------|------------|
| `HYP_EMBED_CHECKOUT=1` | Turn on when Flutter build ships embed |
| `API_PUBLIC_URL` | Must match HTTPS host in embed URLs |
| `HYP_EMBED_SESSION_SECRET` | Optional; else uses `JWT_SECRET` |
| Apple Pay (later) | `HYP_APPLE_PAY_DOMAIN_ASSOCIATION_PATH`, Hyp portal domain |

Do **not** set `HYP_EMBED_DEV_LAUNCHER` on production.

---

## 12. Related documentation

| File | Topic |
|------|--------|
| `HYP_API_CONTRACTS.md` | Exact API contracts |
| `HYP_PAYMENT_RELIABILITY.md` | VERIFY, idempotency, reconciliation |
| `FRONTEND_CHECKOUT_AND_PAYMENT.md` | Full checkout fields, COD, wallet |
| `CONSUMER_PAYMENT_INTEGRATION.md` | Long-form mobile guide |
| `FLUTTER_HYP_IFRAME_INTEGRATION.md` | Short embed-only reference (links here) |
| `FLUTTER_HYP_EMBED_WALLETS.md` | Embed + Google Pay / Apple Pay (Flutter tasks vs backend) |

---

## 13. Official Hyp references

- [Hyp Pay overview](https://developers.hyp.co.il/pay/)
- [Digital wallets (iframe `allow="payment"`)](https://developers.hyp.co.il/pay/common-use-cases/digital-wallets)
- [Authentication & CSP](https://developers.hyp.co.il/pay/getting-started/authentication-security)