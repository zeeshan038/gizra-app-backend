CREATE TABLE "dm_zone_weekly_highlight_settings" (
    "id" BIGSERIAL NOT NULL,
    "zone_id" BIGINT NOT NULL,
    "auto_broadcast_enabled" BOOLEAN NOT NULL DEFAULT false,
    "fastest_highlight_enabled" BOOLEAN NOT NULL DEFAULT false,
    "highlights_activated_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dm_zone_weekly_highlight_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "dm_zone_weekly_highlight_settings_zone_unique" ON "dm_zone_weekly_highlight_settings"("zone_id");

CREATE TABLE "dm_weekly_zone_highlights" (
    "id" BIGSERIAL NOT NULL,
    "zone_id" BIGINT NOT NULL,
    "period_id" BIGINT NOT NULL,
    "week_key" VARCHAR(16) NOT NULL,
    "highlight_public_id" VARCHAR(36) NOT NULL,
    "most_deliveries_dm_id" BIGINT,
    "most_deliveries_count" INTEGER,
    "most_deliveries_tie" BOOLEAN NOT NULL DEFAULT false,
    "fastest_order_id" BIGINT,
    "fastest_dm_id" BIGINT,
    "fastest_duration_seconds" INTEGER,
    "fastest_distance_km" DECIMAL(8,3),
    "fastest_highlight_skipped" BOOLEAN NOT NULL DEFAULT false,
    "punch_card_achievers_count" INTEGER NOT NULL DEFAULT 0,
    "calculated_at" TIMESTAMPTZ(6) NOT NULL,
    "published_at" TIMESTAMPTZ(6),
    "broadcast_status" VARCHAR(32) NOT NULL DEFAULT 'calculated',
    "auto_broadcasted" BOOLEAN NOT NULL DEFAULT false,
    "last_broadcast_at" TIMESTAMPTZ(6),
    "last_broadcast_by_admin_id" BIGINT,
    "broadcast_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dm_weekly_zone_highlights_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "dm_weekly_zone_highlights_public_id_unique" ON "dm_weekly_zone_highlights"("highlight_public_id");
CREATE UNIQUE INDEX "dm_weekly_zone_highlights_zone_period_unique" ON "dm_weekly_zone_highlights"("zone_id", "period_id");
CREATE INDEX "dm_weekly_zone_highlights_week_key_index" ON "dm_weekly_zone_highlights"("week_key");

CREATE TABLE "dm_weekly_highlight_acknowledgements" (
    "id" BIGSERIAL NOT NULL,
    "highlight_id" BIGINT NOT NULL,
    "delivery_man_id" BIGINT NOT NULL,
    "acknowledged_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dm_weekly_highlight_acknowledgements_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "dm_weekly_highlight_ack_dm_unique" ON "dm_weekly_highlight_acknowledgements"("highlight_id", "delivery_man_id");
ALTER TABLE "dm_weekly_highlight_acknowledgements" ADD CONSTRAINT "dm_weekly_highlight_ack_highlight_id_fkey"
  FOREIGN KEY ("highlight_id") REFERENCES "dm_weekly_zone_highlights"("id") ON DELETE CASCADE ON UPDATE CASCADE;