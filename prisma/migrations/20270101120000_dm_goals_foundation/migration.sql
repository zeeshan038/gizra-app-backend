-- Driver Goals & Rewards foundation. Additive only: new tables, no changes to existing ones.

CREATE TABLE "dm_goals" (
    "id" BIGSERIAL NOT NULL,
    "name" VARCHAR(191) NOT NULL,
    "description" TEXT,
    "period_type" VARCHAR(16) NOT NULL,
    "target_deliveries" INTEGER NOT NULL,
    "reward_type" VARCHAR(16) NOT NULL,
    "reward_amount_nis" DECIMAL(12,2),
    "reward_title" VARCHAR(191),
    "reward_description" TEXT,
    "all_zones" BOOLEAN NOT NULL DEFAULT true,
    "start_date" VARCHAR(10) NOT NULL,
    "end_date" VARCHAR(10) NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT false,
    "enabled_at" TIMESTAMPTZ(6),
    "recalculate_requested_at" TIMESTAMPTZ(6),
    "created_by_admin_id" BIGINT NOT NULL,
    "updated_by_admin_id" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dm_goals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dm_goals_period_type_check" CHECK ("period_type" IN ('weekly','monthly','quarterly','half_yearly')),
    CONSTRAINT "dm_goals_target_check" CHECK ("target_deliveries" > 0),
    CONSTRAINT "dm_goals_reward_check" CHECK (
        ("reward_type" = 'cash' AND "reward_amount_nis" > 0) OR
        ("reward_type" = 'custom' AND "reward_title" IS NOT NULL)
    )
);

CREATE TABLE "dm_goal_zones" (
    "id" BIGSERIAL NOT NULL,
    "goal_id" BIGINT NOT NULL,
    "zone_id" BIGINT NOT NULL,
    CONSTRAINT "dm_goal_zones_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dm_goal_zones_goal_id_fkey" FOREIGN KEY ("goal_id")
        REFERENCES "dm_goals"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "dm_goal_zones_goal_zone_unique" ON "dm_goal_zones"("goal_id", "zone_id");

CREATE TABLE "dm_goal_delivery_credits" (
    "id" BIGSERIAL NOT NULL,
    "order_id" BIGINT NOT NULL,
    "delivery_man_id" BIGINT NOT NULL,
    "zone_id" BIGINT,
    "delivered_at" TIMESTAMPTZ(6) NOT NULL,
    "reversed_at" TIMESTAMPTZ(6),
    "reversal_reason" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dm_goal_delivery_credits_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "dm_goal_delivery_credits_order_id_unique" ON "dm_goal_delivery_credits"("order_id");
CREATE INDEX "dm_goal_delivery_credits_dm_delivered_index" ON "dm_goal_delivery_credits"("delivery_man_id", "delivered_at");
CREATE INDEX "dm_goal_delivery_credits_delivered_index" ON "dm_goal_delivery_credits"("delivered_at");

CREATE TABLE "dm_goal_progress" (
    "id" BIGSERIAL NOT NULL,
    "goal_id" BIGINT NOT NULL,
    "delivery_man_id" BIGINT NOT NULL,
    "period_key" VARCHAR(16) NOT NULL,
    "period_starts_at" TIMESTAMPTZ(6) NOT NULL,
    "period_ends_at" TIMESTAMPTZ(6) NOT NULL,
    "delivery_count" INTEGER NOT NULL DEFAULT 0,
    "target_deliveries" INTEGER NOT NULL,
    "achieved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dm_goal_progress_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dm_goal_progress_goal_id_fkey" FOREIGN KEY ("goal_id")
        REFERENCES "dm_goals"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "dm_goal_progress_goal_dm_period_unique" ON "dm_goal_progress"("goal_id", "delivery_man_id", "period_key");
CREATE INDEX "dm_goal_progress_dm_index" ON "dm_goal_progress"("delivery_man_id");

CREATE TABLE "dm_goal_reward_grants" (
    "id" BIGSERIAL NOT NULL,
    "goal_id" BIGINT NOT NULL,
    "delivery_man_id" BIGINT NOT NULL,
    "period_key" VARCHAR(16) NOT NULL,
    "reward_type" VARCHAR(16) NOT NULL,
    "reward_amount_nis" DECIMAL(12,2),
    "reward_title" VARCHAR(191),
    "status" VARCHAR(16) NOT NULL DEFAULT 'pending',
    "achieved_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dm_goal_reward_grants_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dm_goal_reward_grants_goal_id_fkey" FOREIGN KEY ("goal_id")
        REFERENCES "dm_goals"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "dm_goal_reward_grants_goal_dm_period_unique" ON "dm_goal_reward_grants"("goal_id", "delivery_man_id", "period_key");
CREATE INDEX "dm_goal_reward_grants_status_index" ON "dm_goal_reward_grants"("status");
