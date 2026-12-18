import type { orders } from '@prisma/client';
import { Prisma } from '@prisma/client';
import {
  isDriverEligibleForMonthlyLeaderboard,
  isEligibleOrderForMonthlyCredit,
} from './eligibility';
import { ensureMonthlyZonePeriodForInstant } from './periods';

type Tx = Prisma.TransactionClient;

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

async function resolveOrderZoneId(tx: Tx, order: orders): Promise<bigint | null> {
  if (order.zone_id != null) {
    return BigInt(Number(order.zone_id));
  }
  const restaurant = await tx.restaurants.findFirst({
    where: { id: BigInt(Number(order.restaurant_id)) },
    select: { zone_id: true },
  });
  if (restaurant?.zone_id != null) {
    return BigInt(Number(restaurant.zone_id));
  }
  return null;
}

/**
 * Credit one delivery toward monthly zone leaderboard for Israel month of `delivered`.
 * Independent of weekly punch-card feature. Idempotent per order_id.
 */
export async function creditMonthlyDeliveryIfEligible(
  tx: Tx,
  order: orders
): Promise<{ credited: boolean }> {
  if (!isEligibleOrderForMonthlyCredit(order)) return { credited: false };
  if (order.delivery_man_id == null || order.delivered == null) return { credited: false };

  const zoneId = await resolveOrderZoneId(tx, order);
  if (zoneId == null) return { credited: false };

  const period = await ensureMonthlyZonePeriodForInstant(zoneId, order.delivered, tx);
  if (!period?.leaderboard_enabled_snapshot) return { credited: false };

  const dm = await tx.delivery_men.findUnique({
    where: { id: BigInt(Number(order.delivery_man_id)) },
    select: {
      id: true,
      type: true,
      application_status: true,
    },
  });
  if (!dm || !isDriverEligibleForMonthlyLeaderboard(dm)) return { credited: false };

  try {
    await tx.dm_monthly_delivery_credits.create({
      data: {
        order_id: order.id,
        delivery_man_id: dm.id,
        zone_id: zoneId,
        period_id: period.id,
        delivered_at: order.delivered,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) return { credited: false };
    throw e;
  }

  return { credited: true };
}