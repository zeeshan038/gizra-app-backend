import { dm_weekly_periods, Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { getWeeklyTargetConfig } from './config';
import { israelWeekBoundsForInstant } from './israelWeek';

type Tx = Prisma.TransactionClient;

export async function ensureWeeklyPeriodForInstant(
  instant: Date,
  targetDeliveries?: number,
  tx?: Tx
): Promise<dm_weekly_periods> {
  const bounds = israelWeekBoundsForInstant(instant);
  const client = tx ?? prisma;
  const config = targetDeliveries != null ? { targetDeliveries } : await getWeeklyTargetConfig();
  const target = targetDeliveries ?? config.targetDeliveries;

  const existing = await client.dm_weekly_periods.findUnique({
    where: { week_key: bounds.weekKey },
  });
  if (existing) {
    return existing;
  }

  const now = new Date();
  try {
    return await client.dm_weekly_periods.create({
      data: {
        week_key: bounds.weekKey,
        week_starts_at: bounds.weekStartsAt,
        week_ends_at: bounds.weekEndsAt,
        target_deliveries: target,
        created_at: now,
        updated_at: now,
      },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      return client.dm_weekly_periods.findUniqueOrThrow({
        where: { week_key: bounds.weekKey },
      });
    }
    throw e;
  }
}

export async function getCurrentWeeklyPeriod() {
  return ensureWeeklyPeriodForInstant(new Date());
}