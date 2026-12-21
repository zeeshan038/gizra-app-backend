import type { delivery_men, orders } from '@prisma/client';
import prisma from '../../../config/database';
import { firstCountingWeekStartsAtForRegistration } from './israelWeek';

export type DeliveryManWeeklyEligibility = Pick<
  delivery_men,
  'id' | 'type' | 'earning' | 'application_status' | 'status' | 'created_at'
> & { zone_id?: delivery_men['zone_id'] | null };

export function isEligibleOrderForWeeklyCredit(order: Pick<orders, 'order_type' | 'order_status'>): boolean {
  if (order.order_type === 'pos') return false;
  if (order.order_type !== 'delivery') return false;
  if (order.order_status !== 'delivered') return false;
  return true;
}

/** Program scope: freelance zone-wise couriers only (Phase 1 conservative default). */
export function isDriverInWeeklyProgram(dm: DeliveryManWeeklyEligibility): boolean {
  if (dm.type !== 'zone_wise') return false;
  if (dm.earning === false) return false;
  return true;
}

export function isDriverApprovedForWork(dm: DeliveryManWeeklyEligibility): boolean {
  return dm.application_status === 'approved' && dm.status === true;
}

export function driverFirstCountingWeekStartsAt(dm: DeliveryManWeeklyEligibility): Date | null {
  if (!dm.created_at) return null;
  return firstCountingWeekStartsAtForRegistration(dm.created_at);
}

export function driverCountsDeliveriesInPeriod(
  dm: DeliveryManWeeklyEligibility,
  periodStartsAt: Date,
  _periodEndsAt: Date
): boolean {
  const firstWeek = driverFirstCountingWeekStartsAt(dm);
  if (firstWeek == null) return false;
  return periodStartsAt.getTime() >= firstWeek.getTime();
}

export async function isDriverExemptForPeriod(
  deliveryManId: number | bigint,
  periodStartsAt: Date,
  periodEndsAt: Date
): Promise<boolean> {
  const row = await prisma.dm_weekly_exemptions.findFirst({
    where: {
      delivery_man_id: BigInt(deliveryManId),
      exempt_starts_at: { lt: periodEndsAt },
      exempt_ends_at: { gt: periodStartsAt },
    },
    select: { id: true },
  });
  return row != null;
}

/** Conservative: exclude from close/lock if never approved during the period window. */
export async function wasDriverApprovedDuringPeriod(
  dm: DeliveryManWeeklyEligibility,
  periodStartsAt: Date,
  periodEndsAt: Date
): Promise<boolean> {
  if (!dm.created_at || dm.created_at.getTime() >= periodEndsAt.getTime()) {
    return false;
  }
  if (dm.application_status === 'approved' && dm.status) {
    return true;
  }
  if (dm.application_status === 'approved') {
    return true;
  }
  return false;
}