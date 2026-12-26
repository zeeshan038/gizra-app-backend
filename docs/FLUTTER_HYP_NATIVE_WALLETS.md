# Flutter — Native Google Pay & Apple Pay (Hyp, no WebView)

**Audience:** Flutter team (`com.gizraapp.customer`)  
**Backend:** Gizra API + Hyp **Soft API** (`WalletToken`)  
**Hyp reference:** Native integration PDF (`action=soft`, not the hosted payment page)

Put **Google Pay / Apple Pay buttons on your checkout screen**. Do **not** use a WebView for wallet payment.

| Related doc | Use when |
|-------------|----------|
| [FLUTTER_HYP_EMBED_WALLETS.md](./FLUTTER_HYP_EMBED_WALLETS.md) | Card checkout in WebView / embed |
| OpenAPI `gizra_customer.openapi.json` | Exact schemas (`native_wallet`, `hyperpay/native-wallet`) |

---

## API bases

| Environment | Base URL |
|-------------|----------|
| **Dev** | `https://backend-dev.gizra.app/api` |
| **Local** | `http://localhost:3000/api` (when running backend locally) |

All paths below are relative to `/api`.

**Auth:** Registered customer JWT only (`Authorization: Bearer …`). Guest tokens are rejected on wallet submit and payment-status.

---

## End-to-end flow

```mermaid
sequenceDiagram
  participant App as Flutter checkout
  participant API as Gizra API
  participant Wallet as Google / Apple Pay
  participant Hyp as Hyp Soft API

  App->>API: POST /consumer/order/generate-payment-link (checkout_mode native_wallet)
  API-->>App: payment_request_id, native_wallet_config, amount, order_id?
  App->>Wallet: Native button (config from native_wallet_config)
  Wallet-->>App: wallet_token (JSON string)
  App->>API: POST /consumer/order/hyperpay/native-wallet + Idempotency-Key
  API->>Hyp: Soft charge (server-side)
  Hyp-->>API: CCode, Id, …
  API-->>App: 200 confirmed + order_id OR 402 failed OR 409 unresolved
  App->>API: GET /consumer/order/payment-status (if unsure / unresolved)
```

---

## Step 1 — Start checkout

### Payment-first (recommended)

Same body as placing an order, but **no `order_id`** — send cart/checkout fields with `payment_method: hyper_pay` and `checkout_mode: native_wallet`.  
Optional header: `Idempotency-Key` (UUID) — same as other checkout flows.

```http
POST /consumer/order/generate-payment-link
Authorization: Bearer <jwt>
Idempotency-Key: <uuid>
Content-Type: application/json
```

```json
{
  "restaurant_id": 4,
  "payment_method": "hyper_pay",
  "checkout_mode": "native_wallet",
  "callback": "gizra://payment-result",
  "payment_platform": "app",
  "order_type": "delivery",
  "delivery_address_id": 12
}
```

### Pay existing unpaid order (B2)

```json
{
  "order_id": 100001,
  "payment_method": "hyper_pay",
  "checkout_mode": "native_wallet",
  "callback": "gizra://payment-result",
  "payment_platform": "app"
}
```

### Success `200` (fields you need)

```json
{
  "payment_request_id": "550e8400-e29b-41d4-a716-446655440000",
  "checkout_mode": "native_wallet",
  "amount": 45.5,
  "order_id": "100123",
  "pending_order": true,
  "native_wallet_config": {
    "gateway": "hyp",
    "gateway_merchant_id": "4502319132",
    "google_merchant_id": "BCR2DN6D6LCKD5AB",
    "google_pay_environment": "PRODUCTION",
    "allowed_auth_methods": ["CRYPTOGRAM_3DS"],
    "allowed_card_networks": ["MASTERCARD", "VISA", "AMEX", "DISCOVER"]
  },
  "redirect_link": "https://backend-dev.gizra.app/payment/hyperpay/pay?payment_id=…",
  "next_step_native_wallet": "POST /api/consumer/order/hyperpay/native-wallet with wallet_token after Google Pay / Apple Pay"
}
```

| Field | Flutter usage |
|-------|----------------|
| `payment_request_id` | Required for wallet submit + status poll |
| `native_wallet_config` | Google Pay / Apple Pay SDK parameters |
| `gateway_merchant_id` | Hyp terminal (masof) → GPay `gatewayMerchantId` (must match Soft API) |
| `google_merchant_id` | Google Pay Console id → `merchantInfo.merchantId` (**not** Hyp masof) |
| `google_pay_environment` | `TEST` or `PRODUCTION` |
| `allowed_auth_methods` | Use **CRYPTOGRAM_3DS** only (per Hyp) |
| `redirect_link` | Optional **card** fallback (hosted page) — not for wallets |

**Server requirement:** `HYP_NATIVE_WALLET_CHECKOUT=1` on the API. If disabled → **403** on generate or wallet submit.

`google_pay_environment` comes from server env **`HYP_GOOGLE_PAY_ENVIRONMENT`** (`TEST` or `PRODUCTION`) — not inferred client-side.

### Production Hyp terminal for native wallet only (recommended on dev)

Google Pay is often enabled on the **production** Hyp masof, while embed/card checkout still uses the **test** terminal. Configure **two** terminals on the API:

| Env | Purpose |
|-----|--------|
| `HYP_MASOF` / `HYP_PASSP` | Hosted redirect + embed (e.g. test `0010362018`) |
| `HYP_NATIVE_WALLET_MASOF` / `HYP_NATIVE_WALLET_PASSP` | Native GPay + Soft API (e.g. prod `4502319132`) |
| `HYP_GOOGLE_PAY_ENVIRONMENT=PRODUCTION` | Must match production wallet / Console integration |
| `HYP_GOOGLE_MERCHANT_ID` | Pay & Wallet Console id (e.g. `BCR2DN6D6LCKD5AB`) |

`native_wallet_config.gateway_merchant_id` always comes from **`HYP_NATIVE_WALLET_MASOF`** when set — not from `HYP_MASOF`.

---

## Step 2 — Show wallet UI

### Android (Google Pay)

- Gateway: **`hyp`**
- `gatewayMerchantId`: `native_wallet_config.gateway_merchant_id`
- `merchantInfo.merchantId`: `native_wallet_config.google_merchant_id`
- `merchantInfo.merchantName`: `Gizra` (or localized)
- `environment`: map from `google_pay_environment`
- `transactionInfo.totalPrice`: checkout `amount` from generate-payment-link (string, e.g. `"0.10"`)
- `transactionInfo.totalPriceStatus`: `FINAL`
- Auth methods: `CRYPTOGRAM_3DS` only
- Card networks: from `allowed_card_networks`

Packages: [Google Pay API for Android](https://developers.google.com/pay/api/android/guides/tutorial) or Flutter `pay` with the same gateway config.

Register **package** `com.gizraapp.customer` and **SHA-256** in Google Pay & Wallet Console.

### iOS (Apple Pay)

- Use PassKit / `pay` with your Apple merchant id.
- Hyp native PDF: CSR / certificate exchange with Hyp for Apple Pay.

Enable Google Pay / Apple Pay on the Hyp terminal (portal), not only hosted-page settings.

---

## Step 3 — Submit wallet token

```http
POST /consumer/order/hyperpay/native-wallet
Authorization: Bearer <jwt>
Idempotency-Key: <uuid — create once per user tap; reuse on safe retry>
Content-Type: application/json
```

### Body

| Field | Type | Rules |
|-------|------|--------|
| `payment_request_id` | UUID string | From step 1 |
| `wallet_type` | string | `google_pay` \| `apple_pay` |
| `wallet_token` | string | **Entire** wallet payload as one JSON **string** (10–120000 chars) |

### Google Pay

Serialize the PaymentData / payment method response to a JSON string:

```json
{
  "payment_request_id": "550e8400-e29b-41d4-a716-446655440000",
  "wallet_type": "google_pay",
  "wallet_token": "{\"apiVersion\":2,\"apiVersionMinor\":0,\"paymentMethodData\":{\"type\":\"CARD\",...}}"
}
```

### Apple Pay

Object must include **`paymentData`** (Hyp format):

```json
{
  "payment_request_id": "550e8400-e29b-41d4-a716-446655440000",
  "wallet_type": "apple_pay",
  "wallet_token": "{\"paymentData\":{\"version\":\"EC_v1\",\"data\":\"...\",\"signature\":\"...\",\"header\":{...}}}"
}
```

### Responses

**200 — confirmed**

```json
{
  "status": true,
  "msg": "Payment successful",
  "payment_request_id": "550e8400-e29b-41d4-a716-446655440000",
  "payment_status": "confirmed",
  "order_id": "100123"
}
```

**402 — failed** (decline / validation)

```json
{
  "status": false,
  "msg": "Wallet payment declined",
  "payment_request_id": "550e8400-e29b-41d4-a716-446655440000",
  "payment_status": "failed"
}
```

**409 — unresolved** (timeout, dropped connection, unclear gateway reply, verification pending, or blocked retry)

```json
{
  "status": false,
  "msg": "Previous wallet payment outcome is unresolved. Poll GET /consumer/order/payment-status.",
  "payment_request_id": "550e8400-e29b-41d4-a716-446655440000",
  "payment_status": "unresolved"
}
```

Also **409** with `status: false` and `msg` (no `payment_status`) when another payment channel is in progress (e.g. user opened card WebView on the same `payment_request_id`).

**401** — not logged in / guest  
**403** — native wallet disabled, validation error, or wrong user  
**404** — unknown `payment_request_id`

### Client rules (important)

1. **Always** send `Idempotency-Key` on wallet submit; reuse the **same** key when retrying after a network error (not after 402 decline).
2. **Do not** call wallet submit again with a **new** token while `payment_status` is `unresolved` — poll status first.
3. **Double-tap:** same idempotency key + same token → server returns original outcome (no second charge).
4. **Already paid:** **200** with existing `order_id` without charging again.

---

## Step 4 — Poll payment status

Use after **409 unresolved**, slow networks, or to confirm dispatch.

```http
GET /consumer/order/payment-status?payment_request_id=<uuid>
Authorization: Bearer <jwt>
```

**200 example**

```json
{
  "status": true,
  "payment_request_id": "550e8400-e29b-41d4-a716-446655440000",
  "payment_status": "confirmed",
  "order_id": "100123",
  "order_status": "pending",
  "order_payment_status": "paid",
  "dispatch_status": "dispatched",
  "message": "Payment confirmed and order is active."
}
```

| `payment_status` | UI |
|------------------|-----|
| `awaiting_payment` | Still waiting |
| `unresolved` | “Verifying payment…” — exponential backoff poll; **no** new wallet submit |
| `failed` | Show error; new checkout if needed |
| `paid_processing` | Paid; order/REST notifications may still run |
| `confirmed` | Done — navigate to order success |

---

## Suggested Flutter structure

```dart
// 1) After checkout cart is ready:
final link = await api.post('/consumer/order/generate-payment-link', body: {
  'payment_method': 'hyper_pay',
  'checkout_mode': 'native_wallet',
  'callback': 'gizra://payment-result',
  'payment_platform': 'app',
  // ... cart fields OR order_id for B2
}, headers: {'Idempotency-Key': checkoutIdempotencyKey});

final config = link['native_wallet_config'];
final paymentRequestId = link['payment_request_id'];

// 2) On wallet success:
final idempotencyKey = const Uuid().v4(); // persist for retries of THIS tap
final tokenJson = jsonEncode(walletPaymentData); // string field

final pay = await api.post('/consumer/order/hyperpay/native-wallet', body: {
  'payment_request_id': paymentRequestId,
  'wallet_type': Platform.isIOS ? 'apple_pay' : 'google_pay',
  'wallet_token': tokenJson,
}, headers: {'Idempotency-Key': idempotencyKey});

if (pay.statusCode == 409 && pay.body['payment_status'] == 'unresolved') {
  await pollPaymentStatus(paymentRequestId);
}
```

---

## Hybrid: wallets + card

**UX split (intentional):** tap **Google Pay / Apple Pay** → `checkout_mode: native_wallet` → native sheet only. Tap **Place order** with HYP (card) → `checkout_mode: embed` → WebView (“Complete payment”). A WebView after Place order is **not** a wallet bug.

| Method | Implementation |
|--------|----------------|
| Google / Apple Pay | Native buttons → `hyperpay/native-wallet` |
| Credit card | `redirect_link` or embed URL — **separate** session; do not start card checkout while a wallet attempt is in flight on the same `payment_request_id` |
| COD / Gizra Wallet | Existing flows unchanged |

---

## QA checklist

- [ ] Dev API: `HYP_NATIVE_WALLET_CHECKOUT=1`, migration `hyp_native_wallet_attempts` applied on server DB  
- [ ] `generate-payment-link` with `checkout_mode: native_wallet` returns `native_wallet_config`  
- [ ] Wallet submit with `Idempotency-Key`  
- [ ] Handle **402**, **409 unresolved**, poll until `confirmed` or `failed`  
- [ ] Double-tap wallet button — single charge / idempotent **200**  
- [ ] Android TEST vs PRODUCTION matches `google_pay_environment`  
- [ ] iOS Apple Pay certificate per Hyp PDF (API does **not** send `apple_pay_merchant_id` yet — hide button until PassKit + Hyp CSR/certs are in the app)  
- [ ] No WebView on wallet path  

### Android smoke test (one Google Pay tap, debug build)

1. Checkout with HYP selected; use the **Google Pay** button — **not** Place order.  
2. In logcat / `flutter run`, capture (tokens are already redacted in app logs):
   - `[HYP checkout] checkout_mode=native_wallet native_wallet_config=true opens_webview=false http=200 payment_request_id=…`
   - `[HYP wallet submit] wallet_type=google_pay payment_request_id=… wallet_token=(redacted) http=… payment_status=…`
   - Response line for `POST /consumer/order/hyperpay/native-wallet` (status only; **never** paste `wallet_token`).

| `native-wallet` HTTP | Meaning |
|----------------------|---------|
| **200** + `payment_status: confirmed` + `order_id` | Charge succeeded |
| **402** | Declined |
| **409** + `unresolved` | Hyp/timeout ambiguous — poll `payment-status`; do not submit a new token |
| **403** | Native wallet off on server or validation failed |

Share status code + JSON body (redact secrets) with backend if charge fails.

---

## Backend / ops (for reference)

| Env | Purpose |
|-----|---------|
| `HYP_NATIVE_WALLET_CHECKOUT=1` | Feature on |
| `HYP_PENDING_ORDER_CHECKOUT=1` | Pending order at link time (recommended) |
| `HYP_MASOF`, `HYP_PASSP`, `HYP_API_KEY`, `HYP_BASE_URL` | Hyp terminal |
| `API_PUBLIC_URL` | Must match app’s API host for redirects |

**OpenAPI:** `checkout_mode` includes `native_wallet`; path `/consumer/order/hyperpay/native-wallet` documented in `gizra_customer.openapi.json`.