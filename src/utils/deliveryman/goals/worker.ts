/**
 * Keeps goal progress in step with orders. It reads orders after the fact instead of hooking the
 * delivery transaction, so a fault here can never block a delivery, and every route that cancels
 * or refunds an order is covered.
 */
import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { getGoalsConfig } from './config';
import { COUNTING_ORDER_STATUSES, GoalPeriodType } from './constants';
import { notifyGoalAchievements } from './notify';
import { goalPeriodForInstant } from './periods';
import {
  COUNTABLE_GOAL_INCLUDE,
  CountableGoal,
  lockGoals,
  recalculateForDeliveries,
  recalculateProgress,
} from './progress';

const POLL_MS = 60_000;
const BATCH = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How far back to look for deliveries not yet counted (covers server downtime). */
const NEW_CREDIT_LOOKBACK_MS = 35 * DAY_MS;
/** How long after delivery a cancel or refund is still picked up (longest period plus margin). */
const REVERSAL_LOOKBACK_MS = 220 * DAY_MS;
const TX_OPTIONS = { maxWait: 10_000, timeout: 60_000 } as const;

let timer: NodeJS.Timeout | null = null;
let ticking = false;

type Change = {
  order_id: bigint;
  delivery_man_id: bigint;
  delivered_at: Date;
  zone_id: bigint | null;
  order_status: string;
};

async function findUncountedDeliveries(since: Date): Promise<Change[]> {
  return prisma.$queryRaw<Change[]>`
    SELECT o.id AS order_id,
           d.id AS delivery_man_id,
           o.delivered AS delivered_at,
           COALESCE(o.zone_id, r.zone_id)::bigint AS zone_id,
           o.order_status
    FROM orders o
    JOIN delivery_men d ON d.id = o.delivery_man_id::bigint
    LEFT JOIN restaurants r ON r.id = o.restaurant_id::bigint
    WHERE o.delivered >= ${since}
      AND o.order_type = 'delivery'
      AND o.order_status IN (${Prisma.join(COUNTING_ORDER_STATUSES)})
      AND d.type = 'zone_wise'
      AND d.application_status::text = 'approved'
      AND NOT EXISTS (SELECT 1 FROM dm_goal_delivery_credits c WHERE c.order_id = o.id)
    ORDER BY o.delivered ASC
    LIMIT ${BATCH}
  `;
}

/** Credits whose order no longer agrees with them: to reverse, or to restore. */
async function findStatusChanges(since: Date): Promise<Change[]> {
  return prisma.$queryRaw<Change[]>`
    SELECT c.order_id, c.delivery_man_id, c.delivered_at, c.zone_id, o.order_status
    FROM dm_goal_delivery_credits c
    JOIN orders o ON o.id = c.order_id
    WHERE c.delivered_at >= ${since}
      AND (
        (c.reversed_at IS NULL AND o.order_status NOT IN (${Prisma.join(COUNTING_ORDER_STATUSES)}))
        OR (c.reversed_at IS NOT NULL AND o.order_status IN (${Prisma.join(COUNTING_ORDER_STATUSES)}))
      )
    LIMIT ${BATCH}
  `;
}

/** Writes one driver's ledger changes and the resulting progress together. */
async function applyDriverChanges(deliveryManId: bigint, changes: Change[]): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockGoals(tx);
    for (const c of changes) {
      const counts = COUNTING_ORDER_STATUSES.includes(c.order_status);
      await tx.dm_goal_delivery_credits.createMany({
        data: [
          {
            order_id: c.order_id,
            delivery_man_id: c.delivery_man_id,
            zone_id: c.zone_id,
            delivered_at: c.delivered_at,
          },
        ],
        skipDuplicates: true,
      });
      await tx.dm_goal_delivery_credits.update({
        where: { order_id: c.order_id },
        data: {
          reversed_at: counts ? null : new Date(),
          reversal_reason: counts ? null : c.order_status.slice(0, 64),
        },
      });
    }

    await recalculateForDeliveries(
      tx,
      deliveryManId,
      changes.map((c) => c.delivered_at)
    );
  }, TX_OPTIONS);
}

/** Counts deliveries already in the ledger toward a goal that was just created or changed. */
async function recalculateGoal(goalId: bigint): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockGoals(tx);
    const goal: CountableGoal | null = await tx.dm_goals.findUnique({
      where: { id: goalId },
      include: COUNTABLE_GOAL_INCLUDE,
    });
    if (!goal || !goal.recalculate_requested_at) return;

    let cursor = goal.starts_at;
    const now = new Date();
    while (cursor < goal.ends_at && cursor <= now) {
      const period = goalPeriodForInstant(goal.period_type as GoalPeriodType, cursor);
      const drivers = await tx.dm_goal_delivery_credits.findMany({
        where: { delivered_at: { gte: period.startsAt, lt: period.endsAt } },
        distinct: ['delivery_man_id'],
        select: { delivery_man_id: true },
      });
      for (const d of drivers) {
        await recalculateProgress(tx, goal, d.delivery_man_id, period);
      }
      cursor = period.endsAt;
    }

    await tx.dm_goals.update({
      where: { id: goal.id },
      data: { recalculate_requested_at: null },
    });
  }, TX_OPTIONS);
}

export async function syncDriverGoals(now = new Date()): Promise<void> {
  const config = await getGoalsConfig();
  if (!config.enabled || !config.activatedAt) return;

  const newSince = new Date(
    Math.max(config.activatedAt.getTime(), now.getTime() - NEW_CREDIT_LOOKBACK_MS)
  );
  const changes = [
    ...(await findUncountedDeliveries(newSince)),
    ...(await findStatusChanges(new Date(now.getTime() - REVERSAL_LOOKBACK_MS))),
  ];

  const byDriver = new Map<bigint, Change[]>();
  for (const c of changes) {
    const list = byDriver.get(c.delivery_man_id) ?? [];
    list.push(c);
    byDriver.set(c.delivery_man_id, list);
  }
  for (const [deliveryManId, list] of byDriver) {
    try {
      await applyDriverChanges(deliveryManId, list);
    } catch (e) {
      console.error('[dm-goals] sync failed for driver', deliveryManId.toString(), e);
    }
  }

  const pending = await prisma.dm_goals.findMany({
    where: { recalculate_requested_at: { not: null } },
    select: { id: true },
  });
  for (const goal of pending) {
    try {
      await recalculateGoal(goal.id);
    } catch (e) {
      console.error('[dm-goals] recalculation failed for goal', goal.id.toString(), e);
    }
  }

  await notifyGoalAchievements();
}

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await syncDriverGoals();
  } catch (e) {
    console.error('[dm-goals] worker tick error', e);
  } finally {
    ticking = false;
  }
}

export function startDmGoalsWorker(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
  void tick();
}
