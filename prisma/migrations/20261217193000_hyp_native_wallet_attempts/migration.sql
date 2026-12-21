BEGIN;

CREATE TABLE IF NOT EXISTS hyp_native_wallet_attempts (
  id BIGSERIAL PRIMARY KEY,
  payment_request_id CHAR(36) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  wallet_type VARCHAR(16) NOT NULL,
  wallet_token_fingerprint VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(128),
  attempt_status VARCHAR(32) NOT NULL,
  hyp_transaction_id VARCHAR(100),
  result_order_id VARCHAR(64),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS hyp_native_wallet_token_fingerprint_unique
  ON hyp_native_wallet_attempts (wallet_token_fingerprint);

CREATE INDEX IF NOT EXISTS hyp_native_wallet_payment_request_idx
  ON hyp_native_wallet_attempts (payment_request_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS hyp_native_wallet_payment_in_progress_unique
  ON hyp_native_wallet_attempts (payment_request_id)
  WHERE attempt_status = 'in_progress';

CREATE UNIQUE INDEX IF NOT EXISTS hyp_native_wallet_user_idempotency_unique
  ON hyp_native_wallet_attempts (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL
    AND attempt_status IN ('in_progress', 'succeeded', 'unresolved');

COMMIT;