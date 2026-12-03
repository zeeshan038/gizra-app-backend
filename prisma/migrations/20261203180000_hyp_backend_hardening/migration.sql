BEGIN;

-- POS dedupe: one logical order.created delivery row per order
CREATE UNIQUE INDEX IF NOT EXISTS partner_webhook_deliveries_order_created_unique
  ON partner_webhook_deliveries (order_id, event)
  WHERE event = 'order.created';

-- Fulfillment channel progress (skip already-succeeded channels on retry)
ALTER TABLE order_fulfillment_outbox
  ADD COLUMN IF NOT EXISTS notify_socket_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS notify_fcm_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS notify_whatsapp_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;

-- Admin audit for manual payment-reliability actions
CREATE TABLE IF NOT EXISTS payment_reliability_admin_audit (
  id BIGSERIAL PRIMARY KEY,
  admin_id VARCHAR(64) NOT NULL,
  action VARCHAR(64) NOT NULL,
  order_id VARCHAR(32),
  payment_request_id VARCHAR(64),
  alert_id BIGINT,
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS payment_reliability_admin_audit_created_idx
  ON payment_reliability_admin_audit (created_at DESC);

-- Superseded requests retain their order links for late gateway callbacks.
ALTER TABLE payment_requests ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ;

WITH ranked_requests AS (
  SELECT ctid AS row_location, ROW_NUMBER() OVER (
    PARTITION BY attribute_id
    ORDER BY created_at DESC NULLS LAST, updated_at DESC NULLS LAST, id DESC
  ) AS attempt_rank
  FROM payment_requests
  WHERE attribute = 'order' AND is_paid = false AND attribute_id IS NOT NULL
    AND superseded_at IS NULL
)
UPDATE payment_requests AS pr
SET superseded_at = NOW()
FROM ranked_requests AS ranked
WHERE pr.ctid = ranked.row_location AND ranked.attempt_rank > 1;

-- One active unpaid attempt per linked order.
CREATE UNIQUE INDEX IF NOT EXISTS payment_requests_unpaid_order_unique
  ON payment_requests (attribute_id)
  WHERE attribute = 'order' AND is_paid = false AND attribute_id IS NOT NULL
    AND superseded_at IS NULL;

COMMIT;
