/**
 * Distinguishes genuine marketplace pre-orders from ASAP / instant deliveries.
 *
 * Contract (see docs/FLUTTER_SCHEDULE_ORDER.md):
 * - Instant checkout must omit `schedule_at`.
 * - Pre-order checkout sends `schedule_at` for a future slot (validated at place).
 *
 * The `scheduled` DB flag and driver pool window use this helper — not `schedule_at` alone.
 */

/** Placement vs slot gap below this → same-moment / instant (not a pre-order slot). */
export const MARKETPLACE_PREORDER_MIN_LEAD_MS = 60_000;

export type MarketplacePreorderFields = {
  /** When explicitly false, never treat as pre-order (legacy rows). */
  scheduled?: boolean;
  schedule_at: Date | null;
  created_at: Date | null;
};

/**
 * True when the order is a real scheduled delivery (driver 45m window applies).
 * Aligns with vendor `isVendorPreorderRow` / Scheduled tab semantics.
 */
export function isMarketplaceDeliveryPreorder(row: MarketplacePreorderFields): boolean {
  if (row.scheduled === false) return false;
  if (!row.schedule_at || !row.created_at) return false;
  return row.schedule_at.getTime() > row.created_at.getTime() + MARKETPLACE_PREORDER_MIN_LEAD_MS;
}