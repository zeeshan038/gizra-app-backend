# Customer Wallet: Flutter Integration Guide

Everything the Flutter app needs to build the Customer Wallet: balance, history, top-ups (card, Apple Pay, Google Pay), checkout, gift codes, refunds and loyalty transfers.

Contracts were checked against the backend code on 2026-12-26. The generated client spec is `gizra_customer.openapi.json` (tag **Consumer Wallet**). If the two differ, follow this guide and report the difference.

| # | Section | # | Section |
|---|---------|---|---------|
| 1 | [Basics](#1-basics) | 10 | [Gift codes](#10-gift-codes) |
| 2 | [When to show each feature](#2-when-to-show-each-feature) | 11 | [Cancellation and refunds](#11-cancellation-and-refunds) |
| 3 | [Wallet balance](#3-wallet-balance) | 12 | [Loyalty points to wallet](#12-loyalty-points-to-wallet) |
| 4 | [Transaction history](#4-transaction-history) | 13 | [Error handling](#13-error-handling) |
| 5 | [Permanent and expiring credit](#5-permanent-and-expiring-credit) | 14 | [English and Hebrew UI](#14-english-and-hebrew-ui) |
| 6 | [Card top-up](#6-card-top-up) | 15 | [Implementation checklist](#15-implementation-checklist) |
| 7 | [Apple Pay and Google Pay top-up](#7-apple-pay-and-google-pay-top-up) | 16 | [Test scenarios](#16-test-scenarios) |
| 8 | [Payment status polling](#8-payment-status-polling) | 17 | [Backend regression test](#17-backend-regression-test) |
| 9 | [Wallet checkout](#9-wallet-checkout) | 18 | [Wallet credit notifications](#18-wallet-credit-notifications) |

---

## 1. Basics

**Base URL:** `https://<host>/api`, for example `https://backend-dev.gizra.app/api`. All paths below are relative to it.

### Headers

| Header | When |
|--------|------|
| `Authorization: Bearer <customer JWT>` | Every endpoint here except `GET /consumer/config` |
| `Content-Type: application/json` | Every request with a body |
| `Idempotency-Key: <uuid>` | `POST /consumer/wallet/native-top-up/pay` only (max 128 characters) |

The wallet is for **registered customers only**. A guest token gets **401**.

### Endpoints

| Purpose | Method | Path |
|---------|--------|------|
| Feature flags | GET | `/consumer/config` |
| Balance and points | GET | `/consumer/info` |
| History | GET | `/consumer/wallet/transactions` |
| Top-up bonus offers | GET | `/consumer/wallet/bonuses` |
| Start card top-up | POST | `/consumer/wallet/add-fund` |
| Start Apple Pay / Google Pay top-up | POST | `/consumer/wallet/native-top-up` |
| Charge Apple Pay / Google Pay top-up | POST | `/consumer/wallet/native-top-up/pay` |
| Payment status | GET | `/consumer/order/payment-status` |
| Redeem gift code | POST | `/consumer/wallet/gift-codes/redeem` |
| Order total | POST | `/consumer/order/quote` |
| Place order | POST | `/consumer/order/place` |
| Cancel order | PUT | `/consumer/order/cancel` |
| Convert loyalty points | POST | `/consumer/loyalty-point/transfer` |
| Loyalty history | GET | `/consumer/loyalty-point/transactions` |

### Rules that apply everywhere

1. **A 2xx response is not always a success.** The backend uses **202** (payment not settled yet) and **203** (insufficient balance or points) with `"status": false`. Dio and `http` treat both as success, so always check `status` in the body.
2. **Never charge again while a payment is uncertain.** After a timeout, 202 or `unresolved`, poll the status (section 8).
3. **The server owns the balance.** Never add or subtract locally. Fetch it again after every wallet action.
4. **Ids are strings.** Amounts are JSON numbers in ₪ (ILS) and may arrive as `int` or `double`, so parse with `(json['x'] as num).toDouble()`.
5. **Dates are ISO 8601 in UTC.** Convert to local time for display.

---

## 2. When to show each feature

```http
GET /consumer/config
```

Fields used by the wallet (excerpt):

```json
{
  "customer_wallet_status": 1,
  "add_fund_status": 1,
  "digital_payment_info": { "digital_payment": true },
  "loyalty_point_status": 1,
  "loyalty_point_exchange_rate": 10,
  "minimum_point_to_transfer": 100
}
```

Do not use `/consumer/config/bootstrap` for wallet flags.

| Feature | Show when |
|---------|-----------|
| Wallet screen, balance, history, gift codes | Registered customer **and** `customer_wallet_status == 1` |
| Card top-up | The above, **and** `add_fund_status == 1`, **and** `digital_payment_info.digital_payment == true` |
| Apple Pay / Google Pay top-up | Same as card top-up, **and** the device supports it. There is no config flag for it: if starting returns **403** `Apple Pay and Google Pay top-up is not enabled on this server`, hide the button and keep card top-up |
| Wallet at checkout | Registered customer **and** `customer_wallet_status == 1` |
| Loyalty transfer | `customer_wallet_status == 1` **and** `loyalty_point_status == 1` |

---

## 3. Wallet balance

```http
GET /consumer/info
Authorization: Bearer <token>
```

**200** (excerpt)

```json
{
  "status": true,
  "msg": "Success",
  "data": {
    "id": "149",
    "wallet_balance": 35.5,
    "loyalty_point": 120
  }
}
```

`wallet_balance` is the one balance to show. It includes top-ups, gift codes, promotional credit, refunds, referral rewards and converted points.

**Refresh it:**

- when the wallet or checkout screen opens, on pull-to-refresh, and when the app returns to the foreground
- when a `wallet_credit` notification is received or tapped ([section 18](#18-wallet-credit-notifications))
- after a top-up, gift code, wallet order, cancellation or loyalty transfer
- when an order changes to `canceled`

---

## 4. Transaction history

```http
GET /consumer/wallet/transactions?limit=20&offset=1&type=order
Authorization: Bearer <token>
```

| Query | Rules |
|-------|-------|
| `limit` | 1 to 50, default 10 |
| `offset` | **Page number**, starting at 1. Default 1. It is not a row offset |
| `type` | Optional filter, case-sensitive |

| `type` | Returns |
|--------|---------|
| *(omitted)* | Everything |
| `order` | Order payments, refunds and expired credit |
| `add_fund` | Top-ups |
| `gift_code` | Gift codes |
| `loyalty_point` | Converted points |
| `referrer` | Referral rewards |
| `CashBack` | Cashback |

Credits and adjustments made by Gizra (`add_fund_by_admin`, `promotional_credit`, `debit_by_admin`) have no filter and appear only when `type` is omitted.

**200**, newest first

```json
{
  "status": true,
  "total_size": 2,
  "limit": 20,
  "offset": 1,
  "data": [
    {
      "id": "101",
      "user_id": "149",
      "transaction_id": "b2c3d4e5-e89b-42d3-a456-426614174001",
      "credit": 0,
      "debit": 42,
      "admin_bonus": 0,
      "balance": 13,
      "transaction_type": "order_place",
      "reference": "100636",
      "created_at": "2026-12-20T11:00:00.000Z",
      "updated_at": "2026-12-20T11:00:00.000Z"
    },
    {
      "id": "100",
      "user_id": "149",
      "transaction_id": "a1b2c3d4-e89b-42d3-a456-426614174000",
      "credit": 50,
      "debit": 0,
      "admin_bonus": 5,
      "balance": 55,
      "transaction_type": "add_fund",
      "reference": "812",
      "created_at": "2026-12-20T10:00:00.000Z",
      "updated_at": "2026-12-20T10:00:00.000Z"
    }
  ]
}
```

There is another page while `offset * limit < total_size`.

### Showing a row

- **Amount:** if `debit > 0`, show `−₪debit`. Otherwise show `+₪(credit + admin_bonus)`. The bonus is **not** included in `credit`. When `admin_bonus > 0`, add the line "Includes ₪X bonus".
- **`balance`** is the balance after that row.
- **Title:** use the labels in [section 14](#14-english-and-hebrew-ui), with a generic label for any unknown type.
- **`reference`** may be `null`. Show it only for these types:

| `transaction_type` | `reference` |
|--------------------|-------------|
| `order_place`, `order_refund` | Order id. Link to the order |
| `gift_code` | The gift code |
| All others | Internal value. Do not show it |

**Errors:** 401 not logged in or guest, 403 invalid query, 500 server error (offer retry).

---

## 5. Permanent and expiring credit

| Credit | Expires? |
|--------|----------|
| Top-ups and top-up bonuses | No |
| Converted loyalty points | No |
| Gift codes | Depends on the code. See `credit_expires_at` in the redeem response |
| Promotional credit from Gizra | May expire |
| Refunds | Each part keeps the expiry it had before the order |

- The credit that expires first is spent first. The server does this, so the app sends nothing.
- Expired credit is removed automatically, normally within about a minute, and appears in history as a `credit_expired` debit.
- Just after an expiry, `wallet_balance` can briefly include credit that can no longer be spent. Checkout then returns **203**, so always handle it.
- No endpoint lists expiry dates per credit. Show an expiry date **only** on the gift code success screen. Do not calculate an "expiring soon" amount.

---

## 6. Card top-up

### Bonus offers (optional)

```http
GET /consumer/wallet/bonuses
Authorization: Bearer <token>
```

```json
{
  "status": true,
  "data": [
    {
      "id": "1",
      "title": "Top-up bonus",
      "description": "Get 10% extra",
      "bonus_type": "percentage",
      "bonus_amount": 10,
      "minimum_add_amount": 50,
      "maximum_bonus_amount": 20,
      "start_date": null,
      "end_date": null
    }
  ]
}
```

`bonus_type` is `percentage` or `amount`. `maximum_bonus_amount` caps percentage bonuses, and `0` means no cap. Bonuses do not add up: the server applies the single best one. Present any amount calculated in the app as an estimate.

### Step 1: start

```http
POST /consumer/wallet/add-fund
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "amount": 50,
  "payment_method": "hyper_pay",
  "callback": "gizra://wallet-result",
  "payment_platform": "app"
}
```

| Field | Required | Rules |
|-------|----------|-------|
| `amount` | Yes | 0.01 to 999999.99, at most 2 decimals. Extra decimals are rejected, not rounded |
| `callback` | Yes | The app's deep link |
| `payment_method` | No | Only `hyper_pay` (default) |
| `payment_platform` | No | `app` (default) or `web` |

**200**

```json
{
  "status": true,
  "redirect_link": "https://backend-dev.gizra.app/payment/hyperpay/pay?payment_id=0b0f3c1e-6a5b-4a0e-9d0a-2f6c1c1d9b77"
}
```

Save `payment_id` from `redirect_link` before opening it. It is the `payment_request_id` used for polling.

### Step 2: open the payment page

Open `redirect_link` in a WebView and intercept navigation to your callback:

```text
gizra://wallet-result?flag=success&&token=…
gizra://wallet-result?flag=pending&&token=…&&payment_request_id=…&&payment_status=pending
gizra://wallet-result?flag=fail&&token=…
```

Read only `flag`, for example with `Uri.parse(url).queryParameters['flag']` (the double `&&` is harmless). Ignore `token` and any `order_id`: for a top-up, that number is **not** an order.

| Result | App |
|--------|-----|
| `success` | Refresh balance and history, then show success |
| `pending` | Show "Verifying payment" and poll (section 8) |
| `fail` | Show the failure. A retry starts a **new** `add-fund` request |
| WebView closed with no result | The customer may have paid. Check the status (section 8) before offering another payment |

The deep link is only a hint. The server verifies the payment itself and credits each top-up once.

### Errors when starting

| HTTP | `msg` | App |
|------|-------|-----|
| 401 | Login required / not authorized | Go to login |
| 403 | `digital_payment_is_disable` | Top-up unavailable |
| 403 | `Customer wallet is disabled` | Hide the wallet, reload config |
| 403 | `Wallet top-up is disabled` | Hide top-up, reload config |
| 403 | Text about `"amount"` or `"callback"` | Show an amount error |
| 500 | Any | Nothing was charged. Offer retry |

---

## 7. Apple Pay and Google Pay top-up

No WebView. Start, show the native sheet, then send its token.

### Setup

**Google Pay (Android)**

| SDK parameter | Value |
|---------------|-------|
| Environment | `google_pay_environment` (`TEST` or `PRODUCTION`) |
| `tokenizationSpecification.type` | `PAYMENT_GATEWAY` |
| `gateway` | `gateway` (`hyp`) |
| `gatewayMerchantId` | `gateway_merchant_id` |
| `merchantInfo.merchantId` | `google_merchant_id` |
| `merchantInfo.merchantName` | `Gizra` |
| `allowedAuthMethods` | `allowed_auth_methods` |
| `allowedCardNetworks` | `allowed_card_networks` |
| `transactionInfo` | `totalPrice` = `amount` as a string with 2 decimals, `totalPriceStatus` = `FINAL`, `currencyCode` = `ILS`, `countryCode` = `IL` |

Take the values from the start response instead of hard-coding them. Register package `com.gizraapp.customer` and its SHA-256 in the Google Pay & Wallet Console.

**Apple Pay (iOS)**

- Add the Apple Pay capability and the Apple merchant id in Xcode. The merchant certificate must be set up with HYP.
- Use country `IL`, currency `ILS` and the exact `amount`.
- The backend does not return an Apple merchant id, so keep it in the app's configuration.

### Step 1: start (nothing is charged)

```http
POST /consumer/wallet/native-top-up
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "amount": 50 }
```

**200**

```json
{
  "status": true,
  "payment_request_id": "0b0f3c1e-6a5b-4a0e-9d0a-2f6c1c1d9b77",
  "amount": 50,
  "currency_code": "ILS",
  "native_wallet_config": {
    "gateway": "hyp",
    "gateway_merchant_id": "0010362018",
    "google_merchant_id": "BCR2DN…",
    "google_pay_environment": "TEST",
    "allowed_auth_methods": ["CRYPTOGRAM_3DS"],
    "allowed_card_networks": ["MASTERCARD", "VISA", "AMEX", "DISCOVER"]
  }
}
```

The amount rules and 403 messages match card top-up. There is one more 403, `Apple Pay and Google Pay top-up is not enabled on this server`, and 500 returns `Could not start the top-up`.

### Step 2: show the sheet

Show it for exactly the returned `amount` and `currency_code`. If the customer closes it, nothing was charged.

### Step 3: charge

Save `payment_request_id` on the device **before** this call, so polling can resume if the app is closed.

```http
POST /consumer/wallet/native-top-up/pay
Authorization: Bearer <token>
Idempotency-Key: 5d0c8a0e-3c0b-4c53-a0f5-0a4a3f2c9b11
Content-Type: application/json
```

Google Pay: send the whole PaymentData object as a JSON **string**.

```json
{
  "payment_request_id": "0b0f3c1e-6a5b-4a0e-9d0a-2f6c1c1d9b77",
  "wallet_type": "google_pay",
  "wallet_token": "{\"apiVersion\":2,\"apiVersionMinor\":0,\"paymentMethodData\":{\"type\":\"CARD\"}}"
}
```

Apple Pay: the string must contain `paymentData`.

```json
{
  "payment_request_id": "0b0f3c1e-6a5b-4a0e-9d0a-2f6c1c1d9b77",
  "wallet_type": "apple_pay",
  "wallet_token": "{\"paymentData\":{\"version\":\"EC_v1\",\"data\":\"…\",\"signature\":\"…\",\"header\":{}}}"
}
```

The tokens above are shortened. `wallet_token` must be 10 to 120,000 characters. Never log or store it.

If your plugin returns only the inner Apple token (`version`, `data`, `signature`, `header`), wrap it as `{"paymentData": …}`.

**200: credited**

```json
{
  "status": true,
  "msg": "Wallet topped up",
  "payment_request_id": "0b0f3c1e-6a5b-4a0e-9d0a-2f6c1c1d9b77",
  "payment_status": "confirmed"
}
```

**202: not settled yet**

```json
{
  "status": false,
  "msg": "Payment is being verified. Do not pay again; poll GET /consumer/order/payment-status.",
  "payment_request_id": "0b0f3c1e-6a5b-4a0e-9d0a-2f6c1c1d9b77",
  "payment_status": "unresolved"
}
```

**402: declined**

```json
{
  "status": false,
  "msg": "Wallet payment declined",
  "payment_request_id": "0b0f3c1e-6a5b-4a0e-9d0a-2f6c1c1d9b77",
  "payment_status": "failed"
}
```

| HTTP | Meaning | App |
|------|---------|-----|
| 200 | Credited | Refresh balance and history, show success |
| 202 | Unknown | Show "Verifying payment", poll, block new top-ups |
| 402 | Declined | Show declined. A retry starts again at step 1 |
| 400 | Invalid token, or the id is not a top-up | App bug. Log the message without the token, offer card top-up |
| 401 | Not logged in | Go to login |
| 403 | Disabled, invalid field, or another customer's payment | Show unavailable, reload config |
| 404 | Payment not found | Start again at step 1 |
| 409 | A charge is already running, or the token was already used | Poll. Do not charge again |
| Timeout, no connection, 5xx | Unknown | Poll. Do not charge again |

**Idempotency-Key:** create one UUID each time the customer approves the sheet. Reuse it only when resending that same request.

> **Order checkout differs.** Paying for an *order* with Apple Pay or Google Pay uses `POST /consumer/order/hyperpay/native-wallet`, which returns **409** with `payment_status: "unresolved"` where top-up returns 202. Handle it the same way: poll and never charge again. See [FLUTTER_HYP_NATIVE_WALLETS.md](./FLUTTER_HYP_NATIVE_WALLETS.md).

---

## 8. Payment status polling

```http
GET /consumer/order/payment-status?payment_request_id=0b0f3c1e-6a5b-4a0e-9d0a-2f6c1c1d9b77
Authorization: Bearer <token>
```

**200** (for top-ups, the order fields are `null`)

```json
{
  "status": true,
  "payment_request_id": "0b0f3c1e-6a5b-4a0e-9d0a-2f6c1c1d9b77",
  "payment_status": "confirmed",
  "order_id": null,
  "order_status": null,
  "order_payment_status": null,
  "dispatch_status": null,
  "message": "Wallet top-up confirmed."
}
```

| `payment_status` | Meaning for a top-up | App |
|------------------|----------------------|-----|
| `confirmed` | Credited | Stop, refresh balance, show success |
| `failed` | Declined, not charged (Apple Pay / Google Pay only) | Stop, allow a new top-up |
| `unresolved` | Being verified | Keep polling, block new top-ups |
| `awaiting_payment` | No confirmed payment yet | Keep polling, see below |
| `paid_processing` | Used for orders. Treat as pending | Keep polling |

**`awaiting_payment` is not a failure:**

- **Card:** declined card payments also stay `awaiting_payment`. They never become `failed` here, so rely on `flag=fail` from the deep link.
- **Apple Pay / Google Pay:** after a timeout, it can mean the charge request never arrived. While the token is still in memory, you may resend the **same** body with the **same** `Idempotency-Key`. Never open a new sheet for this.

**Errors:** 400 invalid id, 401 login required, 403 another customer's payment, 404 not found. On a network error or 5xx, keep polling.

### Polling schedule

Wait 2, 3, 5, 8, then 10 seconds between requests, for about 2 minutes. If it is still not settled:

1. Show "We're still verifying your payment" and let the customer leave the screen.
2. Keep the saved `payment_request_id`. Check it when the app starts, returns to the foreground, or the wallet opens.
3. Remove it only on `confirmed` or `failed`, or on `flag=fail` for card.
4. While the last status is `unresolved`, keep top-up disabled. If a **card** payment is still `awaiting_payment`, let the customer start a new one only after a warning that the earlier payment may still complete.

```dart
enum TopUpResult { confirmed, failed, pending }

Future<TopUpResult> pollTopUp(String paymentRequestId) async {
  const delays = [2, 3, 5, 8, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10];
  for (final seconds in delays) {
    await Future.delayed(Duration(seconds: seconds));
    try {
      final res = await dio.get(
        '/consumer/order/payment-status',
        queryParameters: {'payment_request_id': paymentRequestId},
      );
      switch (res.data['payment_status']) {
        case 'confirmed':
          return TopUpResult.confirmed;
        case 'failed':
          return TopUpResult.failed;
      }
    } on DioException catch (e) {
      final code = e.response?.statusCode;
      // Retrying cannot fix these. Everything else is temporary.
      if (code != null && code >= 400 && code < 500 && code != 429) rethrow;
    }
  }
  return TopUpResult.pending; // Not a failure. Keep the saved id.
}
```

```dart
Future<TopUpResult> payNativeTopUp({
  required String paymentRequestId,
  required String walletType, // 'apple_pay' or 'google_pay'
  required String walletToken, // JSON string
  required String idempotencyKey,
}) async {
  await pendingTopUps.save(paymentRequestId); // before charging
  Response? res;
  try {
    res = await dio.post(
      '/consumer/wallet/native-top-up/pay',
      data: {
        'payment_request_id': paymentRequestId,
        'wallet_type': walletType,
        'wallet_token': walletToken,
      },
      options: Options(
        headers: {'Idempotency-Key': idempotencyKey},
        validateStatus: (_) => true,
      ),
    );
  } on DioException {
    // Timeout or no connection: the card may have been charged.
  }

  final code = res?.statusCode;
  if (const [400, 401, 403, 404].contains(code)) {
    await pendingTopUps.remove(paymentRequestId); // this request charged nothing
    throw WalletApiException(code!, res!.data['msg'] as String?);
  }

  final TopUpResult result;
  if (code == 200) {
    result = TopUpResult.confirmed;
  } else if (code == 402) {
    result = TopUpResult.failed;
  } else {
    result = await pollTopUp(paymentRequestId); // 202, 409, 5xx, timeout
  }
  if (result != TopUpResult.pending) {
    await pendingTopUps.remove(paymentRequestId);
  }
  return result;
}
```

`dio`, `pendingTopUps` (local storage) and `WalletApiException` are the app's own classes.

---

## 9. Wallet checkout

The wallet must cover the **whole** order. If the balance is too low, the customer tops up first or uses another payment method.

### Step 1: get the total

`POST /consumer/order/quote` with the same body you will send to `place`.

**200** (excerpt)

```json
{
  "status": true,
  "total_ammount": 42,
  "pricing_breakdown": {
    "subtotal": 38,
    "total_tax_amount": 2,
    "delivery_charge": 2,
    "additional_charge": 0,
    "extra_packaging_amount": 0,
    "dm_tips": 0,
    "order_amount": 42
  }
}
```

`total_ammount` really is spelled that way. You can use `pricing_breakdown.order_amount` instead.

Quote again whenever the cart, address, coupon, tip or order type changes. Enable **Wallet** only when `wallet_balance >= order_amount`. Otherwise show the shortfall and an **Add money** button.

### Step 2: place the order

```http
POST /consumer/order/place
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "restaurant_id": 3,
  "payment_method": "wallet",
  "order_type": "delivery",
  "distance": 1.2,
  "delivery_address_id": 55,
  "order_note": ""
}
```

For takeaway, send `"order_type": "take_away"` without the address fields. `distance` is required for delivery. The other checkout fields (coupon, tip, schedule, items) are the same as for other payment methods. Do not send `payment_request_id`.

**201: placed and paid**

```json
{
  "status": true,
  "msg": "Order placed successfully",
  "message": "Order placed successfully",
  "order_id": "100636",
  "total_ammount": 42,
  "pricing_breakdown": { "subtotal": 38, "order_amount": 42 },
  "data": {
    "id": "100636",
    "user_id": "149",
    "restaurant_id": "3",
    "order_amount": 42,
    "delivery_charge": 2,
    "total_tax_amount": 2,
    "additional_charge": 0,
    "dm_tips": 0,
    "payment_status": "paid",
    "order_status": "pending",
    "payment_method": "wallet",
    "order_type": "delivery",
    "scheduled": false,
    "schedule_at": null,
    "created_at": "2026-12-20T11:00:00.000Z"
  }
}
```

There is no payment step and nothing to poll. Clear the cart, refresh the balance and open the order.

**203: balance too low** (no order, nothing deducted)

```json
{
  "status": false,
  "msg": "Insufficient wallet balance",
  "code": "order_amount"
}
```

| HTTP | `msg` | App |
|------|-------|-----|
| 203 | `Insufficient wallet balance` | Refresh balance, show the shortfall, offer top-up |
| 400 | Validation text | Fix the request |
| 401 | `Login required to pay with wallet` | Guest. Go to login |
| 403 | `Wallet payment is disabled` | Hide Wallet, reload config |
| Other 4xx | Restaurant, item, address or coupon problem | Same handling as other payment methods |

### Timeouts when placing

`place` has no idempotency key, so resending it can create a second paid order. After a timeout or 5xx:

1. Disable the button and show "Checking your order".
2. Load `GET /consumer/wallet/transactions?type=order&limit=5`.
3. A new `order_place` row for this total means the order exists. Open the order in `reference`.
4. If there is none, wait a few seconds and check once more before letting the customer try again.

---

## 10. Gift codes

```http
POST /consumer/wallet/gift-codes/redeem
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "code": "GIFT-7K2M9QXA" }
```

At most 32 characters. The server trims spaces and ignores letter case. Each customer can redeem a code once.

**200**

```json
{
  "status": true,
  "msg": "Gift code redeemed",
  "data": {
    "amount": 10,
    "credit_expires_at": "2027-01-25T10:00:00.000Z",
    "wallet_balance": 35.5,
    "transaction_id": "a1b2c3d4-e89b-42d3-a456-426614174000"
  }
}
```

`credit_expires_at` is `null` for permanent credit. Otherwise show the date: "Use by 25 Jan 2027".

**Errors** include a `code`. Choose the text by `code`, not by `msg`:

```json
{ "status": false, "code": "code_expired", "msg": "This gift code has expired" }
```

| HTTP | `code` | Meaning |
|------|--------|---------|
| 404 | `invalid_code` | Unknown or disabled code |
| 409 | `already_redeemed` | This customer already used it |
| 409 | `usage_limit_reached` | All uses are taken |
| 403 | `code_expired` | The code has expired |
| 403 | `not_eligible` | Not available for this customer or area |
| 403 | `wallet_disabled` | The wallet is off |
| 429 | `too_many_attempts` | 10 invalid codes within 10 minutes |
| 403 | *(none)* | Empty or too long |
| 401 | *(none)* | Guest or not logged in |
| 400, 500 | *(none)* | Could not redeem. Offer retry |

**After a timeout**, send the same code again. It cannot be credited twice. If the retry returns `already_redeemed`, the first request worked: refresh the balance and show success.

---

## 11. Cancellation and refunds

```http
PUT /consumer/order/cancel
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "order_id": "100636", "reason": "Changed my mind" }
```

`reason` is required, at most 255 characters. Customers can cancel only until the restaurant confirms the order.

**200**

```json
{
  "status": true,
  "msg": "Order canceled successfully and refunded to wallet",
  "message": "Order canceled successfully and refunded to wallet"
}
```

| `msg` | Meaning |
|-------|---------|
| `Order canceled successfully and refunded to wallet` | The wallet payment was returned |
| `Order canceled successfully and for refund amount contact admin` | Paid, but not refunded automatically. Show how to contact support |
| `Order canceled successfully` | Nothing to refund |

| HTTP | Meaning | App |
|------|---------|-----|
| 400 | Invalid `order_id` or missing `reason` | Fix the input |
| 403 | `You cannot cancel after the order is confirmed` | Reload the order, hide Cancel |
| 404 | Order not found | Reload the list |
| 409 | The order changed at the same moment | Reload the order, then let the customer decide |

### Refund rules

- Only money paid **from the wallet** goes back to the wallet. Card payments are not credited to it.
- Each order is refunded once, so repeating the cancel request is safe.
- The same refund is made when the restaurant, the driver or Gizra cancels. Refresh the balance whenever an order becomes `canceled`.
- Automatic refunds can be turned off on the server, and config does not expose that. Do not promise a refund before cancelling. Use the response message.
- Refunded credit keeps its original expiry. If it has expired since, history shows `order_refund` followed by `credit_expired`.

---

## 12. Loyalty points to wallet

```http
POST /consumer/loyalty-point/transfer
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "point": 100,
  "idempotency_key": "6f1c2a7e-9f0e-4c39-8d0b-0b8f4f6f2a10"
}
```

| Field | Rules |
|-------|-------|
| `point` | Required whole number, at least 1 |
| `idempotency_key` | Max 100 characters. Optional for the API, but **always send it**. This one goes in the body, not a header |
| `reference` | Optional note, max 191 characters. Not needed |

Create one key per transfer and reuse it when retrying that transfer. Without it, a retry converts the points again.

**200**

```json
{
  "status": true,
  "msg": "Point to wallet transfer successfully",
  "message": "Point to wallet transfer successfully"
}
```

**Preview:** credit = `floor(point / loyalty_point_exchange_rate)` in whole ₪. All submitted points are deducted, including any remainder. At a rate of 10, 105 points give ₪10, so suggest multiples of the rate.

**Minimum:** the customer's points **balance** must be at least `minimum_point_to_transfer`.

| HTTP | `msg` | App |
|------|-------|-----|
| 203 | `Insufficient point` | Not enough points, or below the minimum |
| 203 | `Not enough points to convert to wallet balance` | Too few points for ₪1 |
| 203 | `Loyalty points are disabled` | Hide the feature, reload config |
| 203 | Other text | Could not convert. Retry with the same key |
| 403 | `Customer wallet is disabled` or validation text | Reload config or fix the input |
| 409 | Key already used for a different `point` | Create a new key |

After success, refresh both `wallet_balance` and `loyalty_point`.

### Loyalty history

`GET /consumer/loyalty-point/transactions?limit=20&offset=1` uses the same paging and row fields as wallet history, but has no `admin_bonus`, and the amounts are **points**, not ₪. A conversion has the type `point_to_wallet`.

---

## 13. Error handling

Standard error body:

```json
{ "status": false, "msg": "Customer wallet is disabled" }
```

Gift code errors and some order errors add `code`. Some loyalty errors add `errors: [{ "code", "message" }]`. `msg` is always in English and sometimes technical, so show your own translated text.

| HTTP | Meaning | Default handling |
|------|---------|------------------|
| 200, 201 | Success | Continue |
| 202 | Payment not settled | Poll |
| **203** | **Business failure with `status: false`** | Insufficient balance or points |
| 400 | Invalid request | Fix the input |
| 401 | Not logged in, expired token, or guest | Go to login |
| 402 | Payment declined | Allow a new payment |
| 403 | Disabled, not allowed, **or invalid input on wallet and loyalty routes** | Reload config or show a field error |
| 404 | Not found | Reload |
| 409 | Conflict | Depends on the endpoint. For payments, poll |
| 429 | Too many gift code attempts | Wait 10 minutes |
| 500, 503 | Server problem | Retry reads. For payments and orders, check the result first |

```dart
/// Use for every wallet call except native-top-up/pay (section 8).
Map<String, dynamic> requireSuccess(Response res) {
  final body = res.data as Map<String, dynamic>;
  if (body['status'] == true) return body;
  throw WalletApiException(
    res.statusCode ?? 0,
    body['msg'] as String?,
    code: body['code'] as String?,
  );
}
```

### Is it safe to retry after a timeout?

| Request | Safe? |
|---------|-------|
| Any GET | Yes |
| `wallet/add-fund`, `wallet/native-top-up` | Yes. They charge nothing |
| `wallet/native-top-up/pay` | Poll first. Resend only the same body with the same key |
| `gift-codes/redeem` | Yes, with the same code |
| `loyalty-point/transfer` | Yes, with the same `idempotency_key` |
| `order/cancel` | Yes |
| `order/place` | **No.** Check history first (section 9) |

---

## 14. English and Hebrew UI

### Requirements

- Translate everything in the app. Never show the server's `msg` to the customer.
- Use RTL layout for Hebrew. Mirror back arrows and chevrons, but not card or payment brand logos.
- Format amounts with `intl` (`he_IL` or `en_IL`, symbol `₪`) and 2 decimals.
- Keep amounts, signs, gift codes and order numbers left-to-right inside Hebrew text, using `Directionality` or `Bidi`. Otherwise `−₪42.00` can display with the sign on the wrong side.
- Show `+` and `−` as well as colour, so meaning does not depend on colour alone.
- Format dates for the current locale and in local time.
- Use the official Apple Pay and Google Pay buttons, which have their own localised versions.
- The amount field uses a decimal keyboard and allows 2 decimals. Send a JSON number with a dot, even if the keyboard types a comma.
- The gift code field is left-to-right, upper case, with autocorrect off.

### Transaction labels

| `transaction_type` | Sign | English | Hebrew |
|--------------------|------|---------|--------|
| `add_fund` | + | Added funds | טעינת יתרה |
| `add_fund_by_admin` | + | Credit from Gizra | זיכוי מהמערכת |
| `promotional_credit` | + | Promotional credit | זיכוי פרומו |
| `gift_code` | + | Gift code | קוד מתנה |
| `order_refund` | + | Order refund | החזר להזמנה |
| `loyalty_point` | + | Loyalty points converted | המרת נקודות ליתרה |
| `referrer` | + | Earned by referral | רווח מהפניה |
| `CashBack` | + | Cashback | קאשבק |
| `order_place` | − | Order payment | תשלום הזמנה |
| `debit_by_admin` | − | Balance adjustment by Gizra | התאמת יתרה על ידי המערכת |
| `credit_expired` | − | Credit expired | פקיעת זיכוי |
| *(any other)* | from `credit` / `debit` | Wallet transaction | פעולה בארנק |

### Screens and buttons

| Use | English | Hebrew |
|-----|---------|--------|
| Title | Wallet | ארנק |
| Balance | Available balance | יתרה זמינה |
| Top-up button | Add money | טעינת יתרה |
| Amount field | Amount | סכום |
| Card | Credit card | כרטיס אשראי |
| History | Transaction history | היסטוריית פעולות |
| Empty history | No transactions yet | אין עדיין פעולות |
| Bonus line | Includes {amount} bonus | כולל בונוס של {amount} |
| Filters | All / Orders / Top-ups / Gift codes / Points / Referrals / Cashback | הכול / הזמנות / טעינות / קודי מתנה / נקודות / הפניות / קאשבק |
| Checkout option | Pay with wallet | תשלום מהארנק |
| Shortfall | You need {amount} more | חסרים לך {amount} |
| Gift code field | Enter gift code | הזנת קוד מתנה |
| Gift code button | Redeem | מימוש |
| Convert points | Convert points to balance | המרת נקודות ליתרה |
| Retry | Try again | ניסיון חוזר |

### Success and pending messages

| Use | English | Hebrew |
|-----|---------|--------|
| Top-up done | Your wallet was topped up | היתרה נטענה בהצלחה |
| Verifying | Verifying your payment. Please don't pay again. | התשלום בבדיקה. נא לא לשלם שוב. |
| Still verifying | We're still verifying your payment. Your balance will update once it's confirmed. | התשלום עדיין בבדיקה. היתרה תתעדכן לאחר האישור. |
| Earlier payment warning | An earlier payment may still go through. Start a new one? | ייתכן שתשלום קודם עדיין יושלם. להתחיל תשלום חדש? |
| Order paid | Order placed and paid from your wallet | ההזמנה בוצעה ושולמה מהארנק |
| Checking order | Checking your order… | בודקים את ההזמנה… |
| Gift added | {amount} was added to your wallet | {amount} נוספו לארנק |
| Credit with expiry | Use by {date} | לשימוש עד {date} |
| Permanent credit | This credit doesn't expire | הזיכוי ללא תאריך תפוגה |
| Cancelled, refunded | Order cancelled. The refund is in your wallet. | ההזמנה בוטלה. ההחזר נוסף לארנק. |
| Cancelled, contact support | Order cancelled. Contact support about your refund. | ההזמנה בוטלה. לקבלת החזר יש לפנות לתמיכה. |
| Cancelled | Order cancelled | ההזמנה בוטלה |
| Points converted | Points added to your wallet balance | הנקודות הומרו ליתרה בארנק |

### Error messages

| Case | English | Hebrew |
|------|---------|--------|
| Insufficient balance | Not enough wallet balance | אין מספיק יתרה בארנק |
| Declined (402) | Payment declined. You were not charged. | התשלום נדחה. לא בוצע חיוב. |
| Card failed (`flag=fail`) | Payment failed. Please try again. | התשלום נכשל. נא לנסות שוב. |
| Invalid amount | Enter a valid amount, up to 2 decimals | יש להזין סכום תקין, עד 2 ספרות אחרי הנקודה |
| Top-up unavailable | Adding money is unavailable right now | טעינת יתרה אינה זמינה כרגע |
| Wallet off | Wallet is unavailable right now | הארנק אינו זמין כרגע |
| Login required | Log in to use your wallet | יש להתחבר כדי להשתמש בארנק |
| `invalid_code` | This code isn't valid | הקוד אינו תקין |
| `already_redeemed` | You already used this code | כבר מימשת את הקוד הזה |
| `usage_limit_reached` | This code has been fully used | הקוד נוצל במלואו |
| `code_expired` | This code has expired | תוקף הקוד פג |
| `not_eligible` | This code isn't available for your account | הקוד אינו זמין לחשבון שלך |
| `too_many_attempts` | Too many attempts. Try again in 10 minutes. | יותר מדי ניסיונות. נא לנסות שוב בעוד 10 דקות. |
| Not enough points | Not enough points | אין מספיק נקודות |
| Cancel too late | This order can no longer be cancelled | לא ניתן עוד לבטל את ההזמנה |
| Order changed (409) | The order was updated. Please check it again. | ההזמנה עודכנה. נא לבדוק אותה שוב. |
| Network | Connection problem. Please try again. | בעיית חיבור. נא לנסות שוב. |
| Other | Something went wrong. Please try again. | משהו השתבש. נא לנסות שוב. |

Do not use the last two for a top-up charge or `order/place`. Show the verifying or checking message instead.

---

## 15. Implementation checklist

**Foundation**

- [ ] Every call checks `status` in the body, including 202 and 203
- [ ] Amounts parsed as `num`, ids as `String`
- [ ] Features shown according to section 2, and hidden for guests
- [ ] Config reloaded after a "disabled" 403

**Balance and history**

- [ ] Balance from `/consumer/info`, refreshed at every point in section 3
- [ ] Paging uses page numbers starting at 1
- [ ] Filters, empty state, loading, error and pull-to-refresh
- [ ] Top-up rows show `credit + admin_bonus`
- [ ] Unknown transaction types use the generic label
- [ ] Only order ids and gift codes are shown from `reference`

**Card top-up**

- [ ] Amount validated: positive, at most 2 decimals, within the maximum
- [ ] `payment_id` saved before the WebView opens
- [ ] `success`, `pending`, `fail` and a closed WebView all handled
- [ ] `order_id` and `token` in the deep link ignored

**Apple Pay and Google Pay top-up**

- [ ] Shown only on supported devices, hidden after the "not enabled" 403
- [ ] SDK configured from `native_wallet_config`
- [ ] `payment_request_id` saved before charging
- [ ] Token sent as a JSON string, never logged or stored
- [ ] New `Idempotency-Key` for each approved sheet
- [ ] 200, 202, 402, 409, 5xx and timeouts handled as in section 7

**Pending payments**

- [ ] Polling with increasing delays, about 2 minutes
- [ ] Polling resumes after an app restart or return to the foreground
- [ ] New top-ups blocked while a payment is `unresolved`
- [ ] Pending is never shown as failed

**Checkout**

- [ ] Total comes from `quote`, not from the app
- [ ] Wallet enabled only when it covers the full total
- [ ] 203 shows the shortfall and Add money
- [ ] Button disabled while placing
- [ ] After a timeout, history is checked before any retry

**Gift codes, refunds and loyalty**

- [ ] Gift code messages chosen by `code`
- [ ] Expiry date shown when `credit_expires_at` is set
- [ ] Cancel result based on the response message
- [ ] Balance refreshed when anyone cancels the order
- [ ] Loyalty transfer always sends `idempotency_key`
- [ ] Points preview rounds down

**Language**

- [ ] All text from section 14 in English and Hebrew
- [ ] RTL checked on every wallet screen, including signs, amounts and codes

---

## 16. Test scenarios

Use the dev server and HYP test cards.

| Scenario | Expected |
|----------|----------|
| Guest opens the app | No wallet features |
| `customer_wallet_status` is 0 | No wallet features |
| `add_fund_status` is 0 | Balance and history visible, no top-up |
| Card top-up succeeds | Balance rises once, one `add_fund` row |
| Card WebView closed after paying | Status check finds the payment, no second charge |
| Apple Pay / Google Pay declined | Declined message, balance unchanged |
| Connection lost during the native charge | Polls and settles, no second charge |
| App closed during a pending payment | Resumes checking on restart |
| Top-up with a bonus | Row shows amount plus bonus |
| Order equal to the balance | Succeeds, balance becomes 0 |
| Order above the balance | Wallet disabled. A forced request returns 203 |
| Balance spent on another device before placing | 203 handled, no order |
| Gift code valid, repeated, expired, unknown | Correct message for each |
| 10 invalid gift codes, then one more | 429 message |
| Gift code with expiring credit | Date shown. Later a `credit_expired` row |
| Cancel a wallet order before confirmation | Refund message, one `order_refund` row |
| Restaurant cancels a wallet order | Balance refreshes with the refund |
| Loyalty transfer retried with the same key | Points deducted once |
| Every screen in Hebrew | RTL correct, amounts and signs readable |

---

## 17. Backend regression test

For backend developers only. Flutter needs nothing from this section.

```bash
npm run test:customer-wallet-top-up
npm run test:customer-wallet-reliability
npm run test:customer-wallet-admin
npm run test:customer-wallet-gift-native
```

They run only against a local database whose name contains `test`, use a fake HYP server and block all other network access. To prepare an empty PostgreSQL database, set `DATABASE_URL`, run `npx prisma db push --skip-generate`, then apply `prisma/migrations/*hyp*/migration.sql` and `20261207210000_whatsapp_incoming_order_notify/migration.sql` with `psql`.

---

## 18. Wallet credit notifications

Sent when Gizra adds money to a customer's wallet, whether for one customer or as part of a bulk
credit. Debits, top-ups, refunds and gift codes do not send this notification.

### Setup

- Register the FCM token after login and whenever it changes:
  `PUT /consumer/update-firebase-token` with `{ "cm_firebase_token": "..." }`.
- The text follows the customer's `current_language_key`. Send it when the app language changes:
  `PUT /consumer/update-profile` with `{ "current_language_key": "he" }` (`en`, `he` or `ar`).
  Missing or unknown values get English.

### Push payload

FCM `notification` (`title`, `body`) is already in the customer's language; show it as it is.
All `data` values are strings:

```json
{
  "type": "wallet_credit",
  "title": "Wallet credited",
  "description": "₪50.00 was added to your wallet. Valid until 31/01/2027.",
  "body": "₪50.00 was added to your wallet. Valid until 31/01/2027.",
  "wallet_transaction_id": "101",
  "amount": "50.00",
  "event_id": "wallet_credit:101",
  "body_loc_key": "wallet_credit",
  "sound": "notification.wav"
}
```

| Field | Notes |
|---|---|
| `type` | Route on this value |
| `wallet_transaction_id` | Equals `id` of the row in `GET /consumer/wallet/transactions` |
| `amount` | ₪, two decimals. For display only; never add it to the balance |
| `event_id` | Unique per credit. Ignore one already handled |

The second sentence appears only for promotional credit with an expiry date. The admin's reason is
never sent. Android channel `stackfood`, sound `notification.wav`.

| Language | Title | Body |
|---|---|---|
| `en` | Wallet credited | ₪50.00 was added to your wallet. |
| `he` | הארנק שלך זוכה | ₪50.00 נוספו לארנק שלך. |
| `ar` | تمت إضافة رصيد إلى محفظتك | تمت إضافة ₪50.00 إلى محفظتك. |

The push is skipped when the customer turned notifications off or has no token. The inbox entry is
saved either way. Delivery is not guaranteed and a failed push is not retried, so the refresh rules
in section 3 still apply.

### Inbox

`GET /consumer/notifications?limit=10&offset=1` (15 days by default). The entry has
`"source": "user_notification"` and `data` is a **JSON string** holding `type`, `title`,
`description`, `wallet_transaction_id`, `amount` and `event_id`. Decode it before routing. The text
stays in the language used when it was sent.

### Behaviour by app state

| State | Do |
|---|---|
| Foreground | Show an in-app notice. Refresh balance and history if the wallet or checkout is open, and mark the cached balance stale otherwise |
| Background, tapped | Open the wallet screen and refresh |
| Closed, tapped | Finish start-up and login, then open the wallet screen and refresh |
| Inbox item tapped | Open the wallet screen and refresh |

- Refresh means both `GET /consumer/info` and page 1 of `GET /consumer/wallet/transactions`.
- If the user is a guest or logged out, go to login first.
- If `customer_wallet_status` is not `1`, do not open the wallet screen; open the inbox instead.
- A notification can arrive after another account has logged in on the device. Always show the
  figures returned by the API for the signed-in user.

### Transaction history

- Show the new row at the top, with `+₪credit` and the label for its type:
  `add_fund_by_admin` (permanent) or `promotional_credit` (can expire).
- These types appear only when `type` is omitted, so open history with the "All" filter.
- Highlight the row whose `id` equals `wallet_transaction_id`. If it is not on page 1, show the
  list normally.
- For these rows do not show `reference`, which is internal.

### Checklist

- [ ] Token registered and language kept up to date
- [ ] `wallet_credit` handled in foreground, background and closed states, and from the inbox
- [ ] Balance and history refreshed; amount never added locally
- [ ] Repeated `event_id` ignored
- [ ] Hebrew and Arabic shown right to left
