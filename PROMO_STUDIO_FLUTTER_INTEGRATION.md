# Promo Studio discounts: Flutter integration

## Status

| State | What |
|-------|------|
| **Existing** (committed code, `3eccf13`) | Order `quote` and `place`, cart endpoints, HYP payment link (redirect, embed, native wallet), Promo Studio carousel with its `discount` block, each product's own `discount` / `discount_type` |
| **Implemented, not yet deployed** | Automatic campaign discounts, the new discount fields below, server-only pricing (app prices are ignored), price saved with a card payment |
| **Not implemented** | Server-side price-change confirmation, quote ID or price lock, campaign expiry in menu/cart/quote, per-line breakdown in the quote |

Even after deployment, campaign discounts stay **off** until an admin turns on the global switch and allowlists the restaurant.

## Business rules

- A campaign discount applies automatically. There is no code to enter.
- **Product campaign:** percent or fixed amount on one product. **Restaurant-wide campaign:** percent only, on every product.
- A product gets the **larger** of its own discount and a campaign discount, never both. On a tie, its own wins.
- The discount applies to **food + variations**. **Add-ons are never discounted.**
- Percent = that share of the unit price, rounded to 2 decimals. Amount = that sum per unit, capped at the unit price.
- The winner can differ by size: ₪5 off beats 20% on a ₪20 item, but not on a ₪100 one.
- Coupons and the first-order referral discount apply **after** this discount. The restaurant's minimum order is checked **before** it.
- A campaign applies only while approved, started and not expired, ended or deleted. Scheduled orders get the discount live **when ordered**.

## Menu and product details

Endpoints (all existing): `GET /api/consumer/restaurants/:id/foods`, `GET /api/consumer/foods/{details/:id, latest, popular, search, set-menu, related/:food_id, ...}`, `GET /api/consumer/favourites/list`, `GET /api/consumer/suggested-foods`.

`GET /api/consumer/foods/details/3` (real response, trimmed):

```json
{
  "status": true,
  "data": {
    "id": "3",
    "name": "Margherita Pizza",
    "price": 50,
    "discount": 20,
    "discount_type": "percent",
    "discounted_price": 40,
    "discount_source": "campaign",
    "promo_campaign_id": 1
  }
}
```

| Field | Notes |
|-------|-------|
| `price` | Original base price |
| `discount`, `discount_type` | Existing fields; now carry the campaign when it wins. `percent` or `amount` |
| `discounted_price`, `discount_source`, `promo_campaign_id` | **New.** Present **only when a campaign wins**. Favourites also return the existing `price_after_discount` |

App requirements:

- `discounted_price` covers the **base price only**. After a size is chosen, compute: `unit = base + variation`; percent: `unit × discount / 100`; amount: `min(discount, unit)`. Then add add-ons.
- Without `discounted_price`, show the product's own discount from `discount` / `discount_type`, as today.
- In a restaurant-wide campaign, `discount` can differ between products and from the banner. Show the product's value.

## Cart

`GET /api/consumer/cart` (guests: `?is_guest=true&guest_id=...`). Add and update responses use the same line format. Real response, trimmed: a ₪70 Large pizza, ₪6 add-on, quantity 2.

```json
{
  "status": true,
  "data": [
    {
      "id": "1",
      "item_id": "3",
      "quantity": 2,
      "price": 70,
      "unit_addons_total": 6,
      "original_unit_price": 70,
      "unit_discount": 14,
      "discounted_unit_price": 56,
      "discount_source": "campaign",
      "promo_campaign_id": 1,
      "original_line_total": 152,
      "discounted_line_total": 124
    }
  ]
}
```

- **New:** `original_unit_price`, `unit_discount`, `discounted_unit_price`, `discount_source` (`campaign`, `product` or `null`), `promo_campaign_id`, `original_line_total`, `discounted_line_total`.
- Line totals include add-ons; unit prices do not.
- Display these fields. `price` is the value the app stored earlier and can be stale.
- The new fields can be absent (for example, a product that no longer exists). Do not crash.

## Checkout and quote

**The server is the only source of prices.** It reprices from the database on every quote and order. App values such as `price`, `order_amount` and `total_tax_amount` do not change the total.

`POST /api/consumer/order/quote` takes the same body as `place`:

```json
{ "restaurant_id": 1, "payment_method": "cash_on_delivery", "order_type": "take_away" }
```

Delivery also needs `distance` and either `delivery_address_id` or `address` + `latitude` + `longitude`. Send `coupon_code`, `dm_tips` and `schedule_at` if used.

Real response:

```json
{
  "status": true,
  "total_ammount": 124,
  "pricing_breakdown": {
    "items_price": 140,
    "addon_cost": 12,
    "subtotal": 124,
    "taxable_base": 124,
    "restaurant_discount_amount": 28,
    "coupon_discount_amount": 0,
    "ref_bonus_amount": 0,
    "total_tax_amount": 0,
    "tax_added_to_total": 0,
    "tax_status": "excluded",
    "tax_percentage": 0,
    "tax_included": false,
    "delivery_charge": 0,
    "additional_charge": 0,
    "extra_packaging_amount": 0,
    "dm_tips": 0,
    "order_amount": 124
  }
}
```

- `total_ammount` (existing spelling) is the amount to pay.
- `restaurant_discount_amount` includes campaign and product discounts. `items_price` is before discounts.
- For a normal cart checkout, **do not send `cart` or `items`**. The quote prefers them over the server cart, but `place` uses the server cart, so the two can differ. Send them only with `is_buy_now: true`, identically to both.

`POST /api/consumer/order/place` returns `201`:

```json
{
  "status": true,
  "msg": "Order placed successfully",
  "order_id": "1",
  "total_ammount": 124,
  "pricing_breakdown": { "restaurant_discount_amount": 28, "order_amount": 124 },
  "data": { "id": "1", "order_amount": 124, "payment_status": "unpaid", "order_status": "pending" }
}
```

(`pricing_breakdown` and `data` trimmed.) Show the returned total, not a locally calculated one.

## Campaign expiry and price changes

A discount stops the moment the campaign expires, is ended, or the switch is turned off. There is no notification, and `place` **does not reject** a changed price: it charges the current one.

Required in the app (works with today's API):

1. Refresh the cart and quote when checkout opens, when the app resumes, and after any cart, address or coupon change.
2. When the customer taps Pay, quote again.
3. If `total_ammount` differs from the total on screen, show the new total and ask the customer to confirm. Do not place the order automatically.
4. Then place the order.

A campaign can still end between the last quote and `place`. Closing that gap needs server support (**not implemented**).

The carousel returns `expires_at` per banner. Hide a banner after that time.

## Payment methods

| Method | When the price is fixed | App requirements |
|--------|------------------------|------------------|
| Cash | At `place` | Quote, confirm, place. A COD limit can reject the order |
| Wallet | At `place` | Signed-in customers only. See the warning below |
| HYP card / Apple Pay / Google Pay | When the payment link is created | Compare `amount` before paying |

**Warning:** insufficient wallet balance and the COD limit return **HTTP 203**, which many HTTP clients treat as success. Always check `status`:

```json
{ "status": false, "msg": "Insufficient wallet balance", "code": "order_amount" }
```

### HYP

`POST /api/consumer/order/generate-payment-link` takes the checkout body plus `payment_method: "hyper_pay"`, `callback`, `payment_platform` and optionally `checkout_mode` (`redirect`, `embed`, `native_wallet`).

```json
{
  "redirect_link": "https://api.example.com/payment/hyperpay/pay?payment_id=70a3c140-2fd9-4a21-88a0-b02f9e7f54ae",
  "payment_request_id": "70a3c140-2fd9-4a21-88a0-b02f9e7f54ae",
  "checkout_mode": "redirect",
  "amount": 124,
  "pending_order": false,
  "checkout_flow": "payment_first",
  "next_step": "complete_checkout_payment_after_hyp_success"
}
```

- If `amount` differs from the confirmed total, ask again **before** opening the payment page.
- The paid amount is kept even if the campaign ends during payment.
- Follow `next_step`. With `pending_order: false`, after success call `POST /api/consumer/order/complete-checkout-payment` with `{ "payment_request_id": "..." }`. With `pending_order: true`, the order already exists (`order_id`) and the cart is cleared: do not place another; check `GET /api/consumer/order/payment-status`.
- Send an `Idempotency-Key` header. Reuse it only to retry the same request after a network error. Use a **new** key after a price or cart change.
- Paying an existing unpaid order (`order_id` in the request) charges that order's stored amount.

## Carousel

`GET /api/consumer/promo-studio/carousel` (existing; zone required). Real banner, trimmed:

```json
{
  "campaign_id": 1,
  "restaurant_id": 1,
  "product_id": 3,
  "headline": "20% off today",
  "expires_at": "2026-12-28T13:43:57.716Z",
  "discount": { "type": "percent", "value": 20, "original_price": 50, "discounted_price": 40 },
  "discount_in_banner": false
}
```

`discount` is the live product discount and can be `null`. When `discount_in_banner` is `true`, do not draw a second badge. Full details: [docs/FLUTTER_PROMO_STUDIO_CAROUSEL.md](docs/FLUTTER_PROMO_STUDIO_CAROUSEL.md).

## Backward compatibility

- Existing fields keep their names; new fields are additive. No new request fields are required.
- Released apps receive campaign discounts through `discount` / `discount_type`.
- Released apps have no price confirmation. If one shows a stale discounted price, the customer is charged the current, higher price. Consider this before allowlisting a restaurant.

## Testing checklist

- [ ] Switch off, or restaurant not allowlisted: no campaign discount anywhere.
- [ ] Menu, product details, cart, quote and order show the same prices.
- [ ] Fixed and percent product campaigns; restaurant-wide percent.
- [ ] Product discount larger than, equal to and smaller than the campaign: never stacked.
- [ ] Variations change the discount correctly; add-ons stay full price.
- [ ] Quantity above 1; coupon on top of a discount.
- [ ] Campaign ends with the cart open: confirmation appears before payment.
- [ ] Campaign ends during HYP payment: the paid amount is charged and shown.
- [ ] Cash, wallet (including insufficient balance), card, Apple Pay, Google Pay.
- [ ] Double tap and network retry on Pay: one order.
- [ ] Guest cart and checkout.
- [ ] Released app version against the new backend.
