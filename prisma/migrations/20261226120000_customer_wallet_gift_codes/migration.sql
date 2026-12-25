-- Customer wallet Phase 4 — promotional gift codes

CREATE TABLE IF NOT EXISTS wallet_gift_codes (
  id BIGSERIAL PRIMARY KEY,
  code VARCHAR(32) NOT NULL,
  description VARCHAR(255),
  credit_amount DECIMAL(24,3) NOT NULL CHECK (credit_amount > 0),
  credit_valid_days INTEGER CHECK (credit_valid_days > 0),
  expires_at TIMESTAMPTZ(6),
  usage_limit INTEGER NOT NULL CHECK (usage_limit > 0),
  zone_id DECIMAL,
  restricted BOOLEAN NOT NULL DEFAULT false,
  status BOOLEAN NOT NULL DEFAULT true,
  created_by_admin_id DECIMAL NOT NULL,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS wallet_gift_codes_code_key ON wallet_gift_codes (code);

CREATE TABLE IF NOT EXISTS wallet_gift_code_customers (
  gift_code_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  CONSTRAINT wallet_gift_code_customers_pkey PRIMARY KEY (gift_code_id, user_id),
  CONSTRAINT wallet_gift_code_customers_gift_code_id_fkey
    FOREIGN KEY (gift_code_id) REFERENCES wallet_gift_codes (id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS wallet_gift_code_redemptions (
  id BIGSERIAL PRIMARY KEY,
  gift_code_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  amount DECIMAL(24,3) NOT NULL,
  credit_expires_at TIMESTAMPTZ(6),
  wallet_transaction_id BIGINT NOT NULL,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT wallet_gift_code_redemptions_gift_code_id_fkey
    FOREIGN KEY (gift_code_id) REFERENCES wallet_gift_codes (id) ON DELETE RESTRICT ON UPDATE CASCADE
);

-- One redemption per customer, enforced by the database as well.
CREATE UNIQUE INDEX IF NOT EXISTS wallet_gift_code_redemptions_once
  ON wallet_gift_code_redemptions (gift_code_id, user_id);
CREATE UNIQUE INDEX IF NOT EXISTS wallet_gift_code_redemptions_tx_unique
  ON wallet_gift_code_redemptions (wallet_transaction_id);
