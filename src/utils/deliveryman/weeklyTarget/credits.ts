import type { orders } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { getWeeklyTargetConfig } from './config';
import {
  isDriverApprovedForWork,
  isDriverInWeeklyProgram,
  isEligibleOrderForWeeklyCredit,
  driverCountsDeliveriesInPeriod,
} from './eligibility';
import { ensureWeeklyPeriodForInstant } from './periods';
import { incrementWeeklyPerformanceCount } from './performance';

type Tx = Prisma.TransactionClient;

/**
 * Credit one delivery toward the Israel week of `delivered` timestamp.
 * Idempotent per order (global unique on order_id).
 */
export async function creditWeeklyDeliveryIfEligible(
  tx: Tx,
  order: orders
): Promise<{ credited: boolean }> {
  if (!isEligibleOrderForWeeklyCredit(order)) return { credited: false };
  if (order.delivery_man_id == null || order.delivered == null) return { credited: false };

  const config = await getWeeklyTargetConfig();
  if (!config.featureEnabled) return { credited: false };

  const dm = await tx.delivery_men.findUnique({
    where: { id: BigInt(Number(order.delivery_man_id)) },
    select: {
      id: true,
      type: true,
      earning: true,
      application_status: true,
      status: true,
      created_at: true,
      zone_id: true,
    },
  });
  if (!dm || !isDriverInWeeklyProgram(dm)) return { credited: false };
  if (!isDriverApprovedForWork(dm)) return { credited: false };

  const period = await ensureWeeklyPeriodForInstant(order.delivered, config.targetDeliveries, tx);

  if (
    !driverCountsDeliveriesInPeriod(dm, period.week_starts_at, period.week_ends_at)
  ) {
    return { credited: false };
  }

  const dmId = dm.id;
  const deliveredAt = order.delivered;

  // ON CONFLICT DO NOTHING: catching a unique violation would leave the Postgres
  // transaction aborted (25P02) and roll back the whole delivery.
  const inserted = await tx.dm_weekly_delivery_credits.createMany({
    data: [
      {
        order_id: order.id,
        delivery_man_id: dmId,
        period_id: period.id,
        delivered_at: deliveredAt,
      },
    ],
    skipDuplicates: true,
  });
  if (inserted.count === 0) {
    const existing = await tx.dm_weekly_delivery_credits.findUnique({
      where: { order_id: order.id },
      select: { id: true },
    });
    // Only "this order is already credited" is expected. Any other conflict must surface.
    if (!existing) {
      throw new Error(`[dm-weekly] credit insert conflicted for order ${order.id} but none exists`);
    }
    return { credited: false };
  }

  await incrementWeeklyPerformanceCount(
    tx,
    period.id,
    dmId,
    period.target_deliveries
  );

  return { credited: true };
}