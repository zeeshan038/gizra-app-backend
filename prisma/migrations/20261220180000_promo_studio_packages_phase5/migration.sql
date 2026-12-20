-- Phase 5: Advertising packages, purchases, settlement deduction tracking

ALTER TYPE "restaurant_ad_credit_transaction_kind" ADD VALUE IF NOT EXISTS 'package_purchase';

CREATE TYPE "promo_studio_package_purchase_status" AS ENUM (
  'pending_approval',
  'approved',
  'rejected',
  'cancelled'
);

CREATE TABLE "promo_studio_ad_packages" (
  "id" BIGSERIAL NOT NULL,
  "slug" VARCHAR(64) NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "credits" INTEGER NOT NULL,
  "net_price_agorot" INTEGER NOT NULL DEFAULT 0,
  "is_most_popular" BOOLEAN NOT NULL DEFAULT false,
  "is_free_trial" BOOLEAN NOT NULL DEFAULT false,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "promo_studio_ad_packages_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "promo_studio_ad_packages_slug_unique" ON "promo_studio_ad_packages"("slug");

CREATE TABLE "promo_studio_package_purchases" (
  "id" BIGSERIAL NOT NULL,
  "restaurant_id" BIGINT NOT NULL,
  "package_id" BIGINT NOT NULL,
  "idempotency_key" VARCHAR(191) NOT NULL,
  "status" "promo_studio_package_purchase_status" NOT NULL DEFAULT 'pending_approval',
  "package_slug" VARCHAR(64) NOT NULL,
  "package_name" VARCHAR(120) NOT NULL,
  "credits" INTEGER NOT NULL,
  "net_price_agorot" INTEGER NOT NULL,
  "vat_rate_bps" INTEGER NOT NULL,
  "vat_amount_agorot" INTEGER NOT NULL,
  "total_agorot" INTEGER NOT NULL,
  "remaining_deduction_agorot" INTEGER NOT NULL DEFAULT 0,
  "settlement_consent_at" TIMESTAMPTZ NOT NULL,
  "approved_at" TIMESTAMPTZ,
  "rejected_at" TIMESTAMPTZ,
  "rejection_reason" VARCHAR(500),
  "approved_by_admin_id" BIGINT,
  "credit_grant_idempotency_key" VARCHAR(191),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "promo_studio_package_purchases_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "promo_studio_package_purchases_idem_unique"
  ON "promo_studio_package_purchases"("idempotency_key");
CREATE UNIQUE INDEX "promo_studio_package_purchases_grant_idem_unique"
  ON "promo_studio_package_purchases"("credit_grant_idempotency_key");
CREATE INDEX "promo_studio_package_purchases_restaurant_status_idx"
  ON "promo_studio_package_purchases"("restaurant_id", "status");

ALTER TABLE "promo_studio_package_purchases"
  ADD CONSTRAINT "promo_studio_package_purchases_package_id_fkey"
  FOREIGN KEY ("package_id") REFERENCES "promo_studio_ad_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "promo_studio_disbursement_deduction_plans" (
  "id" BIGSERIAL NOT NULL,
  "disbursement_detail_id" BIGINT NOT NULL,
  "restaurant_id" BIGINT NOT NULL,
  "gross_payout_agorot" INTEGER NOT NULL,
  "planned_deduction_agorot" INTEGER NOT NULL,
  "net_payout_agorot" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "promo_studio_disbursement_deduction_plans_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "promo_studio_disb_deduction_plan_detail_unique"
  ON "promo_studio_disbursement_deduction_plans"("disbursement_detail_id");

CREATE TABLE "promo_studio_settlement_deduction_allocations" (
  "id" BIGSERIAL NOT NULL,
  "idempotency_key" VARCHAR(191) NOT NULL,
  "restaurant_id" BIGINT NOT NULL,
  "purchase_id" BIGINT NOT NULL,
  "disbursement_detail_id" BIGINT NOT NULL,
  "amount_agorot" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "promo_studio_settlement_deduction_allocations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "promo_studio_settlement_deduction_alloc_idem_unique"
  ON "promo_studio_settlement_deduction_allocations"("idempotency_key");
CREATE INDEX "promo_studio_settlement_deduction_alloc_restaurant_idx"
  ON "promo_studio_settlement_deduction_allocations"("restaurant_id", "created_at" DESC);

ALTER TABLE "promo_studio_settlement_deduction_allocations"
  ADD CONSTRAINT "promo_studio_settlement_deduction_alloc_purchase_fkey"
  FOREIGN KEY ("purchase_id") REFERENCES "promo_studio_package_purchases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "promo_studio_ad_packages" ("slug", "name", "credits", "net_price_agorot", "is_most_popular", "is_free_trial", "is_active", "sort_order")
VALUES
  ('free_trial', 'Free Trial', 2, 0, false, true, true, 10),
  ('single_boost', 'Single Boost', 1, 17900, false, false, true, 20),
  ('growth_pack', 'Growth Pack', 4, 54900, true, false, true, 30),
  ('vip_partner', 'VIP Partner', 10, 119000, false, false, true, 40)
ON CONFLICT ("slug") DO NOTHING;