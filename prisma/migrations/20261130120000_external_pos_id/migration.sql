-- Optional partner POS / kitchen codes for catalog mapping
ALTER TABLE "food"
  ADD COLUMN IF NOT EXISTS "external_pos_id" VARCHAR(191);

ALTER TABLE "add_ons"
  ADD COLUMN IF NOT EXISTS "external_pos_id" VARCHAR(191);

ALTER TABLE "variation_options"
  ADD COLUMN IF NOT EXISTS "external_pos_id" VARCHAR(191);
