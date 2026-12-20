-- Customer personal wallet Phase 2 — credit buckets, debit allocations, ledger idempotency

CREATE TABLE IF NOT EXISTS wallet_credit_buckets (
  id BIGSERIAL PRIMARY KEY,
  user_id DECIMAL NOT NULL,
  original_amount DECIMAL(24,3) NOT NULL,
  remaining_amount DECIMAL(24,3) NOT NULL,
  credit_source VARCHAR(64) NOT NULL,
  description VARCHAR(255),
  expires_at TIMESTAMPTZ,
  source_reference VARCHAR(191),
  idempotency_key VARCHAR(191),
  wallet_transaction_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS wallet_credit_buckets_idempotency_unique
  ON wallet_credit_buckets (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS wallet_credit_buckets_user_expiry_idx
  ON wallet_credit_buckets (user_id, expires_at);

CREATE INDEX IF NOT EXISTS wallet_credit_buckets_user_remaining_idx
  ON wallet_credit_buckets (user_id, remaining_amount);

CREATE TABLE IF NOT EXISTS wallet_debit_allocations (
  id BIGSERIAL PRIMARY KEY,
  wallet_transaction_id BIGINT NOT NULL,
  credit_bucket_id BIGINT NOT NULL REFERENCES wallet_credit_buckets(id) ON DELETE RESTRICT,
  amount DECIMAL(24,3) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS wallet_debit_alloc_wallet_tx_idx
  ON wallet_debit_allocations (wallet_transaction_id);

CREATE INDEX IF NOT EXISTS wallet_debit_alloc_bucket_idx
  ON wallet_debit_allocations (credit_bucket_id);

CREATE TABLE IF NOT EXISTS wallet_ledger_idempotency (
  id BIGSERIAL PRIMARY KEY,
  user_id DECIMAL NOT NULL,
  idempotency_key VARCHAR(191) NOT NULL UNIQUE,
  wallet_transaction_id BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS wallet_ledger_idempotency_user_idx
  ON wallet_ledger_idempotency (user_id);