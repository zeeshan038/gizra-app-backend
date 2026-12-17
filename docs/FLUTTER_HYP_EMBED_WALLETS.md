# Flutter — Embedded Hyp checkout + Google Pay / Apple Pay

**Audience:** Flutter / mobile developers  
**Backend:** `gizra-backend` (no further payment API work required for wallets)  
**Gateway:** Hyp Pay hosted page inside merchant embed iframe  
**Last updated:** March 2026  

**See also:** [FLUTTER_INTEGRATION.md](./FLUTTER_INTEGRATION.md) (full API, polling, redirect flow), [FLUTTER_HYP_IFRAME_INTEGRATION.md](./FLUTTER_HYP_IFRAME_INTEGRATION.md) (short embed reference).

**Native wallets on your checkout screen (no WebView):** use **[FLUTTER_HYP_NATIVE_WALLETS.md](./FLUTTER_HYP_NATIVE_WALLETS.md)** instead of this doc.

---

## 1. Summary

| Topic | Owner |
|-------|--------|
| `generate-payment-link`, embed HTML, Hyp `APISign`, iframe `allow="payment"` | **Backend** (done) |
| Hyp portal: enable Google Pay / Apple Pay on payment page | **Hyp admin** / backend coordinator |
| Apple domain file on API host + optional Hyp parent script URL | **Backend DevOps** (env only) |
| WebView, Android Payment Request, manifest, UA, navigation, polling | **Flutter** |
| Google Pay & Wallet Console (app package + signing cert) | **Flutter** + Hyp if required |

**You do not** need a new backend field to enable Google Pay. Hyp shows the button when the merchant account has it on and the **browser/WebView** supports Payment Request.

---

## 2. Architecture (embed mode)

```text
┌─────────────────────────────────────────────────────────────┐
│  Flutter app — full-screen WebView (top document)           │
│  URL: embedded_checkout_url from API                        │
└───────────────────────────┬─────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│  Gizra backend — GET /payment/hyperpay/embed?session=…      │
│  • Validates session JWT (payment + user)                   │
│  • Renders parent HTML + iframe → signed pay.hyp.co.il URL  │
│  • iframe: allow="payment" allowpaymentrequest              │
│  • Optional Apple Pay script in <head> (server env)         │
└───────────────────────────┬─────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│  Hyp — https://pay.hyp.co.il/p/… (inside iframe)            │
│  • Card fields, Google Pay, Apple Pay (when supported)      │
└─────────────────────────────────────────────────────────────┘
```

```mermaid
sequenceDiagram
  participant App as Flutter app
  participant API as Gizra API
  participant Embed as /payment/hyperpay/embed
  participant Hyp as pay.hyp.co.il

  App->>API: POST generate-payment-link checkout_mode embed
  API-->>App: payment_request_id, embedded_checkout_url, redirect_link
  App->>Embed: WebView loads embedded_checkout_url
  Embed->>Hyp: iframe src signed checkout URL
  Hyp-->>App: User pays card or wallet
  Hyp->>API: success/failed/notify
  API-->>App: callback deep link flag=...
  App->>API: GET payment-status poll until confirmed
```

**Important:** Load **`embedded_checkout_url` only** as the WebView top URL. Do not open raw `pay.hyp.co.il` URLs copied from DevTools (they expire or 403). Always start from a fresh `generate-payment-link`.

---

## 3. API usage

### 3.1 Start checkout

```http
POST /api/consumer/order/generate-payment-link
Authorization: Bearer <access_token>
Content-Type: application/json
Idempotency-Key: <uuid>   # optional, recommended payment-first
```

```json
{
  "restaurant_id": 4,
  "payment_method": "hyper_pay",
  "checkout_mode": "embed",
  "callback": "gizra://payment-result",
  "payment_platform": "app",
  "order_type": "delivery",
  "distance": 2.5,
  "delivery_address_id": 12
}
```

Requirements:

- **Registered customer** (guest JWT → `401`).
- Server **`HYP_EMBED_CHECKOUT=1`** or embed fields missing / `403`.

### 3.2 Response fields to use

| Field | Use |
|-------|-----|
| `payment_request_id` | Persist; use for **payment-status** polling |
| `embedded_checkout_url` | **Primary** WebView URL |
| `redirect_link` | **Fallback** if embed 403, missing URL, or embed broken |
| `checkout_mode` | `"embed"` when embed enabled |

### 3.3 After checkout

- Intercept navigation to backend **`/payment/hyperpay/success`**, **`/payment/hyperpay/failed`**, or app **`callback`** URL.
- **Do not** treat `flag=success` alone as paid — poll:

```http
GET /api/consumer/order/payment-status?payment_request_id=<uuid>
Authorization: Bearer <token>
```

Terminal states: `confirmed` (success UI), `failed` (retry), keep polling on `awaiting_payment` / `unresolved` / `paid_processing`.

Polling pseudocode: [FLUTTER_INTEGRATION.md §5](./FLUTTER_INTEGRATION.md#5-get-apiconsumerorderpayment-status).

---

## 4. WebView (Flutter) — both platforms

| Setting | Value |
|---------|--------|
| URL | `embedded_checkout_url` from latest API response |
| JavaScript | **On** (required for 3DS and wallets) |
| Navigation delegate | Detect success/fail/callback URLs → close WebView → start poll |
| User closes WebView early | Poll once; if `awaiting_payment`, show “Payment not completed” |
| Package | `webview_flutter` + `webview_flutter_android` / `webview_flutter_wkwebview` |

**Do not** nest the embed page inside another iframe. The backend embed route sets `X-Frame-Options: DENY` for embedding on third-party sites; the app loads it as the **main** document.

### 4.1 Loader text `טוען דף תשלום…`

Usually from **Hyp** (wallet `isReadyToPay` or page init inside the iframe). The Gizra embed parent is a thin iframe shell with **no** full-page spinner (Hyp shows loading inside the frame).

If the **Flutter** screen stays on “Complete payment” with only an app spinner, dismiss the overlay on `onPageFinished` for the embed URL — do not wait for the Hyp iframe.

If **card fields and customer details are visible** but the top area keeps spinning, that is usually **Google Pay not ready in WebView**, not a broken checkout.

---

## 5. Google Pay — Android (required Flutter work)

Hyp uses the **Payment Request API** inside the Hyp iframe. On Android, **Payment Request is off by default in WebView** (Chrome browser ≠ in-app WebView).

### 5.1 Checklist

- [ ] `AndroidManifest.xml` — `<queries>` for Google Pay intents (verify against [Google Pay WebView guide](https://developers.google.com/pay/api/android/guides/web-apps)):
  - `org.chromium.intent.action.PAY`
  - `org.chromium.intent.action.IS_READY_TO_PAY`
  - `org.chromium.intent.action.UPDATE_PAYMENT_DETAILS`
- [ ] Enable Payment Request on the platform `WebView` **before** loading the embed URL.
- [ ] User-Agent: append **`GOOGLE_PAY_SUPPORTED`** to the real WebView UA (avoid fake Chrome UA without this suffix).
- [ ] Device: Google Play services and system WebView/Chrome versions per Google’s prerequisites.
- [ ] **Google Pay & Wallet Console**: register app (package name + SHA-256 signing cert) as **Gateway** integration; coordinate with Hyp on gateway linkage if needed.
- [ ] QA on **real Android device** in Israel (VPN/geo can block wallet scripts).

### 5.2 Kotlin (platform channel example)

`webview_flutter` does **not** call this automatically. Run when the Android `WebView` is created:

```kotlin
import android.webkit.WebView
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature

fun configureHypCheckoutWebView(webView: WebView) {
  if (WebViewFeature.isFeatureSupported(WebViewFeature.PAYMENT_REQUEST)) {
    WebSettingsCompat.setPaymentRequestEnabled(webView.settings, true)
  }
  // Set UA via WebSettings if needed: defaultUserAgent + " GOOGLE_PAY_SUPPORTED"
}
```

Wire this from Flutter via `webview_flutter_android` platform APIs or a small custom plugin.

### 5.3 Expected behavior

| Environment | Cards | Google Pay |
|-------------|-------|------------|
| Chrome → fresh `redirect_link` → Hyp | Yes | Yes (if Hyp account + device OK) |
| App WebView + `embedded_checkout_url` **without** §5.1 | Yes | **Spinner / no button** |
| App WebView + §5.1 complete | Yes | Should match Chrome |

**Apple Pay on Android:** not supported (N/A).

---

## 6. Apple Pay — iOS (embed + backend config)

Hyp **iframe** Apple Pay requires extra steps on the **merchant host** (`API_PUBLIC_URL`), not inside the Flutter binary alone.

### 6.1 Backend / DevOps (Flutter team verifies URLs)

| Item | Check |
|------|--------|
| `HYP_APPLE_PAY_DOMAIN_ASSOCIATION_PATH` set on server | File deployed |
| `GET https://<API_PUBLIC_HOST>/.well-known/apple-developer-merchantid-domain-association` | Returns file (200) |
| `HYP_APPLE_PAY_INTEGRATION_SCRIPT_URL` | Exact script URL from Hyp iframe docs (injected in embed parent `<head>`) |
| Hyp portal → Apple Pay → **Add domain** | `backend-dev.gizra.app`, prod host (no `https://`) |
| Hyp portal → Apple Pay enabled on payment page | ON |

Flutter: load **`embedded_checkout_url`** in **WKWebView** (default `webview_flutter` on iOS). JavaScript on.

### 6.2 Hyp limitations (read before promising Apple Pay)

- Hyp documents Apple Pay on the payment page for **Safari on supported devices**; **WKWebView + iframe** may behave differently.
- Button may appear in **test**; **full wallet flow** is often **production-only** per Hyp.
- If WKWebView never completes Apple Pay after backend domain + script are correct, contact **Hyp** for **native Apple Pay SDK** — not a Gizra REST change.

---

## 7. Fallback strategy

Implement in this order:

1. Prefer **`embedded_checkout_url`** when `checkout_mode == "embed"` and URL present.
2. If embed HTTP **403**, missing `embedded_checkout_url`, or blank/error page → open **`redirect_link`** in the same WebView (still in-app).
3. Optional product fallback (outside embed milestone): Custom Tab / external browser for `redirect_link` — only if product accepts leaving WebView.

Never auto-call `generate-payment-link` again on `unresolved` status (duplicate charge risk). Retry only on user action after `failed`.

---

## 8. Testing matrix

| # | Steps | Pass criteria |
|---|--------|----------------|
| 1 | Fresh `generate-payment-link` + embed | `embedded_checkout_url` present |
| 2 | WebView load embed | Hyp merchant UI + card fields |
| 3 | Pay test card | `payment-status` → `confirmed` |
| 4 | Android WebView | Google Pay button visible (not endless loader) |
| 5 | iOS WebView | Apple Pay button (prod device when applicable) |
| 6 | Chrome sanity | Fresh `redirect_link` loads Hyp (control for Hyp account) |
| 7 | Stale URL | Old `pay.hyp.co.il` bookmark → expect **403** (do not use) |

Base URLs: [FLUTTER_INTEGRATION.md §1](./FLUTTER_INTEGRATION.md#1-base-urls).

---

## 9. Troubleshooting

| Symptom | Likely cause | Action |
|---------|----------------|--------|
| Wallet spinner, cards OK | Android Payment Request off / missing manifest / UA | §5 |
| `403 Forbidden` on `pay.hyp.co.il` | Reused or hand-copied Hyp URL | New `redirect_link` from API |
| Embed page 403 JSON/HTML | `HYP_EMBED_CHECKOUT=0` or invalid session | Backend env; new payment link |
| GP works in Chrome, not in app | WebView config, not Hyp signing | §5 |
| Apple Pay never in WebView | Domain / script / Hyp portal / WKWebView limits | §6 + Hyp support |
| Payment “success” in UI but order unpaid | Trusted deep link only | Poll `payment-status` only |

---

## 10. Implementation checklist (Flutter)

- [ ] `checkout_mode: "embed"` on `generate-payment-link`.
- [ ] Store `payment_request_id`; survive app resume.
- [ ] WebView → `embedded_checkout_url`; JS on; navigation handler.
- [ ] Fallback → `redirect_link`.
- [ ] Poll `payment-status` until terminal; handle `unresolved` without auto-retry charge.
- [ ] Android: Payment Request + manifest + UA (`GOOGLE_PAY_SUPPORTED`).
- [ ] iOS: verify `.well-known` on dev/prod host; device QA Apple Pay.
- [ ] Document QA device requirements for wallets (Israel, no blocker VPN).

---

## 11. Official references

- [Hyp — Digital wallets (iframe `allow="payment"`)](https://developers.hyp.co.il/pay/common-use-cases/digital-wallets)
- [Google Pay — WebView / Payment Request (Android)](https://developers.google.com/pay/api/android/guides/web-apps)
- [FLUTTER_INTEGRATION.md](./FLUTTER_INTEGRATION.md)

---

## 12. Questions for backend (slack template)

> Embed returns 403 / no `embedded_checkout_url` on dev — please confirm `HYP_EMBED_CHECKOUT=1` and `API_PUBLIC_URL` for backend-dev.  
> Apple Pay: please confirm `.well-known` URL and `HYP_APPLE_PAY_INTEGRATION_SCRIPT_URL` on dev/prod.

Backend **does not** need code changes for Google Pay; only env + Hyp portal + Apple file hosting.