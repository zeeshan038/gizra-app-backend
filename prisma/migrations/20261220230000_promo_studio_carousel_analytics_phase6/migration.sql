-- Phase 6: consumer carousel analytics deduplication audit trail
CREATE TYPE "promo_studio_carousel_event_type" AS ENUM ('impression', 'click');

CREATE TABLE "promo_studio_carousel_analytics_events" (
    "id" BIGSERIAL NOT NULL,
    "campaign_id" BIGINT NOT NULL,
    "event_type" "promo_studio_carousel_event_type" NOT NULL,
    "event_key" VARCHAR(191) NOT NULL,
    "carousel_session_id" VARCHAR(64) NOT NULL,
    "client_session" VARCHAR(128),
    "client_event_id" VARCHAR(128) NOT NULL,
    "user_id" BIGINT,
    "guest_id" BIGINT,
    "zone_id" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promo_studio_carousel_analytics_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "promo_studio_carousel_analytics_event_key_unique"
  ON "promo_studio_carousel_analytics_events"("event_key");

CREATE INDEX "promo_studio_carousel_analytics_campaign_created_idx"
  ON "promo_studio_carousel_analytics_events"("campaign_id", "created_at" DESC);

CREATE INDEX "promo_studio_carousel_analytics_session_created_idx"
  ON "promo_studio_carousel_analytics_events"("carousel_session_id", "created_at" DESC);