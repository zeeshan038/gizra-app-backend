-- HYP payment reliability: idempotency, webhook dedup, fulfillment outbox, admin alerts

CREATE TABLE IF NOT EXISTS checkout_idempotency_keys (
  id BIGSERIAL PRIMARY KEY,
  idempotency_key VARCHAR(128) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  payload_hash VARCHAR(64) NOT NULL,
  payment_request_id CHAR(36) NOT NULL,
  order_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT checkout_idempotency_keys_key_unique UNIQUE (idempotency_key)
);

CREATE INDEX IF NOT EXISTS checkout_idempotency_keys_user_id_idx ON checkout_idempotency_keys (user_id);

CREATE TABLE IF NOT EXISTS hyp_payment_events (
  id BIGSERIAL PRIMARY KEY,
  event_fingerprint VARCHAR(128) NOT NULL,
  payment_request_id CHAR(36) NOT NULL,
  source VARCHAR(32) NOT NULL,
  ccode VARCHAR(32),
  hyp_transaction_id VARCHAR(100),
  payload_json TEXT,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT hyp_payment_events_fingerprint_unique UNIQUE (event_fingerprint)
);

CREATE INDEX IF NOT EXISTS hyp_payment_events_payment_id_idx ON hyp_payment_events (payment_request_id);

CREATE TABLE IF NOT EXISTS order_fulfillment_outbox (
  id BIGSERIAL PRIMARY KEY,
  order_id DECIMAL NOT NULL,
  payment_request_id CHAR(36) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'pending',
  notify_restaurant_at TIMESTAMPTZ,
  pos_enqueued_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT order_fulfillment_outbox_order_unique UNIQUE (order_id),
  CONSTRAINT order_fulfillment_outbox_payment_unique UNIQUE (payment_request_id)
);

CREATE TABLE IF NOT EXISTS payment_dispatch_admin_alerts (
  id BIGSERIAL PRIMARY KEY,
  order_id DECIMAL NOT NULL,
  payment_request_id CHAR(36),
  restaurant_id DECIMAL NOT NULL,
  payment_amount DECIMAL(24, 2),
  dispatch_status VARCHAR(32) NOT NULL DEFAULT 'open',
  attempt_count INT NOT NULL DEFAULT 0,
  last_error TEXT,
  acknowledged_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payment_dispatch_admin_alerts_order_open_unique UNIQUE (order_id, dispatch_status)
);

-- Optional gateway txn dedup when HYP Id is present
CREATE UNIQUE INDEX IF NOT EXISTS payment_requests_transaction_id_unique
  ON payment_requests (transaction_id)
  WHERE transaction_id IS NOT NULL AND transaction_id <> '';