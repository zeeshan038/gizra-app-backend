# Gizra Third-Party POS API — Partner Documentation

**Audience:** External POS partners (e.g. Verifone) integrating with Gizra  
**Auth:** Bearer API token (`gz_test_…` sandbox / `gz_live_…` live)  
**Swagger UI:** `{BASE}/swagger/pos`  
**OpenAPI JSON:** `{BASE}/swagger-pos.json`  
**Postman:** `Gizra-POS-API.postman_collection.json` (same folder)

**Base URLs**

| Environment | Host |
|---|---|
| Dev / sandbox | `https://backend-dev.gizra.app` |
| Production | Provided at Go-Live |

All partner REST paths are under `{BASE}/api/v1/pos/...`.

**v1 scope note:** Menu sync and single-item out-of-stock toggles are managed in the **Gizra Restaurant Panel** (not via this POS v1 API).

---

## 1. Integration model

```
Customer places order on Gizra
        │
        ▼
Gizra saves order
        │
        ├─ Webhook POST → Partner webhook URL (order.created)
        │
Partner shows order on POS
        │
Staff Accept / Reject / Ready / Early close / Request driver
        │
        ▼
Partner → Gizra REST (Bearer token)
        │
        ▼
Gizra updates DB → customer / driver sockets + FCM
```

| Direction | Mechanism |
|---|---|
| **Gizra → Partner** | Signed HTTPS **webhooks** (not Socket.io) |
| **Partner → Gizra** | REST APIs with Bearer token |
| **Missed webhook backup** | `GET /api/v1/pos/orders` polling |

Gizra remains the system of record. The external POS is an additional restaurant interface.

---

## 2. Authentication

```http
Authorization: Bearer gz_test_xxxxxxxx.yyyyyyyy
```

| Item | Detail |
|---|---|
| Who issues token | Gizra Super Admin → Admin Panel → **System → 3rd Party POS** |
| Sandbox prefix | `gz_test_…` |
| Live prefix | `gz_live_…` |
| Scope | Token is bound to **one restaurant** |
| Environments | Sandbox token only works on sandbox/dev hosts; live on production |

Common errors:

| HTTP | Meaning |
|---|---|
| 401 | Missing / invalid / revoked token |
| 403 | Wrong environment (e.g. `gz_test` on live host) or missing scope |

---

## 3. REST API reference

### 3.1 Orders

#### List orders (reconciliation)

```http
GET /api/v1/pos/orders?status=pending&limit=20&offset=0
```

| Query | Type | Notes |
|---|---|---|
| `status` | string | Optional filter (e.g. `pending`) |
| `limit` | int | Default 20, max 100 |
| `offset` | int | Default 0 |
| `updated_since` | ISO datetime | Optional |

**200**

```json
{
  "status": true,
  "total": 2,
  "limit": 20,
  "offset": 0,
  "data": [
    {
      "id": "1025",
      "restaurant_id": "3",
      "order_status": "pending",
      "order_amount": 84.5
    }
  ]
}
```

---

#### Get order

```http
GET /api/v1/pos/orders/{id}
```

**200** — order detail including line items (restaurant must match token).  
**404** — order not found for this credential.

---

#### Accept order

```http
POST /api/v1/pos/orders/{id}/accept
```

Body: none / `{}`

Sets Gizra `order_status` → **`confirmed`**.  
Idempotent if already `confirmed` / `accepted`.

Triggers customer + driver notifications (same as Restaurant Panel accept).

**200**

```json
{
  "status": true,
  "msg": "Order accepted",
  "data": { "id": "1025", "order_status": "confirmed" }
}
```

**409** — illegal transition (e.g. already canceled).

---

#### Reject order

```http
POST /api/v1/pos/orders/{id}/reject
Content-Type: application/json
```

```json
{
  "reason": "Out of stock"
}
```

(`cancellation_reason` is accepted as an alias.)

Sets `order_status` → **`canceled`**.

---

#### Mark food ready

```http
POST /api/v1/pos/orders/{id}/ready
```

Sets `order_status` → **`handover`** (ready for pickup / driver).  
Allowed from `confirmed`, `accepted`, or `processing`.  
Idempotent if already `handover`.

---

### 3.2 Restaurant — timed pause / early close

Same behaviour as Gizra Restaurant Panel temporary pause. Expiry is calculated **only on the server** — do not send `paused_until`.

#### Get pause status

```http
GET /api/v1/pos/restaurant/temporary-pause
```

**200**

```json
{
  "status": true,
  "msg": "Temporary pause status fetched",
  "data": {
    "restaurant_id": 3,
    "is_paused": false,
    "pause_type": null,
    "paused_until": null,
    "pause_message": null,
    "active": true,
    "message_presets": {
      "busy": "We are currently busy. Please try again shortly.",
      "break": "Taking a short break. Back soon!",
      "early_close": "We closed early for today. See you next shift!",
      "kitchen": "Kitchen temporarily unavailable. Back soon!"
    }
  }
}
```

---

#### Apply pause / early close

```http
POST /api/v1/pos/restaurant/temporary-pause
Content-Type: application/json
```

```json
{
  "pause_type": "PAUSE_30",
  "message_preset": "busy"
}
```

| Field | Required | Values |
|---|---|---|
| `pause_type` | yes | `PAUSE_30` \| `PAUSE_60` \| `EARLY_CLOSE` |
| `message` | no | Custom text (max 255); wins over preset |
| `message_preset` | no | `busy` \| `break` \| `early_close` \| `kitchen` |

| `pause_type` | Behaviour |
|---|---|
| `PAUSE_30` | Closed until now + 30 minutes |
| `PAUSE_60` | Closed until now + 60 minutes |
| `EARLY_CLOSE` | Closed until end of **current** opening shift. **400** if not currently in a shift |

Does **not** change weekly hours. Customers cannot place new orders while paused.

---

#### Cancel pause / resume ordering

```http
DELETE /api/v1/pos/restaurant/temporary-pause
```

Clears timed pause only (does not flip indefinite close).

---

### 3.3 Dispatch — Request Gizra driver

Requires **Manual Dispatch** enabled for the restaurant in Gizra Business Setup.

#### Quote delivery fee

```http
GET /api/v1/pos/dispatch/delivery-fee
```

| Query | Type | Required | Example |
|---|---|---|---|
| `destination_lat` | number | yes | `32.0853` |
| `destination_lng` | number | yes | `34.7818` |

Full example:

```http
GET /api/v1/pos/dispatch/delivery-fee?destination_lat=32.0853&destination_lng=34.7818
```

**200**

```json
{
  "status": true,
  "msg": "Delivery fee quoted",
  "data": {
    "restaurant_id": 3,
    "distance_km": 3.2,
    "distance_source": "google",
    "delivery_fee": 18,
    "original_delivery_fee": 18,
    "pricing": {
      "base_fee": 15,
      "base_distance_km": 2,
      "extra_per_km": 3,
      "extra_km": 1.2,
      "subtotal_before_surge": 18,
      "surge_percent": 0
    }
  }
}
```

Use `data.delivery_fee` to prefill the request-driver form (partner may allow editing).

---

#### Request driver

```http
POST /api/v1/pos/dispatch/request-driver
Content-Type: application/json
```

```json
{
  "customer_name": "Yossi Cohen",
  "customer_phone": "+972501234567",
  "address": "12 Herzl St, Tel Aviv",
  "order_amount": 120,
  "delivery_fee": 18,
  "payment_method": "cash_on_delivery",
  "idempotency_key": "partner-pos-dispatch-001",
  "latitude": 32.0853,
  "longitude": 34.7818,
  "tax": 10,
  "restaurant_order_ref": "POS-4412"
}
```

| Field | Required | Notes |
|---|---|---|
| `customer_name` | yes | |
| `customer_phone` | yes | |
| `address` | yes | Delivery address text |
| `order_amount` | yes | Food total |
| `delivery_fee` | yes | From quote API (editable) |
| `idempotency_key` | yes | Unique per attempt; retries return same order |
| `payment_method` | no | `prepaid` \| `cash_on_delivery` |
| `latitude` / `longitude` | no | Delivery pin |
| `tax` | no | |
| `restaurant_order_ref` | no | Partner POS / ticket number (aliases supported) |

Creates a Gizra **manual dispatch** order (`confirmed`) and notifies zone drivers (FCM + Socket).

**403** if Manual Dispatch is disabled for that restaurant.

---

## 4. Outbound webhooks (Gizra → Partner)

### 4.1 Setup

Partner gives Gizra a **HTTPS webhook URL**.  
Gizra Super Admin saves it on the POS **connection** (with merchant ID + subscribed events).

That URL is **not** Gizra’s `BASE_URL`. It is the partner’s server endpoint.

### 4.2 Events

| Event | When |
|---|---|
| `order.created` | New marketplace order for the mapped restaurant |
| `order.updated` | Relevant status changes |
| `order.cancelled` | Order canceled |

### 4.3 Headers

| Header | Meaning |
|---|---|
| `Content-Type` | `application/json` |
| `User-Agent` | `Gizra-POS-Webhook/1.0` |
| `X-Gizra-Event-Id` | Unique event id (use for idempotency) |
| `X-Gizra-Timestamp` | Unix seconds |
| `X-Gizra-Signature` | `sha256=<hmac_hex>` of **raw body** with connection signing secret |

### 4.4 Verify signature (Node example)

```js
const crypto = require('crypto');

function verify(rawBody, signatureHeader, signingSecret) {
  const expected =
    'sha256=' +
    crypto.createHmac('sha256', signingSecret).update(rawBody).digest('hex');

  const received = Buffer.from(String(signatureHeader || ''), 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (received.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(received, expectedBuf);
}
```

Respond **200 quickly**. Deduplicate on `X-Gizra-Event-Id` / `event_id`.

### 4.5 External POS ID mapping

Partners print kitchen tickets from **their** item codes, not Gizra IDs. The restaurant (or Gizra ops helping them) enters those codes once in the **Restaurant Panel** menu editor. Gizra keeps its own IDs; both are sent on every order.

#### Who enters the IDs?

| Who | What they do |
|---|---|
| **Restaurant Panel user** | Opens each food item → fills optional **External POS ID** fields → Save |
| **POS partner** | Gives the restaurant the correct kitchen/POS codes (e.g. `PIZ-500`, `CH-20`) |
| **Gizra** | Stores the mapping and includes it on webhooks + `GET /orders/{id}` |

#### Where in Restaurant Panel

1. Login → **Listing / Menu** → open (or create) a food item  
2. **Details** tab → **External POS ID** (product code)  
3. **Variations** tab → under each option → **External POS ID (optional)**  
4. **Add-ons** tab → under each add-on → **External POS ID (optional)**  
5. **Save**

Fields are optional. If blank, webhook still works; `external_pos_id` / line `external_pos_id` will be `null` and the partner must fall back to Gizra ids or names.

#### Mapping table

| Catalog row | Stored on | Webhook / GET order field |
|---|---|---|
| Product | `food.external_pos_id` | `order.items[].external_pos_id` |
| Variation option | `food.variations` JSON `values[].external_pos_id` | `order.items[].variation_lines[].external_pos_id` |
| Add-on | `add_ons.external_pos_id` | `order.items[].addon_lines[].external_pos_id` |

Example:

| Gizra name | Gizra ID | POS ID (entered in panel) |
|---|---|---|
| Pizza | `food_id` `101` | `PIZ-500` |
| Extra Cheese | add-on `205` | `CH-20` |

When a customer orders Pizza + Extra Cheese, the partner receives both Gizra ids **and** `PIZ-500` / `CH-20` for kitchen print.

The same enriched `items` shape is returned from `GET /api/v1/pos/orders/{id}`.

### 4.6 Example payload (`order.created`)

```json
{
  "event": "order.created",
  "event_id": "evt_abc123",
  "occurred_at": "2026-11-30T10:15:00.000Z",
  "provider": "verifone",
  "restaurant_id": "3",
  "external_merchant_id": "STORE-123",
  "order": {
    "id": "1025",
    "restaurant_order_ref": null,
    "order_status": "pending",
    "order_type": "delivery",
    "payment_method": "cash_on_delivery",
    "payment_status": "unpaid",
    "order_amount": 84.5,
    "delivery_charge": 12,
    "total_tax_amount": 0,
    "order_note": null,
    "delivery_instruction": null,
    "scheduled": false,
    "schedule_at": null,
    "created_at": "2026-11-30T10:14:58.000Z",
    "customer_name": "Yossi Cohen",
    "customer_phone": "+972501234567",
    "delivery_address": {
      "contact_person_name": "Yossi Cohen",
      "contact_person_number": "+972501234567",
      "address": "12 Herzl St, Apt 4, Tel Aviv",
      "road": "Herzl St",
      "house": "12",
      "floor": "2",
      "latitude": "32.0853",
      "longitude": "34.7818"
    },
    "items": [
      {
        "id": "9001",
        "food_id": "101",
        "food_name": "Pizza",
        "external_pos_id": "PIZ-500",
        "price": 50,
        "quantity": 1,
        "variation": "[...]",
        "add_ons": "[...]",
        "variation_lines": [
          {
            "group": "Size",
            "name": "Large",
            "external_pos_id": "SZ-L",
            "pizza_placement": null,
            "price": 0
          }
        ],
        "addon_lines": [
          {
            "id": "205",
            "name": "Extra Cheese",
            "price": 5,
            "quantity": 1,
            "external_pos_id": "CH-20",
            "pizza_placement": "whole"
          }
        ],
        "tax_amount": 0,
        "total_add_on_price": 5
      }
    ]
  }
}
```

### 4.7 Reliability

- Automatic retries with backoff  
- Gizra Admin can view delivery logs and **replay** failed deliveries  
- Partner should also poll `GET /api/v1/pos/orders?status=pending` if offline

---

## 5. Status map

| Partner action | Gizra `order_status` |
|---|---|
| (new order webhook) | `pending` |
| accept | `confirmed` |
| ready | `handover` |
| reject | `canceled` |

Race with Restaurant Panel: **first valid transition wins**. Treat 409 / already-accepted as success where appropriate.

---

## 6. Endpoint checklist

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/pos/orders` | List / reconcile |
| GET | `/api/v1/pos/orders/{id}` | Order detail |
| POST | `/api/v1/pos/orders/{id}/accept` | Accept |
| POST | `/api/v1/pos/orders/{id}/reject` | Reject |
| POST | `/api/v1/pos/orders/{id}/ready` | Food ready |
| GET | `/api/v1/pos/restaurant/temporary-pause` | Pause status |
| POST | `/api/v1/pos/restaurant/temporary-pause` | Pause / early close |
| DELETE | `/api/v1/pos/restaurant/temporary-pause` | Resume ordering |
| GET | `/api/v1/pos/dispatch/delivery-fee` | Quote driver fee |
| POST | `/api/v1/pos/dispatch/request-driver` | Request Gizra driver |

---

## 7. What Gizra needs from the partner

1. Sandbox (and later live) **webhook URL**  
2. Test / live **merchant / store IDs**  
3. Confirmation of supported events  
4. Technical contact for UAT  

Gizra provides: API base URL, `gz_test_…` / `gz_live_…` token, signing secret, this doc + Swagger.

See also: `PARTNER-AND-GO-LIVE.md`, `HOW-TO-TEST.md`.

---

## 8. Related docs in this folder

| File | Purpose |
|---|---|
| `PARTNER-API.md` | This reference |
| `HOW-TO-TEST.md` | Gizra-side testing steps |
| `PARTNER-AND-GO-LIVE.md` | UAT + production checklist |
| `Gizra-POS-API.postman_collection.json` | Postman collection |
| `3rdparty-pos-api's.md` | Internal architecture / plan |
