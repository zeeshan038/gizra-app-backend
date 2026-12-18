import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { BONUS_GRANT_STATUS } from './constants';
import { computeCompetitionRanks, resolveWinnerStatus } from './rankings';
import { israelMonthBoundsForInstant } from './israelMonth';
import { ensureMonthlyZonePeriodForInstant } from './periods';

let timer: NodeJS.Timeout | null = null;
let ticking = false;
const POLL_MS = 60_000;

async function advisoryLockPeriod(tx: Prisma.TransactionClient, periodId: bigint): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dm:monthly:close:${periodId.toString()}`}))`;
}

export async function finalizeEndedMonthlyZonePeriods(now = new Date()): Promise<number> {
  const due = await prisma.dm_monthly_zone_periods.findMany({
    where: {
      finalized_at: null,
      month_ends_at: { lte: now },
      leaderboard_enabled_snapshot: true,
    },
    orderBy: { month_starts_at: 'asc' },
    take: 8,
  });

  let closed = 0;
  for (const period of due) {
    const settings = await prisma.dm_zone_monthly_reward_settings.findUnique({
      where: { zone_id: period.zone_id },
    });
    if (
      settings?.leaderboard_activated_at &&
      period.month_ends_at.getTime() <= settings.leaderboard_activated_at.getTime()
    ) {
      continue;
    }
    if (settings?.leaderboard_activated_at) {
      const activationMonth = israelMonthBoundsForInstant(settings.leaderboard_activated_at);
      if (period.month_starts_at.getTime() < activationMonth.monthStartsAt.getTime()) {
        continue;
      }
    }

    const creditCount = await prisma.dm_monthly_delivery_credits.count({
      where: { period_id: period.id },
    });
    if (creditCount === 0) {
      continue;
    }

    const didFinalize = await prisma.$transaction(async (tx) => {
      await advisoryLockPeriod(tx, period.id);
      const fresh = await tx.dm_monthly_zone_periods.findUnique({ where: { id: period.id } });
      if (!fresh || fresh.finalized_at != null) return false;

      const grouped = await tx.dm_monthly_delivery_credits.groupBy({
        by: ['delivery_man_id'],
        where: { period_id: period.id },
        _count: { _all: true },
      });

      const dmIds = grouped.map((g) => g.delivery_man_id);
      const dms =
        dmIds.length > 0
          ? await tx.delivery_men.findMany({
              where: { id: { in: dmIds } },
              select: { id: true, f_name: true, l_name: true },
            })
          : [];
      const nameMap = new Map(
        dms.map((d) => [d.id, [d.f_name, d.l_name].filter(Boolean).join(' ') || `Courier ${d.id}`])
      );

      const ranked = computeCompetitionRanks(
        grouped.map((g) => ({
          delivery_man_id: g.delivery_man_id,
          delivery_count: g._count._all,
          name: nameMap.get(g.delivery_man_id) ?? `Courier ${g.delivery_man_id}`,
        }))
      );

      const nowInner = new Date();
      await tx.dm_monthly_zone_rankings.deleteMany({ where: { period_id: period.id } });
      for (const r of ranked) {
        await tx.dm_monthly_zone_rankings.create({
          data: {
            period_id: period.id,
            delivery_man_id: BigInt(r.delivery_man_id),
            delivery_count: r.delivery_count,
            rank: r.rank,
            is_tied_first: r.is_tied_first,
          },
        });
      }

      const resolved = resolveWinnerStatus(ranked, fresh.bonus_enabled_snapshot);
      const idempotencyKey = `zone:${fresh.zone_id.toString()}:month:${fresh.month_key}`;

      await tx.dm_monthly_bonus_grants.upsert({
        where: { period_id: period.id },
        create: {
          period_id: period.id,
          delivery_man_id: resolved.winnerDmId != null ? BigInt(resolved.winnerDmId) : null,
          winning_delivery_count: resolved.winningCount,
          bonus_amount_nis: fresh.bonus_amount_nis_snapshot,
          status: resolved.grantStatus,
          idempotency_key: idempotencyKey,
          created_at: nowInner,
          updated_at: nowInner,
        },
        update: {
          updated_at: nowInner,
        },
      });

      await tx.dm_monthly_zone_periods.update({
        where: { id: period.id },
        data: {
          finalized_at: nowInner,
          winner_status: resolved.winnerStatus,
          updated_at: nowInner,
        },
      });

      return true;
    });

    if (didFinalize) closed += 1;
  }

  return closed;
}

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await finalizeEndedMonthlyZonePeriods();
  } catch (e) {
    console.error('[dm-monthly-leaderboard] finalize tick error', e);
  } finally {
    ticking = false;
  }
}

export function startDmMonthlyLeaderboardWorker(): void {
  if (timer) return;
  void tick();
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
}

export function stopDmMonthlyLeaderboardWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

/** Exposed for tests — open current periods for active zones when month rolls. */
export async function ensureOpenMonthlyPeriodsForActiveZones(): Promise<void> {
  const zones = await prisma.dm_zone_monthly_reward_settings.findMany({
    where: { leaderboard_enabled: true },
  });
  const now = new Date();
  for (const z of zones) {
    await ensureMonthlyZonePeriodForInstant(z.zone_id, now);
  }
}