-- Phase 3: Promo Studio AI banner generation (additive)

ALTER TABLE "promo_studio_campaigns"
  ADD COLUMN "menu_food_id" BIGINT,
  ADD COLUMN "dish_image_source" VARCHAR(32),
  ADD COLUMN "banner_generation_model" VARCHAR(64),
  ADD COLUMN "banner_generated_at" TIMESTAMPTZ(6);

CREATE TABLE "promo_studio_banner_generations" (
    "id" BIGSERIAL NOT NULL,
    "restaurant_id" BIGINT NOT NULL,
    "campaign_id" BIGINT NOT NULL,
    "model" VARCHAR(64),
    "status" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "promo_studio_banner_generations_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "promo_studio_banner_generations"
  ADD CONSTRAINT "promo_studio_banner_generations_campaign_id_fkey"
  FOREIGN KEY ("campaign_id") REFERENCES "promo_studio_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "promo_studio_banner_gen_restaurant_created_idx"
  ON "promo_studio_banner_generations"("restaurant_id", "created_at" DESC);

CREATE INDEX "promo_studio_banner_gen_campaign_created_idx"
  ON "promo_studio_banner_generations"("campaign_id", "created_at" DESC);