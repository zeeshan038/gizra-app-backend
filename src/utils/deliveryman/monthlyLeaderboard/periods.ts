import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { israelMonthBoundsForInstant } from './israelMonth';
type Tx = Prisma.TransactionClient;

export async function ensureMonthlyZonePeriodForInstant(
  zoneId: bigint,
  deliveredAt: Date,
  tx?: Tx
): Promise<{ id: bigint; leaderboard_enabled_snapshot: boolean } | null> {
  const db = tx ?? prisma;
  const bounds = israelMonthBoundsForInstant(deliveredAt);
  const settings = await db.dm_zone_monthly_reward_settings.findUnique({
    where: { zone_id: zoneId },
  });

  const leaderboardEnabled = settings?.leaderboard_enabled ?? false;
  if (!leaderboardEnabled) return null;

  if (
    settings?.leaderboard_activated_at &&
    bounds.monthEndsAt.getTime() <= settings.leaderboard_activated_at.getTime()
  ) {
    return null;
  }

  const now = new Date();
  const bonusAmount = settings?.bonus_amount_nis ?? new Prisma.Decimal(0);

  const period = await db.dm_monthly_zone_periods.upsert({
    where: {
      zone_id_month_key: {
        zone_id: zoneId,
        month_key: bounds.monthKey,
      },
    },
    create: {
      zone_id: zoneId,
      month_key: bounds.monthKey,
      month_starts_at: bounds.monthStartsAt,
      month_ends_at: bounds.monthEndsAt,
      leaderboard_enabled_snapshot: leaderboardEnabled,
      bonus_enabled_snapshot: settings?.bonus_enabled ?? false,
      bonus_amount_nis_snapshot: bonusAmount,
      created_at: now,
      updated_at: now,
    },
    update: {
      updated_at: now,
    },
  });

  return {
    id: period.id,
    leaderboard_enabled_snapshot: period.leaderboard_enabled_snapshot,
  };
}

export async function resolveMonthlyPeriod(zoneId: number, monthKey?: string) {
  if (monthKey?.trim()) {
    const period = await prisma.dm_monthly_zone_periods.findUnique({
      where: {
        zone_id_month_key: {
          zone_id: BigInt(zoneId),
          month_key: monthKey.trim(),
        },
      },
      include: { bonus_grant: true },
    });
    return period;
  }
  const bounds = israelMonthBoundsForInstant(new Date());
  return prisma.dm_monthly_zone_periods.findUnique({
    where: {
      zone_id_month_key: {
        zone_id: BigInt(zoneId),
        month_key: bounds.monthKey,
      },
    },
    include: { bonus_grant: true },
  });
}

export async function getCurrentMonthBounds() {
  return israelMonthBoundsForInstant(new Date());
}