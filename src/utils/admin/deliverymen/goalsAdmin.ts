import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import {
  approvableAt,
  israelDateString,
  israelDayBoundary,
} from '../../deliveryman/goals/periods';
import { GoalWithZones, lockGoals } from '../../deliveryman/goals/progress';

export class GoalError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
    this.name = 'GoalError';
  }
}

export type GoalInput = {
  name?: string;
  description?: string | null;
  period_type?: string;
  target_deliveries?: number;
  reward_type?: string;
  reward_amount_nis?: number | null;
  reward_title?: string | null;
  reward_description?: string | null;
  all_zones?: boolean;
  zone_ids?: number[];
  start_date?: string;
  end_date?: string;
  is_enabled?: boolean;
};

function serializeGoal(goal: GoalWithZones, hasProgress?: boolean) {
  return {
    id: Number(goal.id),
    name: goal.name,
    description: goal.description,
    period_type: goal.period_type,
    target_deliveries: goal.target_deliveries,
    reward_type: goal.reward_type,
    reward_amount_nis: goal.reward_amount_nis?.toFixed(2) ?? null,
    reward_title: goal.reward_title,
    reward_description: goal.reward_description,
    all_zones: goal.all_zones,
    zone_ids: goal.zones.map((z) => Number(z.zone_id)),
    start_date: goal.start_date,
    end_date: goal.end_date,
    is_enabled: goal.is_enabled,
    created_at: goal.created_at.toISOString(),
    updated_at: goal.updated_at.toISOString(),
    ...(hasProgress === undefined ? {} : { rules_locked: hasProgress }),
  };
}

/** Validates the goal as it will be saved and returns its columns. */
async function buildGoalData(tx: Prisma.TransactionClient, goal: Required<GoalInput>) {
  if (goal.end_date < goal.start_date) throw new GoalError('end_date must not be before start_date');

  const cash = goal.reward_type === 'cash';
  if (cash && !(Number(goal.reward_amount_nis) > 0)) {
    throw new GoalError('reward_amount_nis is required for a cash reward');
  }
  if (!cash && !goal.reward_title?.trim()) {
    throw new GoalError('reward_title is required for a custom reward');
  }

  const zoneIds = goal.all_zones ? [] : goal.zone_ids;
  if (!goal.all_zones) {
    if (!zoneIds.length) throw new GoalError('Select at least one zone, or set all_zones');
    const found = await tx.zones.count({ where: { id: { in: zoneIds.map((id) => BigInt(id)) } } });
    if (found !== zoneIds.length) throw new GoalError('One or more zones do not exist');
  }

  return {
    zoneIds,
    data: {
      name: goal.name,
      description: goal.description || null,
      period_type: goal.period_type,
      target_deliveries: goal.target_deliveries,
      reward_type: goal.reward_type,
      reward_amount_nis: cash ? new Prisma.Decimal(goal.reward_amount_nis!) : null,
      reward_title: cash ? null : goal.reward_title,
      reward_description: goal.reward_description || null,
      all_zones: goal.all_zones,
      start_date: goal.start_date,
      end_date: goal.end_date,
      starts_at: israelDayBoundary(goal.start_date),
      ends_at: israelDayBoundary(goal.end_date, 1),
    },
  };
}

export async function createGoal(input: GoalInput, adminId: number) {
  // No backdating, so a new goal can never award past periods.
  if (input.start_date! < israelDateString(new Date())) {
    throw new GoalError('start_date cannot be in the past');
  }
  return prisma.$transaction(async (tx) => {
    await lockGoals(tx);
    const { data, zoneIds } = await buildGoalData(tx, {
      description: null,
      reward_amount_nis: null,
      reward_title: null,
      reward_description: null,
      zone_ids: [],
      ...input,
    } as Required<GoalInput>);
    const now = new Date();
    const goal = await tx.dm_goals.create({
      data: {
        ...data,
        is_enabled: input.is_enabled ?? false,
        enabled_at: input.is_enabled ? now : null,
        recalculate_requested_at: input.is_enabled ? now : null,
        created_by_admin_id: BigInt(adminId),
        zones: { create: zoneIds.map((id) => ({ zone_id: BigInt(id) })) },
      },
      include: { zones: true },
    });
    return serializeGoal(goal, false);
  });
}

/** Once drivers have progress, these cannot change: it would move the goalposts mid-period. */
const LOCKED_AFTER_PROGRESS = [
  'period_type',
  'target_deliveries',
  'reward_type',
  'reward_amount_nis',
  'reward_title',
  'all_zones',
  'zone_ids',
  'start_date',
] as const;

export async function updateGoal(id: number, input: GoalInput, adminId: number) {
  return prisma.$transaction(async (tx) => {
    await lockGoals(tx);
    const current = await tx.dm_goals.findUnique({
      where: { id: BigInt(id) },
      include: { zones: true },
    });
    if (!current) throw new GoalError('Goal not found', 404);

    const before = serializeGoal(current);
    const merged = {
      ...before,
      reward_amount_nis: current.reward_amount_nis?.toNumber() ?? null,
      ...input,
    } as Required<GoalInput>;

    const hasProgress =
      (await tx.dm_goal_progress.count({ where: { goal_id: current.id } })) > 0;
    const { data, zoneIds } = await buildGoalData(tx, merged);

    // Compare saved values, so a form that resends unchanged fields is accepted.
    const next: Record<string, string> = {
      period_type: String(data.period_type),
      target_deliveries: String(data.target_deliveries),
      reward_type: String(data.reward_type),
      reward_amount_nis: data.reward_amount_nis?.toFixed(2) ?? '',
      reward_title: data.reward_title ?? '',
      all_zones: String(data.all_zones),
      zone_ids: [...zoneIds].sort((a, b) => a - b).join(),
      start_date: data.start_date,
    };
    const prev: Record<string, string> = {
      period_type: before.period_type,
      target_deliveries: String(before.target_deliveries),
      reward_type: before.reward_type,
      reward_amount_nis: before.reward_amount_nis ?? '',
      reward_title: before.reward_title ?? '',
      all_zones: String(before.all_zones),
      zone_ids: [...before.zone_ids].sort((a, b) => a - b).join(),
      start_date: before.start_date,
    };
    const changed = LOCKED_AFTER_PROGRESS.filter((f) => next[f] !== prev[f]);
    if (hasProgress && changed.length) {
      throw new GoalError(
        `Drivers already have progress, so ${changed.join(', ')} cannot change. Disable this goal and create a new one.`,
        409
      );
    }

    const today = israelDateString(new Date());
    if (data.start_date !== current.start_date && data.start_date < today) {
      throw new GoalError('start_date cannot be in the past');
    }
    // Extending a finished goal would count deliveries made after it ended.
    if (data.end_date !== current.end_date && current.end_date < today) {
      throw new GoalError('This goal has ended, so end_date cannot change. Create a new goal.', 409);
    }
    // An end date before today would take back deliveries already counted.
    if (data.end_date !== current.end_date && data.end_date < today) {
      throw new GoalError('end_date cannot be moved into the past');
    }

    const now = new Date();
    const isEnabled = input.is_enabled ?? current.is_enabled;
    const switchedOn = isEnabled && !current.is_enabled;
    const switchedOff = !isEnabled && current.is_enabled;
    const enabledAt = current.enabled_at ?? (switchedOn ? now : null);
    // Record the disabled interval. Nothing to close on a first enable.
    if (switchedOff) {
      await tx.dm_goal_pauses.create({ data: { goal_id: current.id, paused_at: now } });
    } else if (switchedOn) {
      await tx.dm_goal_pauses.updateMany({
        where: { goal_id: current.id, resumed_at: null },
        data: { resumed_at: now },
      });
    }
    await tx.dm_goal_zones.deleteMany({ where: { goal_id: current.id } });
    const goal = await tx.dm_goals.update({
      where: { id: current.id },
      data: {
        ...data,
        is_enabled: isEnabled,
        enabled_at: enabledAt,
        // Also when disabled, so deliveries made just before are still counted.
        recalculate_requested_at: enabledAt ? now : null,
        updated_by_admin_id: BigInt(adminId),
        updated_at: now,
        zones: { create: zoneIds.map((z) => ({ zone_id: BigInt(z) })) },
      },
      include: { zones: true },
    });
    return serializeGoal(goal, hasProgress);
  });
}

export async function deleteGoal(id: number): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockGoals(tx);
    const goal = await tx.dm_goals.findUnique({ where: { id: BigInt(id) }, select: { id: true } });
    if (!goal) throw new GoalError('Goal not found', 404);
    if ((await tx.dm_goal_progress.count({ where: { goal_id: goal.id } })) > 0) {
      throw new GoalError('This goal has driver records. Disable it instead.', 409);
    }
    await tx.dm_goals.delete({ where: { id: goal.id } });
  });
}

export async function getGoal(id: number) {
  const goal = await prisma.dm_goals.findUnique({
    where: { id: BigInt(id) },
    include: { zones: true, _count: { select: { progress: true } } },
  });
  if (!goal) throw new GoalError('Goal not found', 404);
  return serializeGoal(goal, goal._count.progress > 0);
}

export async function listGoals(query: {
  page: number;
  limit: number;
  period_type?: string;
  is_enabled?: boolean;
}) {
  const where: Prisma.dm_goalsWhereInput = {
    ...(query.period_type ? { period_type: query.period_type } : {}),
    ...(query.is_enabled === undefined ? {} : { is_enabled: query.is_enabled }),
  };
  const [rows, total] = await Promise.all([
    prisma.dm_goals.findMany({
      where,
      include: { zones: true, _count: { select: { progress: true } } },
      orderBy: { id: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.dm_goals.count({ where }),
  ]);
  return {
    data: rows.map((g) => serializeGoal(g, g._count.progress > 0)),
    total,
    page: query.page,
    limit: query.limit,
  };
}

type RecordQuery = {
  page: number;
  limit: number;
  goal_id?: number;
  delivery_man_id?: number;
  status?: string;
  needs_review?: boolean;
  achieved?: boolean;
};

async function driverNames(ids: bigint[]): Promise<Map<bigint, string>> {
  const rows = await prisma.delivery_men.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, f_name: true, l_name: true },
  });
  return new Map(rows.map((d) => [d.id, [d.f_name, d.l_name].filter(Boolean).join(' ')]));
}

export async function listGoalProgress(query: RecordQuery) {
  const where: Prisma.dm_goal_progressWhereInput = {
    ...(query.goal_id ? { goal_id: BigInt(query.goal_id) } : {}),
    ...(query.delivery_man_id ? { delivery_man_id: BigInt(query.delivery_man_id) } : {}),
    ...(query.achieved === undefined
      ? {}
      : { achieved_at: query.achieved ? { not: null } : null }),
  };
  const [rows, total] = await Promise.all([
    prisma.dm_goal_progress.findMany({
      where,
      include: { goal: { select: { name: true } } },
      orderBy: [{ period_starts_at: 'desc' }, { delivery_count: 'desc' }, { id: 'asc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.dm_goal_progress.count({ where }),
  ]);
  const names = await driverNames(rows.map((r) => r.delivery_man_id));
  return {
    data: rows.map((r) => ({
      id: Number(r.id),
      goal_id: Number(r.goal_id),
      goal_name: r.goal.name,
      delivery_man_id: Number(r.delivery_man_id),
      delivery_man_name: names.get(r.delivery_man_id) ?? null,
      period_key: r.period_key,
      period_starts_at: r.period_starts_at.toISOString(),
      period_ends_at: r.period_ends_at.toISOString(),
      delivery_count: r.delivery_count,
      target_deliveries: r.target_deliveries,
      achieved_at: r.achieved_at?.toISOString() ?? null,
    })),
    total,
    page: query.page,
    limit: query.limit,
  };
}

export async function listGoalGrants(query: RecordQuery) {
  const where: Prisma.dm_goal_reward_grantsWhereInput = {
    ...(query.goal_id ? { goal_id: BigInt(query.goal_id) } : {}),
    ...(query.delivery_man_id ? { delivery_man_id: BigInt(query.delivery_man_id) } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.needs_review === undefined ? {} : { needs_review: query.needs_review }),
  };
  const [rows, total] = await Promise.all([
    prisma.dm_goal_reward_grants.findMany({
      where,
      include: { goal: { select: { name: true, ends_at: true } } },
      orderBy: { id: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.dm_goal_reward_grants.count({ where }),
  ]);
  const names = await driverNames(rows.map((r) => r.delivery_man_id));
  const progress = await prisma.dm_goal_progress.findMany({
    where: {
      OR: rows.map((r) => ({
        goal_id: r.goal_id,
        delivery_man_id: r.delivery_man_id,
        period_key: r.period_key,
      })),
    },
  });
  const progressByKey = new Map(
    progress.map((p) => [`${p.goal_id}:${p.delivery_man_id}:${p.period_key}`, p])
  );
  return {
    data: rows.map((r) => {
      const p = progressByKey.get(`${r.goal_id}:${r.delivery_man_id}:${r.period_key}`);
      return {
        id: Number(r.id),
        goal_id: Number(r.goal_id),
        goal_name: r.goal.name,
        delivery_man_id: Number(r.delivery_man_id),
        delivery_man_name: names.get(r.delivery_man_id) ?? null,
        period_key: r.period_key,
        delivery_count: p?.delivery_count ?? null,
        target_deliveries: p?.target_deliveries ?? null,
        approvable_at: p ? approvableAt(p.period_ends_at, r.goal.ends_at).toISOString() : null,
        reward_type: r.reward_type,
        reward_amount_nis: r.reward_amount_nis?.toFixed(2) ?? null,
        reward_title: r.reward_title,
        status: r.status,
        achieved_at: r.achieved_at.toISOString(),
        approved_at: r.approved_at?.toISOString() ?? null,
        paid_at: r.paid_at?.toISOString() ?? null,
        wallet_transaction_id: r.wallet_transaction_id ? Number(r.wallet_transaction_id) : null,
        fulfilled_at: r.fulfilled_at?.toISOString() ?? null,
        fulfillment_note: r.fulfillment_note,
        rejected_at: r.rejected_at?.toISOString() ?? null,
        rejection_reason: r.rejection_reason,
        revoked_at: r.revoked_at?.toISOString() ?? null,
        needs_review: r.needs_review,
        review_reason: r.review_reason,
        reviewed_at: r.reviewed_at?.toISOString() ?? null,
        review_note: r.review_note,
      };
    }),
    total,
    page: query.page,
    limit: query.limit,
  };
}
