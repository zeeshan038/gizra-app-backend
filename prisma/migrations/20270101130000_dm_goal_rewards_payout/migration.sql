-- Reward approval, payout, fulfilment, review and notification state for driver goals.

ALTER TABLE "dm_goal_reward_grants"
    ADD COLUMN "approved_at" TIMESTAMPTZ(6),
    ADD COLUMN "approved_by_admin_id" BIGINT,
    ADD COLUMN "paid_at" TIMESTAMPTZ(6),
    ADD COLUMN "paid_by_admin_id" BIGINT,
    ADD COLUMN "wallet_transaction_id" BIGINT,
    ADD COLUMN "fulfilled_at" TIMESTAMPTZ(6),
    ADD COLUMN "fulfilled_by_admin_id" BIGINT,
    ADD COLUMN "fulfillment_note" TEXT,
    ADD COLUMN "rejected_at" TIMESTAMPTZ(6),
    ADD COLUMN "rejected_by_admin_id" BIGINT,
    ADD COLUMN "rejection_reason" TEXT,
    ADD COLUMN "needs_review" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "review_reason" TEXT,
    ADD COLUMN "flagged_at" TIMESTAMPTZ(6),
    ADD COLUMN "reviewed_at" TIMESTAMPTZ(6),
    ADD COLUMN "reviewed_by_admin_id" BIGINT,
    ADD COLUMN "review_note" TEXT,
    ADD COLUMN "achievement_notified_at" TIMESTAMPTZ(6);

-- Database guarantee that one reward is credited once. The transaction type is new, so no
-- existing row can conflict. Building it briefly blocks writes to wallet_transactions.
CREATE UNIQUE INDEX "wallet_transactions_dm_goal_reward_reference_unique"
    ON "wallet_transactions" ("reference")
    WHERE "transaction_type" = 'dm_goal_reward';
