-- Phase 1: Restaurant V3 + Super Admin incoming-order WhatsApp settings; split outbox WhatsApp legs.

ALTER TABLE order_fulfillment_outbox
  ADD COLUMN IF NOT EXISTS notify_whatsapp_restaurant_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS notify_whatsapp_admin_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS restaurant_whatsapp_order_notify (
  restaurant_id     NUMERIC NOT NULL PRIMARY KEY,
  enabled           BOOLEAN NOT NULL DEFAULT TRUE,
  phone_primary     VARCHAR(32),
  phone_secondary   VARCHAR(32),
  locale_primary    VARCHAR(8) NOT NULL DEFAULT 'he',
  locale_secondary  VARCHAR(8) NOT NULL DEFAULT 'he',
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS whatsapp_super_admin_order_notify (
  id                SMALLINT NOT NULL PRIMARY KEY DEFAULT 1,
  enabled           BOOLEAN NOT NULL DEFAULT FALSE,
  recipients_json   TEXT NOT NULL DEFAULT '[]',
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by_admin  NUMERIC,
  CONSTRAINT whatsapp_super_admin_order_notify_singleton CHECK (id = 1)
);