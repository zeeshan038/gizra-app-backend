# Flutter — Native Google Pay & Apple Pay (no WebView)

**Audience:** Flutter developers  
**Backend:** `gizra-backend` — Hyp **Soft API** + `WalletToken`  
**Hyp doc:** Native integration PDF (Soft `action=soft`, not hosted payment page)

This path puts **wallet buttons on your checkout screen**. It does **not** load `pay.hyp.co.il` in a WebView.

**Hosted WebView / embed (legacy in app):** see [FLUTTER_HYP_EMBED_WALLETS.md](./FLUTTER_HYP_EMBED_WALLETS.md).

---

## 1. Flow

```mermaid
sequenceDiagram
  participant UI as Flutter checkout
  participant API as Gizra API
  participant GP as Google / Apple Pay
  participant Hyp as Hyp Soft API

  UI->>API: POST generate-payment-link checkout_mode native_wallet
  API-->>UI: payment_request_id, native_wallet_config
  UI->>GP: Show native wallet button
  GP-->>UI: wallet_token JSON
  UI->>API: POST hyperpay/native-wallet + Idempotency-Key
  API->>Hyp: action=soft + WalletToken
  Hyp-->>API: CCode, Id, ...
  API-->>UI: payment_status confirmed, order_id
```

---

## 2. Server flags

| Env | Meaning |
|-----|--------|
| `HYP_NATIVE_WALLET_CHECKOUT=1` | Allow `checkout_mode: native_wallet` + native-wallet endpoint |
| `HYP_MASOF` / `HYP_PASSP` / `HYP_API_KEY` / `HYP_BASE_URL` | Hyp terminal (same as card) |
| `HYP_PENDING_ORDER_CHECKOUT=1` | Recommended — creates pending order at link time |
| `HYP_NATIVE_WALLET_IN_PROGRESS_STALE_MS` | Optional (default 120000). Stale in-flight attempts become `unresolved`. |

---

## 3. Start checkout

```http
POST /api/consumer/order/generate-payment-link
Authorization: Bearer <token>
Idempotency-Key: <uuid>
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

**Response (200):**

```json
{
  "payment_request_id": "<uuid>",
  "checkout_mode": "native_wallet",
  "amount": 45.5,
  "order_id": "100123",
  "pending_order": true,
  "native_wallet_config": {
    "gateway": "hyp",
    "gateway_merchant_id": "4502319132",
    "google_pay_environment": "PRODUCTION",
    "allowed_auth_methods": ["CRYPTOGRAM_3DS"],
    "allowed_card_networks": ["MASTERCARD", "VISA", "AMEX", "DISCOVER"]
  },
  "redirect_link": "…",
  "next_step_native_wallet": "POST /api/consumer/order/hyperpay/native-wallet …"
}
```

Use `native_wallet_config` to configure the **Google Pay** / **Apple Pay** SDK on the checkout screen.  
`redirect_link` is optional fallback for **card** pay via hosted page if you keep a “Pay with card” path (cannot run in parallel with an in-flight native wallet attempt on the same `payment_request_id`).

---

## 4. Submit wallet token

```http
POST /api/consumer/order/hyperpay/native-wallet
Authorization: Bearer <token>
Idempotency-Key: <uuid — same on safe retries>
Content-Type: application/json
```

### Google Pay

`wallet_token` is a **string** containing the JSON object returned by the Google Pay API (PaymentData), for example:

```json
{
  "payment_request_id": "<uuid from step 3>",
  "wallet_type": "google_pay",
  "wallet_token": "{\"apiVersion\":2,\"apiVersionMinor\":0,\"paymentMethodData\":{...}}"
}
```

### Apple Pay

Hyp expects a JSON object that includes **`paymentData`** (see Hyp native PDF):

```json
{
  "wallet_type": "apple_pay",
  "wallet_token": "{\"paymentData\":{\"version\":\"EC_v1\",\"data\":\"...\",\"signature\":\"...\",\"header\":{...}}}"
}
```

### Responses

| HTTP | `payment_status` | Meaning |
|------|------------------|--------|
| 200 | `confirmed` | Paid; `order_id` when available |
| 402 | `failed` | Declined, invalid token, or amount/terminal mismatch |
| 409 | `unresolved` | Timeout or prior attempt still open — **poll** `payment-status`; do **not** submit a new token until resolved |
| 409 | (error body) | Concurrent checkout (card WebView already started) or duplicate token on another payment |

**Idempotency:** Re-posting the same `Idempotency-Key` (or the same wallet token for the same payment) returns the original outcome without a second Soft charge.

**Already paid:** If the checkout is already confirmed, the endpoint returns **200** with the existing `order_id`.

---

## 5. Poll payment-status

```http
GET /api/consumer/order/payment-status?payment_request_id=<uuid>
Authorization: Bearer <token>
```

| `payment_status` | Client action |
|------------------|---------------|
| `awaiting_payment` | Wait or prompt user |
| `unresolved` | Show “verifying”; backoff poll; no new wallet submit |
| `failed` | Show decline / start new checkout if needed |
| `paid_processing` | Show success; order/dispatch may still be running |
| `confirmed` | Done |

---

## 6. Flutter implementation

| Platform | Package / approach |
|----------|-------------------|
| **Android** | [Google Pay API for Android](https://developers.google.com/pay/api/android/guides/tutorial) or `pay` package — `gateway: "hyp"`, `gatewayMerchantId` = `native_wallet_config.gateway_merchant_id`, `environment` from config, **CRYPTOGRAM_3DS** only |
| **iOS** | Apple Pay via `pay` / PassKit — merchant id from Apple + Hyp certificate exchange (PDF appendix) |
| **UI** | Buttons on **your** checkout widget — **no WebView** for wallets |

Google Pay & Wallet Console: register `com.gizraapp.customer` + SHA-256.

Hyp portal: enable Google Pay / Apple Pay on terminal; Ashrait / internet flags per Hyp PDF.

---

## 7. Cards without WebView?

Native path covers **wallets only**. Hyp still expects hosted page or Soft for **manual card entry**.

Options:

1. **Hybrid product:** wallets native on checkout + “Credit card” opens WebView/`redirect_link` (smallest change).  
2. **Wallets only** at checkout (COD / other methods unchanged).  
3. **Full native cards** — out of scope for Hyp hosted; discuss with Hyp.

---

## 8. Checklist

- [ ] Backend: `HYP_NATIVE_WALLET_CHECKOUT=1` on dev/prod API.  
- [ ] Apply DB migration `hyp_native_wallet_attempts` (deploy pipeline).  
- [ ] `checkout_mode: "native_wallet"` on generate-payment-link.  
- [ ] Native wallet submit with `Idempotency-Key` on every charge attempt.  
- [ ] Handle **409 unresolved** + poll `payment-status`.  
- [ ] Remove / gate WebView checkout when user picks wallet.  
- [ ] Android: GPay button + token → `hyperpay/native-wallet`.  
- [ ] iOS: Apple Pay + Hyp CSR/certificate process.  
- [ ] QA: confirmed order; unresolved timeout path; no double charge on double-tap.