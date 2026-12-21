CREATE TABLE "promo_studio_wallet_ad_settlement_entries" (
  "id" BIGSERIAL NOT NULL,
  "restaurant_id" BIGINT NOT NULL,
  "disbursement_detail_id" BIGINT NOT NULL,
  "amount_agorot" INTEGER NOT NULL,
  "idempotency_key" VARCHAR(191) NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "promo_studio_wallet_ad_settlement_entries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "promo_studio_wallet_ad_settlement_detail_unique"
  ON "promo_studio_wallet_ad_settlement_entries"("disbursement_detail_id");
CREATE UNIQUE INDEX "promo_studio_wallet_ad_settlement_idem_unique"
  ON "promo_studio_wallet_ad_settlement_entries"("idempotency_key");