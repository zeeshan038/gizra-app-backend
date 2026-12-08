-- App Feedback & Review Prompts tables (additive — does not touch reviews or d_m_reviews)

CREATE TABLE "app_feedback" (
    "id"          BIGSERIAL PRIMARY KEY,
    "user_id"     BIGINT NOT NULL,
    "rating"      INTEGER NOT NULL CHECK ("rating" BETWEEN 1 AND 5),
    "comment"     TEXT,
    "platform"    VARCHAR(16) NOT NULL,
    "app_version" VARCHAR(32),
    "status"      VARCHAR(20) NOT NULL DEFAULT 'pending',
    "resolved_at" TIMESTAMPTZ,
    "resolved_by" BIGINT,
    "created_at"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updated_at"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT "app_feedback_user_id_key" UNIQUE ("user_id")
);

CREATE INDEX "app_feedback_rating_created_idx"  ON "app_feedback" ("rating", "created_at" DESC);
CREATE INDEX "app_feedback_status_created_idx"  ON "app_feedback" ("status", "created_at" DESC);

-- Tracks each native store review prompt shown to a customer (cooldown enforcement).
CREATE TABLE "app_review_prompts" (
    "id"          BIGSERIAL PRIMARY KEY,
    "user_id"     BIGINT NOT NULL,
    "platform"    VARCHAR(16) NOT NULL,
    "prompted_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX "app_review_prompts_user_prompted_idx" ON "app_review_prompts" ("user_id", "prompted_at" DESC);
