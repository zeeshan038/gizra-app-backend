BEGIN;

-- POS receipt (Flutter/vendor app) — distinct from order accept/confirm and from FCM/webhook dispatch stamps.
ALTER TABLE order_fulfillment_outbox
  ADD COLUMN IF NOT EXISTS pos_delivery_eligible_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pos_acknowledged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pos_acknowledged_source VARCHAR(32),
  ADD COLUMN IF NOT EXISTS pos_ack_terminal_id VARCHAR(64);

COMMENT ON COLUMN order_fulfillment_outbox.pos_delivery_eligible_at IS
  'When the order became eligible for restaurant POS notification (fulfillment dispatch), independent of FCM acceptance.';
COMMENT ON COLUMN order_fulfillment_outbox.pos_acknowledged_at IS
  'First Flutter/vendor POS receipt of the incoming order (explicit pos-ack), not business accept/confirm.';

-- Escalation / recovery scans: unacknowledged rows with a known eligibility anchor.
CREATE INDEX IF NOT EXISTS order_fulfillment_outbox_unacked_eligible_idx
  ON order_fulfillment_outbox (pos_delivery_eligible_at ASC)
  WHERE pos_acknowledged_at IS NULL
    AND pos_delivery_eligible_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS order_fulfillment_outbox_unacked_by_order_idx
  ON order_fulfillment_outbox (order_id)
  WHERE pos_acknowledged_at IS NULL
    AND pos_delivery_eligible_at IS NOT NULL;

COMMIT;