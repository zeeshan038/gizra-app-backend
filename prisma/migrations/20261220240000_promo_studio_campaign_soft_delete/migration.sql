ALTER TABLE "promo_studio_campaigns"
  ADD COLUMN "deleted_at" TIMESTAMPTZ(6),
  ADD COLUMN "deleted_by_id" BIGINT,
  ADD COLUMN "deleted_by_actor" VARCHAR(16),
  ADD COLUMN "deletion_reason" VARCHAR(500),
  ADD COLUMN "ended_early_at" TIMESTAMPTZ(6);

CREATE INDEX "promo_studio_campaigns_deleted_at_idx"
  ON "promo_studio_campaigns"("deleted_at");

CREATE INDEX "promo_studio_campaigns_not_deleted_status_idx"
  ON "promo_studio_campaigns"("status", "expires_at")
  WHERE "deleted_at" IS NULL;