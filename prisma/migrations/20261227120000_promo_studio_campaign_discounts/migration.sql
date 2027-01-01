-- Additive only. Existing campaigns keep NULL and never change prices.
ALTER TABLE "promo_studio_campaigns"
  ADD COLUMN IF NOT EXISTS "promo_discount_type" VARCHAR(10),
  ADD COLUMN IF NOT EXISTS "promo_discount_value" DECIMAL(10,2),
  ADD COLUMN IF NOT EXISTS "promo_scope" VARCHAR(12);

ALTER TABLE "promo_studio_campaigns"
  DROP CONSTRAINT IF EXISTS "promo_studio_campaigns_discount_check";
ALTER TABLE "promo_studio_campaigns"
  ADD CONSTRAINT "promo_studio_campaigns_discount_check" CHECK (
    ("promo_discount_type" IS NULL AND "promo_discount_value" IS NULL AND "promo_scope" IS NULL)
    OR (
      "promo_discount_type" IS NOT NULL AND "promo_discount_value" IS NOT NULL AND "promo_scope" IS NOT NULL
      AND "promo_discount_type" IN ('percent', 'amount')
      AND "promo_scope" IN ('product', 'restaurant')
      AND "promo_discount_value" > 0
      AND ("promo_discount_type" <> 'percent' OR "promo_discount_value" < 100)
      AND ("promo_scope" <> 'restaurant' OR "promo_discount_type" = 'percent')
    )
  );

ALTER TABLE "order_details"
  ADD COLUMN IF NOT EXISTS "discount_source" VARCHAR(20),
  ADD COLUMN IF NOT EXISTS "promo_campaign_id" BIGINT;
