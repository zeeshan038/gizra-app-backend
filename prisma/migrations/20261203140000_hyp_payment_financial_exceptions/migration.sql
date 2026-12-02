-- Phase 1: record duplicate successful gateway charges without duplicate fulfillment.

CREATE TABLE IF NOT EXISTS hyp_payment_financial_exceptions (
  id BIGSERIAL PRIMARY KEY,
  order_id DECIMAL NOT NULL,
  payment_request_id CHAR(36) NOT NULL,
  gateway_transaction_id VARCHAR(100),
  exception_type VARCHAR(64) NOT NULL DEFAULT 'duplicate_successful_charge',
  payment_amount DECIMAL(24, 2),
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS hyp_payment_financial_exceptions_order_id_idx
  ON hyp_payment_financial_exceptions (order_id);

CREATE INDEX IF NOT EXISTS hyp_payment_financial_exceptions_payment_request_id_idx
  ON hyp_payment_financial_exceptions (payment_request_id);