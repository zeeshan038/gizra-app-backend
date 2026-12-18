-- Phase 1: Weekly courier punch-card (performance periods, credits, restrictions, exemptions).
-- Apply to development databases only until product sign-off.

CREATE TABLE "dm_weekly_periods" (
    "id" BIGSERIAL NOT NULL,
    "week_key" VARCHAR(16) NOT NULL,
    "week_starts_at" TIMESTAMPTZ(6) NOT NULL,
    "week_ends_at" TIMESTAMPTZ(6) NOT NULL,
    "target_deliveries" INTEGER NOT NULL,
    "closed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6),

    CONSTRAINT "dm_weekly_periods_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dm_weekly_periods_week_key_key" ON "dm_weekly_periods"("week_key");

CREATE TABLE "dm_weekly_performance" (
    "id" BIGSERIAL NOT NULL,
    "period_id" BIGINT NOT NULL,
    "delivery_man_id" BIGINT NOT NULL,
    "delivery_count" INTEGER NOT NULL DEFAULT 0,
    "target_deliveries" INTEGER NOT NULL,
    "target_met" BOOLEAN NOT NULL DEFAULT false,
    "finalized_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6),

    CONSTRAINT "dm_weekly_performance_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dm_weekly_performance_period_dm_unique" ON "dm_weekly_performance"("period_id", "delivery_man_id");
CREATE INDEX "dm_weekly_performance_delivery_man_id_index" ON "dm_weekly_performance"("delivery_man_id");

CREATE TABLE "dm_weekly_delivery_credits" (
    "id" BIGSERIAL NOT NULL,
    "order_id" BIGINT NOT NULL,
    "delivery_man_id" BIGINT NOT NULL,
    "period_id" BIGINT NOT NULL,
    "delivered_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dm_weekly_delivery_credits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dm_weekly_delivery_credits_order_id_unique" ON "dm_weekly_delivery_credits"("order_id");
CREATE INDEX "dm_weekly_delivery_credits_period_dm_index" ON "dm_weekly_delivery_credits"("period_id", "delivery_man_id");

CREATE TABLE "dm_operational_restrictions" (
    "id" BIGSERIAL NOT NULL,
    "delivery_man_id" BIGINT NOT NULL,
    "restriction_type" VARCHAR(64) NOT NULL,
    "period_id" BIGINT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "locked_at" TIMESTAMPTZ(6) NOT NULL,
    "explanation_text" TEXT,
    "explanation_submitted_at" TIMESTAMPTZ(6),
    "unlocked_at" TIMESTAMPTZ(6),
    "unlocked_by_admin_id" BIGINT,
    "unlock_reason" TEXT,
    "created_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6),

    CONSTRAINT "dm_operational_restrictions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dm_operational_restrictions_dm_type_period_unique" ON "dm_operational_restrictions"("delivery_man_id", "restriction_type", "period_id");
CREATE INDEX "dm_operational_restrictions_dm_active_index" ON "dm_operational_restrictions"("delivery_man_id", "active");

CREATE TABLE "dm_restriction_events" (
    "id" BIGSERIAL NOT NULL,
    "restriction_id" BIGINT,
    "delivery_man_id" BIGINT NOT NULL,
    "event_type" VARCHAR(64) NOT NULL,
    "actor_type" VARCHAR(32) NOT NULL,
    "actor_id" BIGINT,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dm_restriction_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "dm_restriction_events_delivery_man_id_index" ON "dm_restriction_events"("delivery_man_id");

CREATE TABLE "dm_weekly_exemptions" (
    "id" BIGSERIAL NOT NULL,
    "delivery_man_id" BIGINT NOT NULL,
    "reason" VARCHAR(64) NOT NULL,
    "exempt_starts_at" TIMESTAMPTZ(6) NOT NULL,
    "exempt_ends_at" TIMESTAMPTZ(6) NOT NULL,
    "admin_notes" TEXT,
    "created_by_admin_id" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6),

    CONSTRAINT "dm_weekly_exemptions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "dm_weekly_exemptions_delivery_man_id_index" ON "dm_weekly_exemptions"("delivery_man_id");
CREATE INDEX "dm_weekly_exemptions_range_index" ON "dm_weekly_exemptions"("exempt_starts_at", "exempt_ends_at");

ALTER TABLE "dm_weekly_performance" ADD CONSTRAINT "dm_weekly_performance_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "dm_weekly_periods"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "dm_weekly_delivery_credits" ADD CONSTRAINT "dm_weekly_delivery_credits_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "dm_weekly_periods"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "dm_operational_restrictions" ADD CONSTRAINT "dm_operational_restrictions_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "dm_weekly_periods"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "dm_restriction_events" ADD CONSTRAINT "dm_restriction_events_restriction_id_fkey" FOREIGN KEY ("restriction_id") REFERENCES "dm_operational_restrictions"("id") ON DELETE SET NULL ON UPDATE CASCADE;