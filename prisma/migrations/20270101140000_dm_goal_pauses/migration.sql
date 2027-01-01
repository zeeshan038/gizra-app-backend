-- Intervals during which an individual goal was disabled. Deliveries inside them never count.

CREATE TABLE "dm_goal_pauses" (
    "id" BIGSERIAL NOT NULL,
    "goal_id" BIGINT NOT NULL,
    "paused_at" TIMESTAMPTZ(6) NOT NULL,
    "resumed_at" TIMESTAMPTZ(6),
    CONSTRAINT "dm_goal_pauses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dm_goal_pauses_goal_id_fkey" FOREIGN KEY ("goal_id")
        REFERENCES "dm_goals"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "dm_goal_pauses_goal_index" ON "dm_goal_pauses"("goal_id");
-- A goal can have only one interval still open.
CREATE UNIQUE INDEX "dm_goal_pauses_one_open_unique" ON "dm_goal_pauses"("goal_id") WHERE "resumed_at" IS NULL;

-- Goals already enabled once and now disabled (only possible where the earlier migrations were in use).
INSERT INTO "dm_goal_pauses" ("goal_id", "paused_at")
SELECT "id", "updated_at" FROM "dm_goals" WHERE NOT "is_enabled" AND "enabled_at" IS NOT NULL;
