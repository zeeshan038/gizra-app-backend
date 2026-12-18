-- Phase 2: Monthly zone leaderboard & bonus (Israel calendar months)

CREATE TABLE "dm_zone_monthly_reward_settings" (
    "id" BIGSERIAL NOT NULL,
    "zone_id" BIGINT NOT NULL,
    "leaderboard_enabled" BOOLEAN NOT NULL DEFAULT false,
    "bonus_enabled" BOOLEAN NOT NULL DEFAULT false,
    "bonus_amount_nis" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    "leaderboard_activated_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dm_zone_monthly_reward_settings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dm_zone_monthly_reward_settings_zone_unique" ON "dm_zone_monthly_reward_settings"("zone_id");

CREATE TABLE "dm_monthly_zone_periods" (
    "id" BIGSERIAL NOT NULL,
    "zone_id" BIGINT NOT NULL,
    "month_key" VARCHAR(7) NOT NULL,
    "month_starts_at" TIMESTAMPTZ(6) NOT NULL,
    "month_ends_at" TIMESTAMPTZ(6) NOT NULL,
    "leaderboard_enabled_snapshot" BOOLEAN NOT NULL DEFAULT false,
    "bonus_enabled_snapshot" BOOLEAN NOT NULL DEFAULT false,
    "bonus_amount_nis_snapshot" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    "finalized_at" TIMESTAMPTZ(6),
    "winner_status" VARCHAR(32),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dm_monthly_zone_periods_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dm_monthly_zone_periods_zone_month_unique" ON "dm_monthly_zone_periods"("zone_id", "month_key");
CREATE INDEX "dm_monthly_zone_periods_month_ends_index" ON "dm_monthly_zone_periods"("month_ends_at");

CREATE TABLE "dm_monthly_delivery_credits" (
    "id" BIGSERIAL NOT NULL,
    "order_id" BIGINT NOT NULL,
    "delivery_man_id" BIGINT NOT NULL,
    "zone_id" BIGINT NOT NULL,
    "period_id" BIGINT NOT NULL,
    "delivered_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dm_monthly_delivery_credits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dm_monthly_delivery_credits_order_id_unique" ON "dm_monthly_delivery_credits"("order_id");
CREATE INDEX "dm_monthly_delivery_credits_period_dm_index" ON "dm_monthly_delivery_credits"("period_id", "delivery_man_id");
CREATE INDEX "dm_monthly_delivery_credits_zone_delivered_index" ON "dm_monthly_delivery_credits"("zone_id", "delivered_at");

ALTER TABLE "dm_monthly_delivery_credits" ADD CONSTRAINT "dm_monthly_delivery_credits_period_id_fkey"
  FOREIGN KEY ("period_id") REFERENCES "dm_monthly_zone_periods"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "dm_monthly_zone_rankings" (
    "id" BIGSERIAL NOT NULL,
    "period_id" BIGINT NOT NULL,
    "delivery_man_id" BIGINT NOT NULL,
    "delivery_count" INTEGER NOT NULL DEFAULT 0,
    "rank" INTEGER NOT NULL,
    "is_tied_first" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dm_monthly_zone_rankings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dm_monthly_zone_rankings_period_dm_unique" ON "dm_monthly_zone_rankings"("period_id", "delivery_man_id");
CREATE INDEX "dm_monthly_zone_rankings_period_rank_index" ON "dm_monthly_zone_rankings"("period_id", "rank");

ALTER TABLE "dm_monthly_zone_rankings" ADD CONSTRAINT "dm_monthly_zone_rankings_period_id_fkey"
  FOREIGN KEY ("period_id") REFERENCES "dm_monthly_zone_periods"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "dm_monthly_bonus_grants" (
    "id" BIGSERIAL NOT NULL,
    "period_id" BIGINT NOT NULL,
    "delivery_man_id" BIGINT,
    "winning_delivery_count" INTEGER,
    "bonus_amount_nis" DECIMAL(12,2) NOT NULL,
    "status" VARCHAR(32) NOT NULL,
    "idempotency_key" VARCHAR(64) NOT NULL,
    "approved_by_admin_id" BIGINT,
    "approved_at" TIMESTAMPTZ(6),
    "credited_at" TIMESTAMPTZ(6),
    "wallet_transaction_id" BIGINT,
    "admin_notes" VARCHAR(255),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dm_monthly_bonus_grants_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dm_monthly_bonus_grants_period_unique" ON "dm_monthly_bonus_grants"("period_id");
CREATE UNIQUE INDEX "dm_monthly_bonus_grants_idempotency_unique" ON "dm_monthly_bonus_grants"("idempotency_key");

ALTER TABLE "dm_monthly_bonus_grants" ADD CONSTRAINT "dm_monthly_bonus_grants_period_id_fkey"
  FOREIGN KEY ("period_id") REFERENCES "dm_monthly_zone_periods"("id") ON DELETE CASCADE ON UPDATE CASCADE;