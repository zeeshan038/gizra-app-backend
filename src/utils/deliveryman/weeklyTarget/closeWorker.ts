import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { getWeeklyTargetConfig } from './config';
import { firstEnforceableWeekStartsAt } from './israelWeek';
import {
  driverCountsDeliveriesInPeriod,
  wasDriverApprovedDuringPeriod,
  isDriverExemptForPeriod,
  isDriverInWeeklyProgram,
} from './eligibility';
import { ensureWeeklyPeriodForInstant } from './periods';
import {
  createWeeklyTargetRestriction,
  emitWeeklyRestrictionLocked,
} from './restrictions';

let timer: NodeJS.Timeout | null = null;
let ticking = false;

const POLL_MS = 60_000;

async function advisoryLockPeriod(tx: Prisma.TransactionClient, periodId: bigint): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dm:weekly:close:${periodId.toString()}`}))`;
}

async function reconcilePerformanceRow(
  tx: Prisma.TransactionClient,
  periodId: bigint,
  deliveryManId: bigint,
  target: number
): Promise<{ delivery_count: number; target_met: boolean }> {
  const credited = await tx.dm_weekly_delivery_credits.count({
    where: { period_id: periodId, delivery_man_id: deliveryManId },
  });
  const now = new Date();
  const row = await tx.dm_weekly_performance.upsert({
    where: {
      period_id_delivery_man_id: {
        period_id: periodId,
        delivery_man_id: deliveryManId,
      },
    },
    create: {
      period_id: periodId,
      delivery_man_id: deliveryManId,
      delivery_count: credited,
      target_deliveries: target,
      target_met: credited >= target,
      finalized_at: now,
      created_at: now,
      updated_at: now,
    },
    update: {
      delivery_count: credited,
      target_met: credited >= target,
      finalized_at: now,
      updated_at: now,
    },
  });
  return { delivery_count: row.delivery_count, target_met: row.target_met };
}

export async function closeEndedWeeklyPeriods(now = new Date()): Promise<number> {
  const config = await getWeeklyTargetConfig();
  if (!config.featureEnabled) {
    return 0;
  }

  const due = await prisma.dm_weekly_periods.findMany({
    where: {
      closed_at: null,
      week_ends_at: { lte: now },
    },
    orderBy: { week_starts_at: 'asc' },
    take: 4,
  });

  let closed = 0;
  for (const period of due) {
    const lockedDmIds: number[] = [];
    const didClose = await prisma.$transaction(async (tx) => {
      await advisoryLockPeriod(tx, period.id);
      const fresh = await tx.dm_weekly_periods.findUnique({ where: { id: period.id } });
      if (!fresh || fresh.closed_at != null) return false;

      const enforceable =
        config.featureActivatedAt != null &&
        fresh.week_starts_at.getTime() >=
          firstEnforceableWeekStartsAt(config.featureActivatedAt).getTime();

      const creditDmIds = await tx.dm_weekly_delivery_credits.findMany({
        where: { period_id: period.id },
        distinct: ['delivery_man_id'],
        select: { delivery_man_id: true },
      });

      const candidateIds = new Set<bigint>(creditDmIds.map((r) => r.delivery_man_id));

      const programDms = await tx.delivery_men.findMany({
        where: { type: 'zone_wise', earning: true, application_status: 'approved' },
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

      for (const dm of programDms) {
        if (!isDriverInWeeklyProgram(dm)) continue;
        if (!driverCountsDeliveriesInPeriod(dm, fresh.week_starts_at, fresh.week_ends_at)) {
          continue;
        }
        const approved = await wasDriverApprovedDuringPeriod(
          dm,
          fresh.week_starts_at,
          fresh.week_ends_at
        );
        if (!approved) continue;
        candidateIds.add(dm.id);
      }

      const exemptCache = new Map<string, boolean>();

      for (const dmId of candidateIds) {
        const dm = programDms.find((d) => d.id === dmId);
        if (!dm) {
          const loaded = await tx.delivery_men.findUnique({
            where: { id: dmId },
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
          if (!loaded || !isDriverInWeeklyProgram(loaded)) continue;
        }
        const stats = await reconcilePerformanceRow(
          tx,
          period.id,
          dmId,
          fresh.target_deliveries
        );

        if (!enforceable || !config.enforcementEnabled) continue;
        if (stats.target_met) continue;

        const exemptKey = dmId.toString();
        let exempt = exemptCache.get(exemptKey);
        if (exempt === undefined) {
          exempt = await isDriverExemptForPeriod(dmId, fresh.week_starts_at, fresh.week_ends_at);
          exemptCache.set(exemptKey, exempt);
        }
        if (exempt) continue;

        const { created } = await createWeeklyTargetRestriction(tx, {
          deliveryManId: dmId,
          periodId: period.id,
          lockedAt: now,
        });
        if (created) {
          lockedDmIds.push(Number(dmId));
        }
      }

      await tx.dm_weekly_periods.update({
        where: { id: period.id },
        data: { closed_at: now, updated_at: now },
      });
      return true;
    });

    if (didClose) {
      closed += 1;
      for (const dmId of lockedDmIds) {
        emitWeeklyRestrictionLocked(dmId);
      }
      const { generateWeeklyHighlightsForClosedPeriod } = await import(
        '../weeklyHighlights/generateAfterClose'
      );
      await generateWeeklyHighlightsForClosedPeriod(period.id);
    }
  }

  return closed;
}

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await ensureWeeklyPeriodForInstant(new Date());
    await closeEndedWeeklyPeriods(new Date());
  } catch (e) {
    console.error('[dm-weekly] worker tick error', e);
  } finally {
    ticking = false;
  }
}

export function startDmWeeklyTargetWorker(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), POLL_MS);
  void tick();
  if (typeof timer.unref === 'function') timer.unref();
  console.info(`[dm-weekly] worker started poll=${POLL_MS}ms`);
}

export function stopDmWeeklyTargetWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}