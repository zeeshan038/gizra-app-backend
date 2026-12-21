import type { delivery_men, orders } from '@prisma/client';
import { isEligibleOrderForWeeklyCredit } from '../weeklyTarget/eligibility';

/** Same delivery order gates as weekly (delivery, delivered, not POS). */
export function isEligibleOrderForMonthlyCredit(
  order: Pick<orders, 'order_type' | 'order_status'>
): boolean {
  return isEligibleOrderForWeeklyCredit(order);
}

export type DeliveryManMonthlyEligibility = Pick<
  delivery_men,
  'id' | 'type' | 'application_status'
>;

/**
 * Zone-wise approved couriers. Does not require the courier to be online/active at credit time —
 * only account approval (deliveries are attributed to assigned `delivery_man_id`).
 */
export function isDriverEligibleForMonthlyLeaderboard(dm: DeliveryManMonthlyEligibility): boolean {
  if (dm.type !== 'zone_wise') return false;
  if (dm.application_status !== 'approved') return false;
  return true;
}