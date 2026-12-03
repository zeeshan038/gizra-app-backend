# Flutter — Refer & Earn (Share & Earn)

**Status (backend / admin):** Done  
**Status (Flutter app):** Needs UI + codegen refresh — this doc is the handoff

**OpenAPI (regenerate Dart client from this):** `gizra_customer.openapi.json` → schema `AppConfigurationResponse`, `ConsumerRegisterBody.ref_code`, `ConsumerProfileUser.ref_code`

**Wallet UI / pay-with-wallet at checkout:** see **[FLUTTER_WALLET.md](./FLUTTER_WALLET.md)** (referral credits use the same customer wallet).

Backend already handles codes, signup linking, friend’s first-order discount, and referrer wallet credit when the friend’s first order is **delivered**. Flutter only needs UI + wiring to existing APIs.

---

## Current blockers (Flutter side)

| Issue | Truth | What Flutter must do |
|-------|--------|----------------------|
| Signup does not send `ref_code` | **API already accepts it** on `POST /consumer/register` (`ConsumerRegisterBody.ref_code`). Until the register screen adds the field and sends it, a shared code cannot be applied. | Add optional referral field ( + deep-link prefill) and include `ref_code` in the register request body. |
| Reward ₪ amount missing from generated config client | Runtime `GET /consumer/config` **already returns** `ref_earning_exchange_rate` etc. Older OpenAPI `AppConfigurationResponse` omitted them, so typed codegen had no fields. Spec is updated. | Pull latest `gizra_customer.openapi.json`, regenerate config models, read amounts from **full** config — **not** from `GET /consumer/config/bootstrap` (bootstrap is launch-only: maintenance + force-update). Do **not** hardcode ₪. |

---

## Product rules (what to build)

| Actor | What they get |
|-------|----------------|
| **Referrer** (existing customer) | Unique code `GIZRA-XXXX`. After a friend signs up with that code **and** completes their **first delivered** order → referrer gets wallet credit (admin amount). |
| **Friend** (new customer) | Signs up with referrer’s code → on **first order** may get a discount (admin amount / %). |

Important:

- Referral code must be sent at **register** (`ref_code`). There is **no** API today to attach a code later at checkout or after social signup.
- Social login / Google-Apple create does **not** accept `ref_code` yet — phone/password register is the supported path for linking.
- Friend discount is applied **automatically** on place order if `ref_by` was set at signup. Flutter does **not** send a referral code on place order.
- Referrer reward is **wallet credit**, not a coupon. Show it in wallet history (`type=referrer`).

---

## Config flags (show / hide + copy)

**Endpoint:** `GET /api/consumer/config/`  
(Same payload as `GET /api/config`.)

Do **not** expect these on `GET /consumer/config/bootstrap`.

| Field | Meaning |
|-------|---------|
| `ref_earning_status` | `1` = Refer & Earn ON. Hide Share UI when `0`. |
| `ref_earning_exchange_rate` | ₪ amount referrer earns per successful referral (for UI copy). |
| `new_customer_discount_status` | `1` = friend first-order discount ON. |
| `new_customer_discount_amount` | Discount value. |
| `new_customer_discount_amount_type` | `"amount"` (₪) or `"percentage"`. |
| `new_customer_discount_min_purchase` | Min order subtotal for friend discount. |
| `new_customer_discount_amount_validity` | Validity length from signup (`0` = no window). |
| `new_customer_discount_validity_type` | `"day"` \| `"month"` \| `"year"`. |
| `customer_wallet_status` | Wallet feature; earnings land in wallet. |

---

## APIs Flutter must use

Base path assumes your existing consumer API prefix (e.g. `/api`).

### 1) Get my referral code (logged-in)

`GET /consumer/info`  
(or `GET /consumer/profile` — same handler)

Auth: Bearer customer token.

Response includes:

```json
{
  "status": true,
  "data": {
    "id": "123",
    "f_name": "...",
    "ref_code": "GIZRA-A1B2",
    "wallet_balance": 50.0,
    "order_count": 3
  }
}
```

- Always show / share `data.ref_code`.
- Backend auto-creates a code on register / login if missing — if null once, refresh after login.

### 2) Register with a friend’s code

`POST /consumer/register`

Body:

```json
{
  "f_name": "Dana",
  "l_name": "Cohen",
  "phone": "0501234567",
  "password": "secret123",
  "email": "optional@email.com",
  "ref_code": "GIZRA-A1B2"
}
```

- `ref_code` is **optional**. Empty / omitted = normal signup.
- On success, response `data.ref_code` is the **new user’s own** share code (not the friend’s).

Error examples (`status: false`, `msg` string):

| HTTP | `msg` (approx) | UI |
|------|----------------|-----|
| 403 | Referral code is currently disabled. | Soft message; allow signup without code. |
| 403 | Invalid referral code. | Fix field. |
| 405 | Referral code not found. | Fix field. |
| 403 | You cannot use your own referral code. | Fix field. |
| 403 | Referral code already used for this phone number. | Explains anti-fraud. |

### 3) Place order (friend discount — automatic)

`POST /consumer/order/place` (existing flow)

- Do **not** send `ref_code` here.
- If user signed up with a valid code, is first order, discount settings on, min purchase met → server sets `orders.ref_bonus_amount` and reduces payable amount.
- Checkout UI: no special referral field required. Optional marketing line: “Referral welcome discount applied” only if you surface it from order totals (if your place-order / preview response already exposes discounts). Rely on final `order_amount`.

### 4) Referrer earnings history

`GET /consumer/wallet/transactions?type=referrer&limit=20&offset=1`

Auth: Bearer.

Each item:

```json
{
  "id": "1",
  "credit": 20,
  "debit": 0,
  "balance": 70,
  "transaction_type": "referrer",
  "reference": "0509876543",
  "created_at": "..."
}
```

- `credit` = amount earned.
- `reference` = friend’s phone (or `user:{id}` fallback) — do not show raw phone in UI unless product asks; prefer “Referral reward”.

Also show updated balance from profile: `wallet_balance`.

---

## Screens to implement

### A) Share & Earn (profile / home entry)

Show when `ref_earning_status == 1`.

Suggested content (HE + EN as needed):

- Title: Share with a friend / שתף חבר וקבל הטבה
- My code: large `ref_code` + **Copy**
- Reward copy: “Earn ₪{ref_earning_exchange_rate} when your friend places their first delivered order”
- Friend benefit copy from discount config (amount / % + optional min purchase)
- Primary CTA: **Share** → system share sheet

Share message example (Hebrew):

```text
היי! הצטרף לגזרה עם הקוד שלי {ref_code} ותהנה מהנחה בהזמנה הראשונה.
הורדה: {play_store_or_app_link}
```

Deep link: if you already have install / open links, append `?ref={ref_code}` (or your scheme). On register screen, prefill `ref_code` from that query/param. Backend does not define the URL format — Flutter owns it.

### B) Register — referral code field

- Optional text field “Referral code” / “קוד הפניה”
- Prefill from deep link / clipboard if present
- Send as `ref_code` on `POST /consumer/register`
- Do not block signup if empty

### C) Wallet — referral filter (optional)

- Existing wallet screen + filter chip “Referrals” → `type=referrer`
- Or a section on Share & Earn: “My earnings” calling the same endpoint

---

## End-to-end flow (for QA)

```
1. User A opens Share & Earn → copies GIZRA-XXXX
2. User B registers with ref_code = that code
3. User B places first order → may see lower total (friend discount)
4. Order is marked delivered (driver / restaurant / admin)
5. User A wallet_balance increases; GET wallet/transactions?type=referrer shows credit
```

---

## Out of scope / known backend gaps (do not block Flutter Share UI)

| Gap | Impact |
|-----|--------|
| Social signup cannot pass `ref_code` | Google/Apple new users cannot be linked yet — use phone register or wait for backend. |
| No checkout-time code entry | Code only at register. |
| No “you earned ₪X” push yet | Show earnings in wallet / Share screen. |
| Discount validity not in config JSON | Server still enforces validity. |

---

## Flutter checklist

- [ ] Regenerate Dart models from latest `gizra_customer.openapi.json` (config + register)
- [ ] Read reward/discount amounts from `GET /consumer/config` (not bootstrap)
- [ ] Gate Share & Earn with `ref_earning_status`
- [ ] Load `ref_code` from `GET /consumer/info`
- [ ] Copy + native share sheet (HE message + store link)
- [ ] Register screen optional `ref_code` field **and send it** on `POST /consumer/register` (+ deep-link prefill)
- [ ] Handle register referral errors without crashing signup
- [ ] Wallet list / filter `type=referrer` for earnings
- [ ] Copy uses `ref_earning_exchange_rate` + friend discount fields from config — never hardcode ₪
- [ ] Do **not** invent place-order `ref_code` field

---

## Admin (for context only — not Flutter)

Business Setup → Customer:

- Referral program toggle + referrer ₪ reward  
- Friend first-order discount toggle, amount, type, min purchase, validity  

Flutter reads the resulting values via consumer config + profile/wallet APIs above.
