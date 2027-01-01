import prisma from '../../../config/database';
import { ISRAEL_TIMEZONE } from '../weeklyTarget/constants';
import { getGoalsConfig } from './config';
import type { GoalPeriodType } from './constants';
import { goalPeriodForInstant } from './periods';
import { countingStart } from './progress';

export async function buildDriverGoalsPayload(deliveryManId: number) {
  const { enabled } = await getGoalsConfig();
  const dm = enabled
    ? await prisma.delivery_men.findUnique({
        where: { id: BigInt(deliveryManId) },
        select: { type: true, application_status: true, zone_id: true },
      })
    : null;
  const inProgram = dm?.type === 'zone_wise' && dm.application_status === 'approved';
  const base = { feature_enabled: enabled, in_program: inProgram, timezone: ISRAEL_TIMEZONE };
  if (!enabled || !inProgram) return { ...base, goals: [] };

  const now = new Date();
  const goals = await prisma.dm_goals.findMany({
    where: { is_enabled: true, starts_at: { lte: now }, ends_at: { gt: now } },
    include: { zones: true },
    orderBy: { ends_at: 'asc' },
  });
  const periods = new Map(
    goals.map((g) => [g.id, goalPeriodForInstant(g.period_type as GoalPeriodType, now)])
  );
  const progress = await prisma.dm_goal_progress.findMany({
    where: {
      delivery_man_id: BigInt(deliveryManId),
      goal_id: { in: goals.map((g) => g.id) },
    },
  });

  const zoneId = dm!.zone_id != null ? Number(dm!.zone_id) : null;
  const items = goals.flatMap((goal) => {
    const period = periods.get(goal.id)!;
    const own = progress.find((p) => p.goal_id === goal.id && p.period_key === period.key);
    // Deliveries count by order zone, so also show a goal the driver already has progress in.
    const inZone = goal.all_zones || goal.zones.some((z) => Number(z.zone_id) === zoneId);
    if (!inZone && !own) return [];

    const count = own?.delivery_count ?? 0;
    const target = own?.target_deliveries ?? goal.target_deliveries;
    const startsAt = countingStart(goal, period) ?? period.startsAt;
    const endsAt = period.endsAt < goal.ends_at ? period.endsAt : goal.ends_at;
    return [
      {
        id: Number(goal.id),
        name: goal.name,
        description: goal.description,
        period_type: goal.period_type,
        period_key: period.key,
        period_starts_at: startsAt.toISOString(),
        period_ends_at: endsAt.toISOString(),
        target_deliveries: target,
        completed_deliveries: count,
        remaining_deliveries: Math.max(0, target - count),
        achieved: Boolean(own?.achieved_at),
        achieved_at: own?.achieved_at?.toISOString() ?? null,
        reward_type: goal.reward_type,
        reward_amount_nis: goal.reward_amount_nis?.toFixed(2) ?? null,
        reward_title: goal.reward_title,
        reward_description: goal.reward_description,
      },
    ];
  });

  return { ...base, goals: items };
}

/** The driver's own rewards. Admin notes and review flags are not exposed. */
export async function listDriverGoalRewards(deliveryManId: number, page: number, limit: number) {
  const where = { delivery_man_id: BigInt(deliveryManId) };
  const [rows, total] = await Promise.all([
    prisma.dm_goal_reward_grants.findMany({
      where,
      include: { goal: { select: { name: true, period_type: true } } },
      orderBy: { id: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.dm_goal_reward_grants.count({ where }),
  ]);

  return {
    total_size: total,
    page,
    limit,
    rewards: rows.map((r) => ({
      id: Number(r.id),
      goal_id: Number(r.goal_id),
      goal_name: r.goal.name,
      period_type: r.goal.period_type,
      period_key: r.period_key,
      reward_type: r.reward_type,
      reward_amount_nis: r.reward_amount_nis?.toFixed(2) ?? null,
      reward_title: r.reward_title,
      status: r.status,
      achieved_at: r.achieved_at.toISOString(),
      approved_at: r.approved_at?.toISOString() ?? null,
      paid_at: r.paid_at?.toISOString() ?? null,
      fulfilled_at: r.fulfilled_at?.toISOString() ?? null,
      rejected_at: r.rejected_at?.toISOString() ?? null,
      revoked_at: r.revoked_at?.toISOString() ?? null,
    })),
  };
}
