# Flutter — Customer Personal Wallet

**Backend status:** Implemented (including Phase 2 credit buckets, expiry worker, idempotent ledger)  
**Flutter status:** Implement UI and checkout wiring from this document  
**Contract source:** `gizra_customer.openapi.json` (tag **Consumer Wallet**) — regenerate API clients after pulling latest OpenAPI.

**Related (not stored balance):**

- [FLUTTER_HYP_NATIVE_WALLETS.md](./FLUTTER_HYP_NATIVE_WALLETS.md) — Apple Pay / Google Pay via HyperPay at checkout  
- [FLUTTER_REFER_AND_EARN.md](./FLUTTER_REFER_AND_EARN.md) — referral credits (`transaction_type: referrer`)  
- [FRONTEND_CHECKOUT_AND_PAYMENT.md](./FRONTEND_CHECKOUT_AND_PAYMENT.md) — card/COD checkout overview

**Base URL:** `https://<host>/api` (example: `https://backend-dev.gizra.app/api`)

---

## 1. Product summary

Customers have one **wallet balance** (`users.wallet_balance`), exposed as `wallet_balance` on profile.

| Capability | Status | How |
|------------|--------|-----|
| Feature flag | **Live** | `GET /consumer/config` → `customer_wallet_status` |
| View balance | **Live** | `GET /consumer/info` (or `/consumer/profile`) |
| Transaction history | **Live** | `GET /consumer/wallet/transactions` |
| HyperPay top-up | **Live** | `POST /consumer/wallet/add-fund` |
| Full wallet checkout | **Live** | `POST /consumer/order/place` with `payment_method: "wallet"` |
| Cancel → wallet refund | **Live** | `PUT /consumer/order/cancel` (admin flags) |
| Expired promo removal | **Live (server)** | Ledger row `credit_expired`; no per-lot UI API |
| Loyalty → wallet | **Live** | `POST /consumer/loyalty-point/transfer` |
| Referral earnings | **Live** | Backend credits wallet after friend’s first **delivered** order |

There is **no separate referral balance**. Referral money is normal wallet money.

**Phase 2 (server-only detail):** Spendable balance uses credit buckets; promotional lots with `expires_at` are spent first and removed by a background job. The app still uses **`wallet_balance`** from profile for display and checkout gating; the server re-checks spendable balance on place-order.

---

## 2. Feature flags and gating

### Config endpoint

```http
GET /consumer/config
```

Same body as legacy `GET /config`. Prefer **`/consumer/config`** for new code. Do **not** use `/consumer/config/bootstrap` for wallet flags.

**Example (excerpt)**

```json
{
  "customer_wallet_status": 1,
  "add_fund_status": 1,
  "partial_payment_status": 0,
  "digital_payment_info": {
    "digital_payment": true,
    "plugin_payment_gateways": false,
    "default_payment_gateways": true
  },
  "loyalty_point_status": 0,
  "ref_earning_status": 1,
  "guest_checkout_status": 1
}
```

| Field | Type | Flutter use |
|-------|------|-------------|
| `customer_wallet_status` | `0` \| `1` | `1` = wallet enabled (maps to admin `wallet_status`) |
| `add_fund_status` | `0` \| `1` | `1` = show **Add money** (top-up). Balance/history can still show if wallet is on |
| `digital_payment_info.digital_payment` | boolean | Required for HyperPay top-up |
| `partial_payment_status` | `0` \| `1` | **Pending backend** — do not implement split wallet + card (see §10) |
| `loyalty_point_status` | `0` \| `1` | Optional loyalty transfer UI |
| `ref_earning_status` | `0` \| `1` | Refer & Earn entry (separate doc) |

**UI gating**

| Condition | Action |
|-----------|--------|
| `customer_wallet_status != 1` | Hide wallet menu, balance chip, pay-with-wallet, add-fund |
| Registered user only | Wallet routes return **401** for guest JWT (see §9) |
| `add_fund_status != 1` | Hide add-money CTA; still show balance + history if wallet on |
| `digital_payment_info.digital_payment == false` | Disable add-fund; show message if user taps top-up |

Wallet admin refund on cancel is controlled by **`wallet_add_refund`** (admin business setup). It is **not** exposed on `GET /consumer/config`. Infer outcome from the **cancel API message** (§8).

---

## 3. Balance

### Request

```http
GET /consumer/info
Authorization: Bearer <registered_customer_jwt>
```

Also: `GET /consumer/profile` (same handler).

### Response (excerpt)

```json
{
  "status": true,
  "msg": "Success",
  "data": {
    "id": "149",
    "f_name": "Mudassir",
    "l_name": "Ahmad",
    "phone": "+972501234567",
    "email": "user@example.com",
    "wallet_balance": 35.5,
    "loyalty_point": 120,
    "ref_code": "GIZRA-A1B2",
    "order_count": 2
  }
}
```

| Field | Notes |
|-------|--------|
| `wallet_balance` | `number` (₪). Authoritative for **display** and pre-checkout gating. Server excludes already-expired promotional credit from **spendable** balance at place-order. |

**Refresh balance after:** successful wallet checkout, add-fund return, cancel with wallet refund, loyalty transfer, opening wallet screen, pull-to-refresh, referral reward (friend delivered).

---

## 4. Transaction history and pagination

### Request

```http
GET /consumer/wallet/transactions?limit=20&offset=1&type=order
Authorization: Bearer <registered_customer_jwt>
```

| Query | Required | Contract |
|-------|----------|----------|
| `limit` | No | Integer **1–50**, default **10** |
| `offset` | No | **Page number** starting at **1** (not zero-based skip), default **1** |
| `type` | No | See filter table below |

**Pagination:** `skip = (offset - 1) * limit`. Next page: `offset + 1` while `offset * limit < total_size`.

### Filter `type` → `transaction_type` values

| `type` query | Includes `transaction_type` |
|--------------|----------------------------|
| *(omit)* | All types |
| `order` | `order_place`, `order_refund`, `partial_payment`, **`credit_expired`** |
| `add_fund` | `add_fund` |
| `loyalty_point` | `loyalty_point` |
| `referrer` | `referrer` |
| `CashBack` | `CashBack` |

Rows with `add_fund_by_admin` appear only when **no** `type` filter is applied (admin credits).

### Success response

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
      "transaction_id": "a1b2c3d4-e89b-12d3-a456-426614174000",
      "credit": 0,
      "debit": 2,
      "admin_bonus": 0,
      "balance": 10,
      "transaction_type": "credit_expired",
      "reference": "55",
      "created_at": "2026-12-20T12:00:00.000Z",
      "updated_at": "2026-12-20T12:00:00.000Z"
    },
    {
      "id": "100",
      "user_id": "149",
      "transaction_id": "b2c3d4e5-e89b-12d3-a456-426614174001",
      "credit": 0,
      "debit": 42,
      "admin_bonus": 0,
      "balance": 12,
      "transaction_type": "order_place",
      "reference": "100636",
      "created_at": "2026-12-20T11:00:00.000Z",
      "updated_at": "2026-12-20T11:00:00.000Z"
    }
  ]
}
```

### Row fields

| Field | UI hint |
|-------|---------|
| `credit` / `debit` | Show **+₪credit** (green) or **−₪debit** (red) |
| `admin_bonus` | On `add_fund`, optional subtitle if `> 0` (“includes ₪X bonus”) |
| `balance` | Running balance after this row (optional in list) |
| `reference` | Order id (`order_place` / `order_refund`), bucket id (`credit_expired`), wallet payment id (`add_fund`), phone (`referrer`), etc. |
| `transaction_type` | Use label table §5 |

### History errors

| HTTP | Typical `msg` | Cause |
|------|----------------|--------|
| **401** | `Unauthorized` / login required | Missing or invalid token; **guest JWT** on wallet routes |
| **403** | Joi validation message | Invalid `limit`, `offset`, or `type` |
| **500** | Server error | Retry |

---

## 5. Transaction labels (English and Hebrew)

| `transaction_type` | Direction | English | Hebrew |
|--------------------|-----------|---------|--------|
| `add_fund` | Credit (+) | Added funds | טעינת יתרה |
| `add_fund_by_admin` | Credit (+) | Credit from Gizra | זיכוי מהמערכת |
| `order_place` | Debit (−) | Order payment | תשלום הזמנה |
| `order_refund` | Credit (+) | Refund | החזר להזמנה |
| `partial_payment` | Debit (−) | Partial payment | תשלום חלקי |
| `loyalty_point` | Credit (+) | Loyalty points converted | המרת נקודות ליתרה |
| `referrer` | Credit (+) | Earned by referral | רווח מהפניה |
| `CashBack` | Credit (+) | Cashback | קאשבק |
| **`credit_expired`** | Debit (−) | Promotional credit expired | פקיעת זיכוי פרומו |

**`credit_expired`:** Show under **Orders** filter (`type=order`). No expiry date or bucket breakdown in API **today** (§10).

---

## 6. HyperPay wallet top-up

Creates `wallet_payments` + HyperPay session. On successful payment callback, server credits `add_fund` **once per wallet payment id** (idempotent).

### Bonuses (optional marketing UI)

```http
GET /consumer/wallet/bonuses
Authorization: Bearer <token>
```

**Response**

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

`bonus_type`: `percentage` | `amount`. Active rules only (status + date window).

### Start top-up

```http
POST /consumer/wallet/add-fund
Authorization: Bearer <token>
Content-Type: application/json
```

**Body**

```json
{
  "amount": 50,
  "payment_method": "hyper_pay",
  "callback": "gizra://wallet-result",
  "payment_platform": "app"
}
```

| Field | Required | Contract |
|-------|----------|----------|
| `amount` | Yes | Number, minimum **0.001** |
| `payment_method` | No | Only **`hyper_pay`** (default) |
| `callback` | Yes | Non-empty deep link after HyperPay |
| `payment_platform` | No | `app` (default) or `web` |

**Success (200)**

```json
{
  "status": true,
  "redirect_link": "https://backend-dev.gizra.app/payment/hyper-pay/wallet/..."
}
```

### Flutter flow

1. Open `redirect_link` in WebView / in-app browser.  
2. On deep link to `callback`, close WebView.  
3. `GET /consumer/info` → refresh `wallet_balance`.  
4. Optional: `GET /consumer/wallet/transactions?type=add_fund`.

### Add-fund errors

| HTTP | `msg` | UX |
|------|--------|-----|
| **403** | `digital_payment_is_disable` | Card top-up unavailable |
| **403** | `Customer wallet is disabled` | Wallet off globally |
| **403** | Joi message | Fix `amount` / `callback` |
| **401** | Guest / unauthorized | Force login |
| **500** | `Add fund failed` / generic | Retry |

Requires **`digital_payment`** business setting and **`customer_wallet_status`**.

---

## 7. Full wallet checkout

**Supported today:** pay **100%** of the server-calculated order total from wallet. No `payment_request_id` for wallet orders.

### Place order

```http
POST /consumer/order/place
Authorization: Bearer <registered_customer_jwt>
Content-Type: application/json
```

**Minimal wallet example (delivery)**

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

**Takeaway**

```json
{
  "restaurant_id": 3,
  "payment_method": "wallet",
  "order_type": "take_away",
  "distance": 0
}
```

`payment_method` allowed values: `cash_on_delivery` | `digital_payment` | `wallet` | `offline_payment`.

### Server behavior (wallet)

1. `customer_wallet_status` must be on → else **403** `Wallet payment is disabled`.  
2. Recomputes order total server-side (prefer **`POST /consumer/order/quote`** for UI totals).  
3. Compares **spendable** balance to total → **203** if insufficient (before and inside order transaction).  
4. Creates order with **`payment_status: "paid"`**.  
5. Debits wallet (`order_place`, `reference` = order id). Duplicate debit for same order id is prevented server-side.  
6. **Registered users only:** debit runs only when not guest; guests must not see wallet pay.

### Success (200) — shape matches other methods; wallet orders are paid

```json
{
  "status": true,
  "msg": "Order placed successfully",
  "message": "Order placed successfully",
  "order_id": "100636",
  "total_ammount": 42,
  "pricing_breakdown": {
    "subtotal": 38,
    "total_tax_amount": 2,
    "delivery_charge": 2,
    "order_amount": 42
  },
  "data": {
    "id": "100636",
    "payment_status": "paid",
    "payment_method": "wallet",
    "order_status": "pending",
    "order_amount": 42
  }
}
```

(Exact fields mirror existing place-order responses; always read `payment_status` from `data`.)

### Checkout algorithm (Flutter)

```
total = authoritative total from quote / breakdown (not food-only client guess)
balance = profile.wallet_balance
walletOn = config.customer_wallet_status == 1
loggedIn = registered JWT (not guest)

if !loggedIn || !walletOn:
  hide Wallet payment method

else if balance >= total:
  enable Wallet → placeOrder(payment_method: "wallet")

else:
  disable Wallet or show "Insufficient balance (₪balance)" + Add money

on placeOrder wallet:
  if HTTP 203 → show shortfall, offer top-up
  if HTTP 403 && msg contains wallet disabled → hide option
```

**Race / expiry:** Another order or promo expiry can change spendable balance after profile load. Always handle **203** even if UI previously enabled wallet.

### Wallet vs card vs COD

| Method | Flutter |
|--------|---------|
| **Wallet** | Single `POST /consumer/order/place`, `payment_method: "wallet"` |
| **Card** | Payment link / Hyp flow → place with `digital_payment` (see payment docs) |
| **COD** | `payment_method: "cash_on_delivery"` |

Do **not** confuse **stored wallet balance** with **HyperPay native wallet** (`POST /consumer/order/hyperpay/native-wallet`) — different product.

---

## 8. Cancellation refunds to wallet

### Request

```http
PUT /consumer/order/cancel
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "order_id": "100636",
  "reason": "Changed my mind"
}
```

Guests may cancel with `guest_id` in body per order APIs, but **wallet refund runs only for registered users** (`!isGuest`) when order was paid.

### Cancelable statuses

`pending`, `failed`, `canceled` (re-cancel idempotent messaging).  
**403** `You cannot cancel after the order is confirmed` for other statuses.

### Refund rules (paid orders, registered user)

Server refunds when **all** are true:

- `wallet_status` (customer wallet) ON  
- `wallet_add_refund` ON (admin)  
- `payment_status === 'paid'`  
- Refund amount &gt; 0 (from `order_payments` paid rows, else `order_amount`)

Credits **`order_refund`** once per order (idempotent). Phase 2 restores promotional **expiry/source** from original wallet debit when bucket data exists.

### Response examples

**No wallet refund path**

```json
{
  "status": true,
  "msg": "Order canceled successfully",
  "message": "Order canceled successfully"
}
```

**Refunded to wallet**

```json
{
  "status": true,
  "msg": "Order canceled successfully and refunded to wallet",
  "message": "Order canceled successfully and refunded to wallet"
}
```

**Paid order, refund not automatic**

```json
{
  "status": true,
  "msg": "Order canceled successfully and for refund amount contact admin",
  "message": "Order canceled successfully and for refund amount contact admin"
}
```

After wallet refund message: refresh `wallet_balance` and history (`type=order` → `order_refund`).

---

## 9. Guest restrictions

| Surface | Guest behavior |
|---------|----------------|
| `GET/POST /consumer/wallet/*` | **401** — `Login required — guest sessions cannot access this resource.` |
| Wallet balance on profile | Guest flows typically use guest checkout without wallet profile |
| Pay with wallet at checkout | **Do not show** wallet for guest checkout |
| `POST /consumer/order/place` + `wallet` | Guest must not use; server does not debit guest wallet (still avoid — order may mark paid incorrectly if misused) |

Require **registered** login for wallet home, top-up, and wallet payment.

---

## 10. Error handling (203 and 403)

### HTTP 203 — insufficient wallet balance (place order)

```json
{
  "status": false,
  "msg": "Insufficient wallet balance",
  "errors": [
    {
      "code": "order_amount",
      "message": "Insufficient wallet balance"
    }
  ]
}
```

Also used for some COD limit cases — branch on `payment_method` / `errors[].code`.

### HTTP 403 — wallet disabled (place order)

```json
{
  "status": false,
  "msg": "Wallet payment is disabled",
  "errors": [
    {
      "code": "payment_method",
      "message": "Wallet payment is disabled"
    }
  ]
}
```

(Exact `errors` array follows `PlaceOrderError` mapping in API.)

### Quick reference

| Context | HTTP | Typical `msg` |
|---------|------|----------------|
| Place order, low balance | **203** | `Insufficient wallet balance` |
| Place order, wallet off | **403** | `Wallet payment is disabled` |
| Add fund, digital off | **403** | `digital_payment_is_disable` |
| Add fund, wallet off | **403** | `Customer wallet is disabled` |
| Wallet APIs, guest | **401** | Login required (guest sessions) |
| Cancel too late | **403** | `You cannot cancel after the order is confirmed` |

---

## 11. Optional — loyalty points → wallet

When `loyalty_point_status == 1`:

```http
POST /consumer/loyalty-point/transfer
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "point": 100, "reference": "" }
```

**Success:** `msg` / `message`: `Point to wallet transfer successfully`  
Credits `loyalty_point` transaction type (non-expiring buckets server-side). Refresh profile + wallet history.

---

## 12. Pending / not implemented (do not build yet)

| Feature | Notes |
|---------|--------|
| **Gift code redemption** | No consumer API; not in Phase 2/3 scope of this doc |
| **Wallet + HyperPay split** | `partial_payment_status` may appear in config; **place-order does not apply** wallet partial payment. Do not send `partial_payment: true` for split pay |
| **Promotional credit expiry UI** | Server expires promo lots and writes `credit_expired`; **no API** for per-bucket `expires_at`, remaining promo breakdown, or “expiring soon” list. Use aggregate `wallet_balance` only |
| **Bulk zone top-ups / admin wallet UI** | Admin-only; no consumer impact |

When backend ships these, this doc and OpenAPI will be updated first.

---

## 13. API index

| Purpose | Method | Path |
|---------|--------|------|
| Config flags | GET | `/consumer/config` |
| Balance | GET | `/consumer/info` or `/consumer/profile` |
| History | GET | `/consumer/wallet/transactions` |
| Top-up bonuses | GET | `/consumer/wallet/bonuses` |
| Start top-up | POST | `/consumer/wallet/add-fund` |
| Quote (recommended) | POST | `/consumer/order/quote` |
| Pay with wallet | POST | `/consumer/order/place` |
| Cancel (+ refund) | PUT | `/consumer/order/cancel` |
| Loyalty → wallet | POST | `/consumer/loyalty-point/transfer` |

All paths prefixed with `/api` on the host.

---

## 14. Flutter implementation checklist

### Wallet module

- [ ] Gate UI on `customer_wallet_status == 1` and registered user  
- [ ] Wallet home: balance from `GET /consumer/info`  
- [ ] History list with `limit` / `offset` (page **1**-based)  
- [ ] Filters: `order`, `add_fund`, `referrer`, `loyalty_point`, `CashBack`  
- [ ] Labels EN + HE including **`credit_expired`** and `add_fund_by_admin`  
- [ ] Pull-to-refresh balance + history  
- [ ] Add-fund: gate on `add_fund_status` + `digital_payment`  
- [ ] Add-fund WebView + `callback` deep link + balance refresh  
- [ ] Optional bonuses carousel from `/consumer/wallet/bonuses`  
- [ ] Show `admin_bonus` on `add_fund` rows when &gt; 0  

### Checkout

- [ ] Wallet option only if registered, wallet on, and balance ≥ quote total  
- [ ] `POST /consumer/order/place` with `payment_method: "wallet"` only for full cover  
- [ ] Handle **203** insufficient balance (top-up CTA)  
- [ ] Handle **403** wallet disabled  
- [ ] After success: `payment_status` paid, refresh balance, clear cart  
- [ ] No `payment_request_id` on wallet orders  
- [ ] Guests: never show wallet pay  

### Codegen

- [ ] Regenerate from latest `gizra_customer.openapi.json`  
- [ ] Use `/api/consumer/...` routes  

---

## 15. QA / testing checklist

### Config and access

- [ ] `customer_wallet_status = 0` → no wallet UI; place with `wallet` → 403 disabled  
- [ ] Guest token → `/consumer/wallet/transactions` → 401  
- [ ] Registered user → wallet routes 200  

### Balance and history

- [ ] Profile `wallet_balance` matches latest history row `balance` after activity  
- [ ] Pagination: page 1 vs 2 with fixed `limit`  
- [ ] `type=order` includes `order_place`, `order_refund`, `credit_expired` when present  
- [ ] `type=referrer` only referral rows  
- [ ] Invalid `type` → 403  

### Top-up

- [ ] `add_fund_status = 0` → hide button (wallet on)  
- [ ] Digital payment off → 403 `digital_payment_is_disable`  
- [ ] Successful Hyp return → balance increases; `add_fund` in history  
- [ ] Repeat callback / double return → single credit (server idempotency)  

### Checkout

- [ ] Balance ≥ total → wallet order **paid**, balance decreased by order amount  
- [ ] Balance &lt; total → UI blocks; if forced API call → **203**  
- [ ] Concurrent two wallet orders → at most one succeeds if balance fits one order  
- [ ] Wallet disabled mid-session → 403 on place  

### Cancel / refund

- [ ] Cancel pending paid wallet order with admin refund on → message mentions wallet; `order_refund` credit  
- [ ] Second cancel / repeat refund → single refund (idempotent)  
- [ ] Refund off → alternate success message; balance unchanged  

### Expiry (staging / when promo lots exist)

- [ ] After server expiry job: `credit_expired` row; balance dropped; checkout no longer uses expired amount  

### Regression

- [ ] COD and card checkout still work  
- [ ] Referral credit still appears as `referrer`  
- [ ] Native Hyp wallet path unchanged (separate doc)  

---

## 16. Sample end-to-end (wallet pay)

```
1. GET  /consumer/config     → customer_wallet_status = 1, add_fund_status = 1
2. GET  /consumer/info       → wallet_balance = 50
3. POST /consumer/order/quote → order_amount = 42
4. Checkout selects Wallet
5. POST /consumer/order/place → payment_method: "wallet", …delivery fields…
6. 200 → payment_status paid, order_id returned
7. GET  /consumer/info       → wallet_balance ≈ 8
8. GET  /consumer/wallet/transactions?type=order → latest order_place debit 42
```

If step 5 returns **203** → show shortfall and `POST /consumer/wallet/add-fund`.

---

## 17. Verification notes (backend)

This document was aligned with:

- `src/controllers/consumer/Wallet.ts` — history, bonuses, add-fund  
- `src/utils/consumer/walletTransactions.ts` — `WALLET_TX_TYPE_FILTERS`, `formatWalletTransaction`  
- `src/schemas/consumer/Wallet.ts` — query/body validation  
- `src/controllers/consumer/placeOrderLogic.ts` — wallet pay, 203/403  
- `src/controllers/consumer/Order.ts` — cancel refund  
- `src/utils/config/appConfiguration.ts` — `customer_wallet_status`, `add_fund_status`  
- `gizra_customer.openapi.json` — **Consumer Wallet** schemas and examples  

**Doc revision:** 2026-12-20 (Phase 2).