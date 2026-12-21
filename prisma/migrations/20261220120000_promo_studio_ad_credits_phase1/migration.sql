-- Phase 1: Promo Studio advertising credit accounts (additive)

CREATE TYPE "restaurant_ad_credit_transaction_kind" AS ENUM (
  'free_trial_grant',
  'manual_bonus',
  'reserve',
  'consume',
  'release'
);

CREATE TYPE "restaurant_ad_credit_reservation_status" AS ENUM (
  'pending',
  'consumed',
  'released'
);

CREATE TABLE "restaurant_ad_credit_accounts" (
    "id" BIGSERIAL NOT NULL,
    "restaurant_id" BIGINT NOT NULL,
    "available_credits" INTEGER NOT NULL DEFAULT 0,
    "reserved_credits" INTEGER NOT NULL DEFAULT 0,
    "free_trial_granted" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "restaurant_ad_credit_accounts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "restaurant_ad_credit_accounts_restaurant_unique" ON "restaurant_ad_credit_accounts"("restaurant_id");
CREATE INDEX "restaurant_ad_credit_accounts_restaurant_id_index" ON "restaurant_ad_credit_accounts"("restaurant_id");

ALTER TABLE "restaurant_ad_credit_accounts"
  ADD CONSTRAINT "restaurant_ad_credit_accounts_available_nonneg"
  CHECK ("available_credits" >= 0);

ALTER TABLE "restaurant_ad_credit_accounts"
  ADD CONSTRAINT "restaurant_ad_credit_accounts_reserved_nonneg"
  CHECK ("reserved_credits" >= 0);

CREATE TABLE "restaurant_ad_credit_reservations" (
    "id" BIGSERIAL NOT NULL,
    "account_id" BIGINT NOT NULL,
    "restaurant_id" BIGINT NOT NULL,
    "campaign_reference" VARCHAR(191) NOT NULL,
    "status" "restaurant_ad_credit_reservation_status" NOT NULL DEFAULT 'pending',
    "credits_amount" INTEGER NOT NULL DEFAULT 1,
    "reserve_idempotency_key" VARCHAR(191) NOT NULL,
    "consume_idempotency_key" VARCHAR(191),
    "release_idempotency_key" VARCHAR(191),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consumed_at" TIMESTAMPTZ(6),
    "released_at" TIMESTAMPTZ(6),
    CONSTRAINT "restaurant_ad_credit_reservations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "restaurant_ad_credit_res_campaign_ref_unique" ON "restaurant_ad_credit_reservations"("campaign_reference");
CREATE UNIQUE INDEX "restaurant_ad_credit_res_reserve_idem_unique" ON "restaurant_ad_credit_reservations"("reserve_idempotency_key");
CREATE UNIQUE INDEX "restaurant_ad_credit_res_consume_idem_unique" ON "restaurant_ad_credit_reservations"("consume_idempotency_key");
CREATE UNIQUE INDEX "restaurant_ad_credit_res_release_idem_unique" ON "restaurant_ad_credit_reservations"("release_idempotency_key");
CREATE INDEX "restaurant_ad_credit_res_account_status_index" ON "restaurant_ad_credit_reservations"("account_id", "status");
CREATE INDEX "restaurant_ad_credit_res_restaurant_status_index" ON "restaurant_ad_credit_reservations"("restaurant_id", "status");

ALTER TABLE "restaurant_ad_credit_reservations"
  ADD CONSTRAINT "restaurant_ad_credit_reservations_account_id_fkey"
  FOREIGN KEY ("account_id") REFERENCES "restaurant_ad_credit_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "restaurant_ad_credit_transactions" (
    "id" BIGSERIAL NOT NULL,
    "account_id" BIGINT NOT NULL,
    "restaurant_id" BIGINT NOT NULL,
    "kind" "restaurant_ad_credit_transaction_kind" NOT NULL,
    "amount" INTEGER NOT NULL,
    "available_after" INTEGER NOT NULL,
    "reserved_after" INTEGER NOT NULL,
    "idempotency_key" VARCHAR(191) NOT NULL,
    "campaign_reference" VARCHAR(191),
    "reservation_id" BIGINT,
    "created_by_type" VARCHAR(32),
    "created_by_id" BIGINT,
    "note" VARCHAR(255),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "restaurant_ad_credit_transactions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "restaurant_ad_credit_tx_idempotency_unique" ON "restaurant_ad_credit_transactions"("idempotency_key");
CREATE INDEX "restaurant_ad_credit_tx_account_created_index" ON "restaurant_ad_credit_transactions"("account_id", "created_at");
CREATE INDEX "restaurant_ad_credit_tx_restaurant_created_index" ON "restaurant_ad_credit_transactions"("restaurant_id", "created_at");

ALTER TABLE "restaurant_ad_credit_transactions"
  ADD CONSTRAINT "restaurant_ad_credit_transactions_account_id_fkey"
  FOREIGN KEY ("account_id") REFERENCES "restaurant_ad_credit_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "restaurant_ad_credit_transactions"
  ADD CONSTRAINT "restaurant_ad_credit_transactions_reservation_id_fkey"
  FOREIGN KEY ("reservation_id") REFERENCES "restaurant_ad_credit_reservations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Promo Studio business_settings defaults (do not overwrite existing rows)
INSERT INTO "business_settings" ("key", "value", "created_at", "updated_at")
SELECT 'promo_studio_enabled', '0', NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "business_settings" WHERE "key" = 'promo_studio_enabled');

INSERT INTO "business_settings" ("key", "value", "created_at", "updated_at")
SELECT 'promo_studio_default_free_credits', '2', NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "business_settings" WHERE "key" = 'promo_studio_default_free_credits');

INSERT INTO "business_settings" ("key", "value", "created_at", "updated_at")
SELECT 'promo_studio_default_campaign_duration_days', '7', NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "business_settings" WHERE "key" = 'promo_studio_default_campaign_duration_days');

INSERT INTO "business_settings" ("key", "value", "created_at", "updated_at")
SELECT 'promo_studio_max_active_banners', '3', NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "business_settings" WHERE "key" = 'promo_studio_max_active_banners');