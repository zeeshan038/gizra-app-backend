-- Backfill customer leg for rows that already ran bundled dispatch (notify_fcm_at evidence).
UPDATE order_fulfillment_outbox
SET notify_customer_order_at = notify_fcm_at,
    updated_at = NOW()
WHERE notify_customer_order_at IS NULL
  AND notify_fcm_at IS NOT NULL;