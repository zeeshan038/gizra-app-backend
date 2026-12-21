import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

export async function incrementWeeklyPerformanceCount(
  tx: Tx,
  periodId: bigint,
  deliveryManId: bigint,
  targetDeliveries: number
): Promise<void> {
  const now = new Date();
  await tx.dm_weekly_performance.upsert({
    where: {
      period_id_delivery_man_id: {
        period_id: periodId,
        delivery_man_id: deliveryManId,
      },
    },
    create: {
      period_id: periodId,
      delivery_man_id: deliveryManId,
      delivery_count: 1,
      target_deliveries: targetDeliveries,
      target_met: 1 >= targetDeliveries,
      created_at: now,
      updated_at: now,
    },
    update: {
      delivery_count: { increment: 1 },
      updated_at: now,
    },
  });

  const row = await tx.dm_weekly_performance.findUniqueOrThrow({
    where: {
      period_id_delivery_man_id: {
        period_id: periodId,
        delivery_man_id: deliveryManId,
      },
    },
  });
  if (row.delivery_count >= row.target_deliveries && !row.target_met) {
    await tx.dm_weekly_performance.update({
      where: { id: row.id },
      data: { target_met: true, updated_at: now },
    });
  }
}