# Flutter — Customer Wallet (full handoff)

**Status (backend / admin):** Done  
**Status (Flutter app):** Not done — implement UI + checkout wiring from this doc

**OpenAPI:** `gizra_customer.openapi.json`  
**Related:** [FLUTTER_REFER_AND_EARN.md](./FLUTTER_REFER_AND_EARN.md) (referral credits land in this same wallet)  
**Checkout overview:** [FRONTEND_CHECKOUT_AND_PAYMENT.md](./FRONTEND_CHECKOUT_AND_PAYMENT.md)

Base URL example: `https://backend-dev.gizra.app/api`  
All wallet endpoints require **Bearer** customer JWT (registered user, not guest).

---

## 1. Product summary

The customer has one **wallet balance** (`wallet_balance` on the user).

| Action | How |
|--------|-----|
| See balance | Profile API |
| See history | Wallet transactions API |
| Add money | Add-fund → HyperPay → balance increases |
| Spend | Checkout with `payment_method: "wallet"` (full order amount) |
| Earn from referral | Backend credits type `referrer` after friend’s first **delivered** order |

**There is no separate “referral balance”.** Referral money is normal wallet money.

Admin must enable:

- **Customer wallet** (`customer_wallet_status` / `wallet_status`) → show wallet UI + allow pay with wallet  
- **Digital payment** → required for add-fund  
- **Add fund** (optional admin toggle) → show top-up button if your product uses it  

---

## 2. Config — when to show wallet

```http
GET /consumer/config
```

(Same as `GET /config`. Do **not** use `/consumer/config/bootstrap` for wallet flags.)

| Field | Type | Flutter use |
|-------|------|-------------|
| `customer_wallet_status` | `0` \| `1` | `1` = show Wallet menu, balance, pay-with-wallet at checkout |
| `digital_payment` / digital payment info | bool / object | Needed for add-fund (card top-up) |
| `cash_on_delivery` | bool | Other checkout methods |
| `partial_payment_status` | `0` \| `1` | **See §6 — do not implement partial wallet pay yet** |
| `add_fund_status` | may be present | If `0`, hide “Add money” (still show balance/history) |
| `ref_earning_status` | `0` \| `1` | Refer & Earn entry (separate feature) |
| `loyalty_point_status` | `0` \| `1` | Optional: convert points → wallet |

If `customer_wallet_status != 1`:

- Hide wallet screens / checkout wallet option  
- Do not call place order with `payment_method: "wallet"` (API returns 403)

---

## 3. Screens to build

### A) Wallet home

Show when `customer_wallet_status == 1` and user is logged in.

| UI element | Data source |
|------------|-------------|
| Current balance (₪) | `GET /consumer/info` → `data.wallet_balance` |
| Transaction list | `GET /consumer/wallet/transactions` |
| Filter chips (optional) | `type` query: all / order / add_fund / referrer / loyalty_point / CashBack |
| Add money CTA | Opens add-fund flow (§5) |
| Empty state | “No transactions yet” |

**Label mapping for history rows**

| `transaction_type` | Suggested EN label | Suggested HE |
|--------------------|--------------------|--------------|
| `referrer` | Earned by Referral | רווח מהפניה |
| `add_fund` | Added funds | טעינת יתרה |
| `order_place` | Order payment | תשלום הזמנה |
| `order_refund` | Refund | החזר |
| `partial_payment` | Partial payment | תשלום חלקי |
| `loyalty_point` | Loyalty → wallet | נקודות ליתרה |
| `CashBack` | Cashback | קאשבק |

Display:

- Credits: `+₪{credit}` (green)  
- Debits: `-₪{debit}` (red)  
- Date from `created_at`  
- Running `balance` after tx (optional)

### B) Checkout — pay with wallet

On payment method step (logged-in only):

1. Load balance from profile (or cached from wallet screen).  
2. If `customer_wallet_status == 1` **and** `wallet_balance > 0`, show option **Wallet**.  
3. If `wallet_balance < orderTotal`, either:
   - **Disable** wallet option with subtitle “Insufficient balance (₪X)” + link to Add money, **or**
   - Allow tap → show dialog to add funds first.  
4. On confirm with Wallet selected → place order with `payment_method: "wallet"` (§6).

Guests cannot pay with wallet.

---

## 4. APIs — balance & history

### 4.1 Get balance (and profile)

```http
GET /consumer/info
Authorization: Bearer <token>
```

Also: `GET /consumer/profile` (same handler).

**Relevant fields**

```json
{
  "status": true,
  "msg": "Success",
  "data": {
    "id": "149",
    "f_name": "Mudassir",
    "l_name": "Ahmad",
    "phone": "+972...",
    "wallet_balance": 35.5,
    "loyalty_point": 0,
    "ref_code": "GIZRA-A1B2",
    "order_count": 2
  }
}
```

Refresh `wallet_balance` after:

- Successful wallet checkout  
- Successful add-fund return  
- Opening wallet screen  
- Referral reward (after friend’s order delivered — may need pull-to-refresh)

### 4.2 Transaction history

```http
GET /consumer/wallet/transactions?limit=20&offset=1&type=referrer
Authorization: Bearer <token>
```

| Query | Required | Notes |
|-------|----------|--------|
| `limit` | No | 1–50, default `10` |
| `offset` | No | Page number starting at **1**, default `1` |
| `type` | No | `order` \| `loyalty_point` \| `add_fund` \| `referrer` \| `CashBack` |

Omit `type` for all transactions.

**Success**

```json
{
  "status": true,
  "total_size": 3,
  "limit": 20,
  "offset": 1,
  "data": [
    {
      "id": "101",
      "user_id": "149",
      "transaction_id": "a1b2c3d4-...",
      "credit": 10,
      "debit": 0,
      "admin_bonus": 0,
      "balance": 45.5,
      "transaction_type": "referrer",
      "reference": "0501234567",
      "created_at": "2026-12-03T22:10:00.000Z",
      "updated_at": "2026-12-03T22:10:00.000Z"
    },
    {
      "id": "100",
      "user_id": "149",
      "transaction_id": "...",
      "credit": 0,
      "debit": 42.0,
      "admin_bonus": 0,
      "balance": 35.5,
      "transaction_type": "order_place",
      "reference": "100636",
      "created_at": "2026-12-03T21:00:00.000Z",
      "updated_at": "2026-12-03T21:00:00.000Z"
    }
  ]
}
```

`type=order` filters: `order_place`, `order_refund`, `partial_payment`.  
`type=referrer` filters: `referrer` only (Refer & Earn earnings).

### 4.3 Add-fund bonuses (optional UI)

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
      "description": "...",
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

Show as “Add ₪50+, get X bonus” if list non-empty.

---

## 5. Add money (top-up)

### Request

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

| Field | Required | Notes |
|-------|----------|--------|
| `amount` | Yes | Min `0.001` |
| `payment_method` | No | Only `hyper_pay` (default) |
| `callback` | Yes | App deep link after Hyp |
| `payment_platform` | No | `app` (default) or `web` |

### Success

```json
{
  "status": true,
  "redirect_link": "https://backend-dev.gizra.app/payment/..."
}
```

### Flutter steps

1. Open `redirect_link` in WebView / custom tabs.  
2. On deep link `gizra://wallet-result?...` close WebView.  
3. Re-fetch `GET /consumer/info` for new `wallet_balance`.  
4. Optionally refresh transactions (`type=add_fund`).

### Errors

| HTTP | `msg` (typical) | UX |
|------|-----------------|-----|
| 403 | `digital_payment_is_disable` | Card top-up unavailable |
| 403 | `Customer wallet is disabled` | Hide add-fund |
| 403 | validation | Fix amount / callback |

---

## 6. Pay with wallet while ordering (critical)

### Supported model (implement this)

**Full wallet payment only:** entire order total must be ≤ `wallet_balance`.

```http
POST /consumer/order/place
Authorization: Bearer <token>
Content-Type: application/json
```

Minimal idea (plus your normal checkout fields — address, cart, distance, etc.):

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

Or takeaway:

```json
{
  "restaurant_id": 3,
  "payment_method": "wallet",
  "order_type": "take_away",
  "distance": 0
}
```

`payment_method` allowed values: `cash_on_delivery` | `digital_payment` | `wallet` | `offline_payment`.

### What backend does on success

1. Validates wallet feature ON.  
2. Recomputes order total server-side.  
3. If `wallet_balance < orderAmount` → **HTTP 203** `"Insufficient wallet balance"`.  
4. Creates order with `payment_status: "paid"`.  
5. Debits wallet (`transaction_type: "order_place"`, `reference` = order id).  
6. Returns normal place-order success payload (same shape as COD, but paid).

### Flutter checkout algorithm

```
orderTotal = server-authoritative total you display at checkout
balance    = profile.wallet_balance

if customer_wallet_status != 1:
  hide Wallet option

else if balance >= orderTotal:
  enable Wallet → on confirm placeOrder(payment_method: "wallet")

else:
  disable Wallet OR prompt add-fund
  do NOT call placeOrder with wallet (will get 203)
```

After success:

1. Navigate to order success / tracking.  
2. Refresh `wallet_balance` (should drop by order amount).  
3. Clear cart as you already do for other payment methods.

### Errors specific to wallet place order

| HTTP | Message | UX |
|------|---------|-----|
| 403 | `Wallet payment is disabled` | Hide wallet; admin off |
| 203 | `Insufficient wallet balance` | Show balance vs total; offer add-fund |
| 400 / 403 | other place-order validation | Existing checkout error handling |

Typical error body:

```json
{
  "status": false,
  "msg": "Insufficient wallet balance",
  "errors": [{ "code": "order_amount", "message": "Insufficient wallet balance" }]
}
```

### Partial payment — do **not** rely on this yet

`partial_payment: true` exists on the place-order schema and config has `partial_payment_status`, but **place-order logic does not apply wallet partial payment today**.

For v1 Flutter wallet:

- ❌ Do not implement “use ₪10 wallet + pay rest by card/COD”  
- ✅ Only full `payment_method: "wallet"` when balance covers **100%** of the order  

If product later needs split pay, backend must implement it first; then update this doc.

### Wallet vs HyperPay (card) checkout

| Method | Flutter flow |
|--------|----------------|
| **Wallet** | One call: `POST /consumer/order/place` with `payment_method: "wallet"` |
| **Card** | `generate-payment-link` → Hyp → then place / complete with `digital_payment` (see payment docs) |
| **COD** | `POST /consumer/order/place` with `payment_method: "cash_on_delivery"` |

Do **not** send `payment_request_id` with wallet orders.

---

## 7. Optional — loyalty points → wallet

If `loyalty_point_status == 1`:

```http
POST /consumer/loyalty-point/transfer
Authorization: Bearer <token>
```

```json
{ "point": 100, "reference": "" }
```

```http
GET /consumer/loyalty-point/transactions?limit=10&offset=1
```

Success message: `Point to wallet transfer successfully`.  
Then refresh `wallet_balance` and `loyalty_point` from profile.

---

## 8. Referral ↔ wallet (for QA)

1. Referrer has `ref_code` on profile.  
2. Friend registers with that `ref_code`.  
3. Friend’s **first order is delivered**.  
4. Referrer gets credit `transaction_type: "referrer"`.  
5. Referrer opens wallet → sees “Earned by Referral” + higher balance.  
6. Referrer checkout → **Wallet** → order paid from balance.

Credit is **not** on signup. Details: [FLUTTER_REFER_AND_EARN.md](./FLUTTER_REFER_AND_EARN.md).

---

## 9. Admin checklist (for testers)

| Setting | Needed for |
|---------|------------|
| Customer wallet **ON** | Show + spend |
| Digital payment **ON** | Add-fund |
| Add fund **ON** (if used) | Top-up button |
| Referral program **ON** + reward > 0 | Referral credits |
| Friend discount optional | First-order discount for referee |

---

## 10. Flutter implementation checklist

### Wallet module
- [ ] Gate all wallet UI with `customer_wallet_status == 1`
- [ ] Wallet home: balance from `GET /consumer/info`
- [ ] History list + pagination (`offset` starts at 1)
- [ ] Filter `type=referrer` (label “Earned by Referral”)
- [ ] Pull-to-refresh balance + history
- [ ] Add-fund WebView + deep link + refresh balance
- [ ] Optional bonuses list

### Checkout
- [ ] Show **Wallet** payment option when enabled and logged in
- [ ] Compare `wallet_balance` vs order total before enabling
- [ ] Place order with `payment_method: "wallet"` only for full coverage
- [ ] Handle HTTP **203** insufficient balance
- [ ] Handle HTTP **403** wallet disabled
- [ ] After success, refresh balance; do not use partial_payment yet
- [ ] Guests: never show wallet pay

### Codegen / paths
- [ ] Use `/api/consumer/...` (not legacy `/api/v1/customer/...`)
- [ ] Regenerate from latest `gizra_customer.openapi.json` if you use OpenAPI clients

---

## 11. Quick API index

| Purpose | Method | Path |
|---------|--------|------|
| Config flags | GET | `/consumer/config` |
| Balance | GET | `/consumer/info` |
| History | GET | `/consumer/wallet/transactions` |
| Bonuses | GET | `/consumer/wallet/bonuses` |
| Top-up | POST | `/consumer/wallet/add-fund` |
| Pay order | POST | `/consumer/order/place` (`payment_method: "wallet"`) |
| Points → wallet | POST | `/consumer/loyalty-point/transfer` |

---

## 12. Sample end-to-end (wallet pay)

```
1. GET  /consumer/config          → customer_wallet_status = 1
2. GET  /consumer/info            → wallet_balance = 50
3. User carts food, total ≈ ₪42
4. Checkout selects Wallet
5. POST /consumer/order/place     → payment_method: "wallet" + checkout fields
6. 200 order created, payment_status paid
7. GET  /consumer/info            → wallet_balance ≈ 8
8. GET  /consumer/wallet/transactions → latest type order_place debit 42
```

If step 5 returns 203 → show “Need ₪X more” and route to Add money (`POST /consumer/wallet/add-fund`).
