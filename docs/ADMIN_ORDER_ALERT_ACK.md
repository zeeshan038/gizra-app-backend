# Super Admin — order alert acknowledgement

## Behavior (post scheduled-order visibility work)

| Action | Effect on `orders.checked` |
|--------|------------------------------|
| **POST** `/api/admin/orders/:orderId/acknowledge` | Marks **that** order seen (modal Close) |
| **GET** `/api/admin/orders/:orderId` (detail) | Marks **that** order seen |
| **GET** `/api/admin/orders` (list) | **Does not** bulk-clear unchecked orders |

Previously, opening any order list marked **all** unchecked marketplace orders as seen, which could silence alerts for orders the admin never viewed.

## Realtime + poll

- Socket event `admin_incoming_order` fires when marketplace fulfillment notifies (same payment gates as poll alert).
- `GET /api/admin/orders/new-order-alert` remains fallback; returns `pending_alerts[]` with scheduling metadata.