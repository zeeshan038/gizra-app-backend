import type { dm_goal_pauses, dm_goal_zones, dm_goals, Prisma } from '@prisma/client';
import { GOAL_GRANT_STATUS, GoalPeriodType } from './constants';
import { GoalPeriod, goalPeriodForInstant } from './periods';

type Tx = Prisma.TransactionClient;

export type GoalWithZones = dm_goals & { zones: dm_goal_zones[] };
export type CountableGoal = GoalWithZones & { pauses: dm_goal_pauses[] };

/** Everything `recalculateProgress` needs loaded with a goal. */
export const COUNTABLE_GOAL_INCLUDE = { zones: true, pauses: true } as const;

/**
 * Latest of the period start, the goal's start date and its first activation.
 * Null if the goal has never been enabled.
 */
export function countingStart(goal: dm_goals, period: GoalPeriod): Date | null {
  if (!goal.enabled_at) return null;
  return new Date(
    Math.max(period.startsAt.getTime(), goal.starts_at.getTime(), goal.enabled_at.getTime())
  );
}

/** Leaves out deliveries completed while the goal was disabled. */
function outsidePauses(pauses: dm_goal_pauses[]): Prisma.dm_goal_delivery_creditsWhereInput[] {
  return pauses.map((p) => {
    const before = { delivered_at: { lt: p.paused_at } };
    return p.resumed_at ? { OR: [before, { delivered_at: { gte: p.resumed_at } }] } : before;
  });
}

/**
 * One lock for all goal bookkeeping (worker and admin edits), so a goal cannot change while
 * progress is being written, and several server instances cannot count at once.
 */
export async function lockGoals(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('dm:goals'))`;
}

/**
 * Recounts one driver's progress for one goal period from the credit ledger, then brings the
 * reward grant in line. Safe to repeat. Never touches a wallet.
 */
export async function recalculateProgress(
  tx: Tx,
  goal: CountableGoal,
  deliveryManId: bigint,
  period: GoalPeriod
): Promise<void> {
  // Nothing delivered before the goal was first enabled counts, whatever its start date.
  const from = countingStart(goal, period);
  const to = new Date(Math.min(period.endsAt.getTime(), goal.ends_at.getTime()));

  const key = {
    goal_id_delivery_man_id_period_key: {
      goal_id: goal.id,
      delivery_man_id: deliveryManId,
      period_key: period.key,
    },
  };
  const existing = await tx.dm_goal_progress.findUnique({ where: key });

  const count =
    from && from < to
      ? await tx.dm_goal_delivery_credits.count({
          where: {
            delivery_man_id: deliveryManId,
            delivered_at: { gte: from, lt: to },
            reversed_at: null,
            AND: outsidePauses(goal.pauses),
            ...(goal.all_zones ? {} : { zone_id: { in: goal.zones.map((z) => z.zone_id) } }),
          },
        })
      : 0;

  if (!existing && count === 0) return;

  const target = existing?.target_deliveries ?? goal.target_deliveries;
  const now = new Date();
  const achievedAt = count >= target ? existing?.achieved_at ?? now : null;

  await tx.dm_goal_progress.upsert({
    where: key,
    create: {
      goal_id: goal.id,
      delivery_man_id: deliveryManId,
      period_key: period.key,
      period_starts_at: period.startsAt,
      period_ends_at: period.endsAt,
      delivery_count: count,
      target_deliveries: target,
      achieved_at: achievedAt,
    },
    update: { delivery_count: count, achieved_at: achievedAt, updated_at: now },
  });

  const grant = await tx.dm_goal_reward_grants.findUnique({ where: key });
  if (!grant) {
    if (!achievedAt) return;
    await tx.dm_goal_reward_grants.create({
      data: {
        goal_id: goal.id,
        delivery_man_id: deliveryManId,
        period_key: period.key,
        reward_type: goal.reward_type,
        reward_amount_nis: goal.reward_amount_nis,
        reward_title: goal.reward_title,
        achieved_at: achievedAt,
      },
    });
    return;
  }

  // `rejected` is final and is never changed here.
  if (achievedAt && grant.status === GOAL_GRANT_STATUS.revoked) {
    await tx.dm_goal_reward_grants.update({
      where: { id: grant.id },
      data: {
        status: GOAL_GRANT_STATUS.pending,
        achieved_at: achievedAt,
        revoked_at: null,
        updated_at: now,
      },
    });
  } else if (
    !achievedAt &&
    (grant.status === GOAL_GRANT_STATUS.pending || grant.status === GOAL_GRANT_STATUS.approved)
  ) {
    // Nothing has been handed over yet, so withdraw it (a re-earned reward needs approval again).
    await tx.dm_goal_reward_grants.update({
      where: { id: grant.id },
      data: {
        status: GOAL_GRANT_STATUS.revoked,
        revoked_at: now,
        approved_at: null,
        approved_by_admin_id: null,
        updated_at: now,
      },
    });
  } else if (
    !achievedAt &&
    existing?.achieved_at &&
    (grant.status === GOAL_GRANT_STATUS.paid || grant.status === GOAL_GRANT_STATUS.fulfilled)
  ) {
    // Already handed over: never take it back automatically, ask a super admin to look.
    await tx.dm_goal_reward_grants.update({
      where: { id: grant.id },
      data: {
        needs_review: true,
        review_reason: `Deliveries dropped to ${count} of ${target} after the reward was ${grant.status}`,
        flagged_at: now,
        reviewed_at: null,
        reviewed_by_admin_id: null,
        review_note: null,
        updated_at: now,
      },
    });
  }
}

/** Recalculates every goal period of one driver that contains any of these delivery times. */
export async function recalculateForDeliveries(
  tx: Tx,
  deliveryManId: bigint,
  deliveredAt: Date[]
): Promise<void> {
  if (!deliveredAt.length) return;
  const goals = await tx.dm_goals.findMany({ include: COUNTABLE_GOAL_INCLUDE });
  for (const goal of goals) {
    const periods = new Map<string, GoalPeriod>();
    for (const at of deliveredAt) {
      if (at < goal.starts_at || at >= goal.ends_at) continue;
      const p = goalPeriodForInstant(goal.period_type as GoalPeriodType, at);
      periods.set(p.key, p);
    }
    for (const period of periods.values()) {
      await recalculateProgress(tx, goal, deliveryManId, period);
    }
  }
}
