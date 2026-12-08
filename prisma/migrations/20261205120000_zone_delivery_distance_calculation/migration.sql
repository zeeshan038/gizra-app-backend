-- Per-zone delivery distance method (NULL = legacy Google Routes driving distance).
ALTER TABLE "zones"
  ADD COLUMN IF NOT EXISTS "delivery_distance_calculation_method" VARCHAR(32);

ALTER TABLE "zones"
  ADD COLUMN IF NOT EXISTS "road_distance_multiplier" DOUBLE PRECISION DEFAULT 1.25;