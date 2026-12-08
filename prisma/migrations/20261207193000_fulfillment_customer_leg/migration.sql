-- Record customer sendOrderNotification leg once per outbox row (independent of vendor FCM retries).
ALTER TABLE order_fulfillment_outbox
  ADD COLUMN IF NOT EXISTS notify_customer_order_at TIMESTAMPTZ;