# Flutter — HYP embedded iframe (short reference)

> **Full Flutter guide (redirect + embed, polling, checklist):** see **[FLUTTER_INTEGRATION.md](./FLUTTER_INTEGRATION.md)**.

This file is a quick reference for **Phase 1 embedded checkout** only.

---

## Enable on server

```bash
HYP_EMBED_CHECKOUT=1
```

Request:

```json
{ "checkout_mode": "embed", "payment_method": "hyper_pay", ... }
```

Response adds:

```json
{
  "embedded_checkout_url": "https://<API_PUBLIC_URL>/payment/hyperpay/embed?session=...",
  "checkout_mode": "embed",
  "redirect_link": "... fallback ..."
}
```

Load `embedded_checkout_url` in WebView → poll `GET /api/consumer/order/payment-status?payment_request_id=…` until `confirmed`.

Never trust `flag=success` alone. Fall back to `redirect_link` if embed returns `403` or URL is missing.

**Wallets (Google Pay / Apple Pay in WebView):** see **[FLUTTER_HYP_EMBED_WALLETS.md](./FLUTTER_HYP_EMBED_WALLETS.md)**.

See **FLUTTER_INTEGRATION.md** for API tables, polling pseudocode, and general checklist.