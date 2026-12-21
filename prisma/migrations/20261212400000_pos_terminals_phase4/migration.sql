BEGIN;

CREATE TABLE IF NOT EXISTS pos_terminals (
  id              BIGSERIAL PRIMARY KEY,
  restaurant_id   NUMERIC NOT NULL,
  vendor_id       NUMERIC NOT NULL,
  terminal_id     VARCHAR(64) NOT NULL,
  app_version     VARCHAR(64),
  last_seen_at    TIMESTAMPTZ,
  last_ack_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pos_terminals_restaurant_terminal_unique UNIQUE (restaurant_id, terminal_id)
);

CREATE INDEX IF NOT EXISTS pos_terminals_restaurant_idx
  ON pos_terminals (restaurant_id);

CREATE INDEX IF NOT EXISTS pos_terminals_last_seen_idx
  ON pos_terminals (restaurant_id, last_seen_at DESC);

COMMENT ON TABLE pos_terminals IS
  'Gizra POS tablet/register presence and acknowledgement timestamps per restaurant storefront.';

COMMIT;