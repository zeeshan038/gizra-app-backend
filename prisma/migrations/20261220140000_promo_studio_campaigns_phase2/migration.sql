-- Phase 2: Promo Studio promotional campaigns (additive)

CREATE TYPE "promo_studio_campaign_status" AS ENUM (
  'draft',
  'pending',
  'active',
  'rejected',
  'expired'
);

CREATE TABLE "promo_studio_campaigns" (
    "id" BIGSERIAL NOT NULL,
    "restaurant_id" BIGINT NOT NULL,
    "headline" VARCHAR(35) NOT NULL,
    "dish_image" VARCHAR(191),
    "banner_image" VARCHAR(191),
    "duration_days" INTEGER NOT NULL DEFAULT 7,
    "status" "promo_studio_campaign_status" NOT NULL DEFAULT 'draft',
    "credit_reservation_reference" VARCHAR(191) NOT NULL,
    "credit_reservation_id" BIGINT,
    "submitted_at" TIMESTAMPTZ(6),
    "approved_at" TIMESTAMPTZ(6),
    "rejected_at" TIMESTAMPTZ(6),
    "starts_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6),
    "rejection_reason" VARCHAR(500),
    "is_pinned" BOOLEAN NOT NULL DEFAULT false,
    "impressions_count" BIGINT NOT NULL DEFAULT 0,
    "clicks_count" BIGINT NOT NULL DEFAULT 0,
    "approved_by_admin_id" BIGINT,
    "rejected_by_admin_id" BIGINT,
    "submission_admin_notified_at" TIMESTAMPTZ(6),
    "submission_notify_event_id" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "promo_studio_campaigns_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "promo_studio_campaigns_credit_ref_unique" ON "promo_studio_campaigns"("credit_reservation_reference");
CREATE UNIQUE INDEX "promo_studio_campaigns_notify_event_unique" ON "promo_studio_campaigns"("submission_notify_event_id");
CREATE INDEX "promo_studio_campaigns_restaurant_status_index" ON "promo_studio_campaigns"("restaurant_id", "status");
CREATE INDEX "promo_studio_campaigns_status_expires_index" ON "promo_studio_campaigns"("status", "expires_at");
CREATE INDEX "promo_studio_campaigns_pinned_status_index" ON "promo_studio_campaigns"("is_pinned", "status");