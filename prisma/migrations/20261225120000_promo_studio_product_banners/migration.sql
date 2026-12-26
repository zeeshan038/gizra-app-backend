-- Additive only. Existing campaigns keep NULL banner_source and are treated as legacy.
ALTER TABLE "promo_studio_campaigns"
  ADD COLUMN "supporting_text" VARCHAR(60),
  ADD COLUMN "footer_text" VARCHAR(40),
  ADD COLUMN "language" VARCHAR(5),
  ADD COLUMN "banner_source" VARCHAR(16),
  ADD COLUMN "banner_background_image" VARCHAR(191),
  ADD COLUMN "banner_mentions_discount" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "claimed_discount_type" VARCHAR(20),
  ADD COLUMN "claimed_discount_value" DECIMAL(24,2);
