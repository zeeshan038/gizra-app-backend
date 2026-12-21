BEGIN;

CREATE TABLE IF NOT EXISTS pos_escalation_deliveries (
  id                BIGSERIAL PRIMARY KEY,
  order_id          NUMERIC NOT NULL,
  restaurant_id     NUMERIC NOT NULL,
  channel           VARCHAR(16) NOT NULL,
  recipient_e164    VARCHAR(32) NOT NULL,
  locale            VARCHAR(8) NOT NULL DEFAULT 'he',
  idempotency_key   VARCHAR(191) NOT NULL,
  status            VARCHAR(32) NOT NULL DEFAULT 'pending',
  twilio_sid        VARCHAR(64),
  attempt_count     INT NOT NULL DEFAULT 0,
  last_error        TEXT,
  next_attempt_at   TIMESTAMPTZ,
  claim_owner       VARCHAR(128),
  claim_until       TIMESTAMPTZ,
  sent_at           TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pos_escalation_deliveries_idempotency_unique UNIQUE (idempotency_key)
);

CREATE INDEX IF NOT EXISTS pos_escalation_deliveries_pending_idx
  ON pos_escalation_deliveries (status, next_attempt_at)
  WHERE status IN ('pending', 'failed', 'attempting');

CREATE INDEX IF NOT EXISTS pos_escalation_deliveries_order_idx
  ON pos_escalation_deliveries (order_id);

COMMENT ON TABLE pos_escalation_deliveries IS
  'POS unacknowledged escalation legs (voice / WhatsApp); separate from immediate incoming-order WhatsApp.';

COMMIT;