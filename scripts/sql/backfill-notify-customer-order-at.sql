-- Legacy outbox: bundled customer sendOrderNotification completed when notify_fcm_at was stamped.
-- Idempotent; safe to re-run via apply-schema-patches.sh.
ALTER TABLE order_fulfillment_outbox
  ADD COLUMN IF NOT EXISTS notify_customer_order_at TIMESTAMPTZ;

UPDATE order_fulfillment_outbox
SET notify_customer_order_at = notify_fcm_at,
    updated_at = NOW()
WHERE notify_customer_order_at IS NULL
  AND notify_fcm_at IS NOT NULL;