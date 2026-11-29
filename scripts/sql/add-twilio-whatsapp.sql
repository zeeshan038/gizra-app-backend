-- Twilio WhatsApp: marketing consent on users + message / broadcast tracking

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS whatsapp_marketing_opt_in BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS whatsapp_marketing_opt_in_at TIMESTAMPTZ;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS whatsapp_marketing_opt_in_source VARCHAR(64);

CREATE TABLE IF NOT EXISTS whatsapp_messages (
  id              BIGSERIAL PRIMARY KEY,
  -- login_otp | order_confirmed | out_for_delivery | order_delivered | order_cancelled
  -- | abandoned_cart | coupon_winner | marketing_broadcast
  message_type    VARCHAR(64) NOT NULL,
  locale          VARCHAR(8) NOT NULL DEFAULT 'he',
  -- queued | sent | delivered | read | failed | undelivered | canceled
  status          VARCHAR(32) NOT NULL DEFAULT 'queued',
  to_phone        VARCHAR(64) NOT NULL,
  from_phone      VARCHAR(64),
  user_id         DECIMAL,
  order_id        DECIMAL,
  abandoned_cart_id DECIMAL,
  broadcast_id    DECIMAL,
  coupon_id       DECIMAL,
  content_sid     VARCHAR(64),
  twilio_sid      VARCHAR(64),
  idempotency_key VARCHAR(191) NOT NULL,
  error_code      VARCHAR(64),
  error_message   TEXT,
  variables_json  TEXT,
  media_url       VARCHAR(1024),
  attempts        INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ,
  queued_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at         TIMESTAMPTZ,
  delivered_at    TIMESTAMPTZ,
  read_at         TIMESTAMPTZ,
  failed_at       TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_messages_idempotency_uidx
  ON whatsapp_messages (idempotency_key);
CREATE INDEX IF NOT EXISTS whatsapp_messages_status_next_idx
  ON whatsapp_messages (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS whatsapp_messages_twilio_sid_idx
  ON whatsapp_messages (twilio_sid);
CREATE INDEX IF NOT EXISTS whatsapp_messages_user_created_idx
  ON whatsapp_messages (user_id, created_at);
CREATE INDEX IF NOT EXISTS whatsapp_messages_order_type_idx
  ON whatsapp_messages (order_id, message_type);

CREATE TABLE IF NOT EXISTS whatsapp_broadcasts (
  id                BIGSERIAL PRIMARY KEY,
  created_by_admin  DECIMAL,
  message_type      VARCHAR(64) NOT NULL DEFAULT 'marketing_broadcast',
  locale            VARCHAR(8) NOT NULL DEFAULT 'he',
  -- draft | queued | sending | completed | failed | canceled
  status            VARCHAR(32) NOT NULL DEFAULT 'queued',
  promotional_text  TEXT,
  coupon_code       VARCHAR(100),
  expiry_date       VARCHAR(64),
  media_url         VARCHAR(1024),
  zone_id           DECIMAL,
  -- all | specific
  audience          VARCHAR(32) NOT NULL DEFAULT 'all',
  customer_ids_json TEXT,
  recipient_count   INT NOT NULL DEFAULT 0,
  sent_count        INT NOT NULL DEFAULT 0,
  failed_count      INT NOT NULL DEFAULT 0,
  skipped_count     INT NOT NULL DEFAULT 0,
  error_message     TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS whatsapp_broadcasts_status_created_idx
  ON whatsapp_broadcasts (status, created_at);
