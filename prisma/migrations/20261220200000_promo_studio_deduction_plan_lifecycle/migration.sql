CREATE TYPE "promo_studio_deduction_plan_status" AS ENUM ('pending', 'finalized', 'released');

ALTER TABLE "promo_studio_disbursement_deduction_plans"
  ADD COLUMN "status" "promo_studio_deduction_plan_status" NOT NULL DEFAULT 'pending',
  ADD COLUMN "finalized_at" TIMESTAMPTZ,
  ADD COLUMN "released_at" TIMESTAMPTZ;

CREATE INDEX "promo_studio_disb_deduction_plan_restaurant_status_idx"
  ON "promo_studio_disbursement_deduction_plans"("restaurant_id", "status");