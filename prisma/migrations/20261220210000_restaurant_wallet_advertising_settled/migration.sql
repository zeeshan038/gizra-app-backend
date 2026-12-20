ALTER TABLE "restaurant_wallets"
  ADD COLUMN IF NOT EXISTS "total_advertising_settled" DECIMAL(24, 2) NOT NULL DEFAULT 0;

COMMENT ON COLUMN "restaurant_wallets"."total_advertising_settled" IS
  'Cumulative Promo Studio advertising amounts settled via disbursement (not cash); reduces withdrawable balance.';