-- Idempotency scoped per customer
ALTER TABLE checkout_idempotency_keys
  DROP CONSTRAINT IF EXISTS checkout_idempotency_keys_key_unique;

DROP INDEX IF EXISTS checkout_idempotency_keys_key_unique;
CREATE UNIQUE INDEX IF NOT EXISTS checkout_idempotency_keys_user_key_unique
  ON checkout_idempotency_keys (user_id, idempotency_key);

-- Outbox worker claims
ALTER TABLE order_fulfillment_outbox
  ADD COLUMN IF NOT EXISTS claim_owner VARCHAR(64),
  ADD COLUMN IF NOT EXISTS claim_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_error TEXT;

CREATE INDEX IF NOT EXISTS order_fulfillment_outbox_pending_claim_idx
  ON order_fulfillment_outbox (status, claim_until)
  WHERE status = 'pending';

-- Admin alert resolution metadata
ALTER TABLE payment_dispatch_admin_alerts
  ADD COLUMN IF NOT EXISTS resolved_by VARCHAR(64),
  ADD COLUMN IF NOT EXISTS alert_type VARCHAR(64) NOT NULL DEFAULT 'dispatch_delayed';