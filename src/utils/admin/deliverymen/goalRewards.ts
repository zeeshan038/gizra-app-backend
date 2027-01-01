/**
 * Super admin reward lifecycle:
 *   pending -> approved -> paid (cash) | fulfilled (custom)
 *   pending | approved -> rejected (final)
 * `revoked` is set automatically when cancellations drop the driver below target.
 */
import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { getGoalsConfig } from '../../deliveryman/goals/config';
import {
  COUNTING_ORDER_STATUSES,
  GOAL_GRANT_STATUS,
  GOAL_REWARD_WALLET_TYPE,
} from '../../deliveryman/goals/constants';
import { approvableAt } from '../../deliveryman/goals/periods';
import {
  COUNTABLE_GOAL_INCLUDE,
  lockGoals,
  recalculateForDeliveries,
  recalculateProgress,
} from '../../deliveryman/goals/progress';
import { creditDriverWalletInTx } from './dmWalletTransaction';
import { GoalError } from './goalsAdmin';

type Tx = Prisma.TransactionClient;

const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

const NO_LONGER_EARNED =
  'The driver no longer meets the target (an order was canceled or refunded). The reward was revoked.';

async function assertFeatureEnabled(): Promise<void> {
  if (!(await getGoalsConfig()).enabled) {
    throw new GoalError('Driver goals are switched off. Switch them on to approve or pay.', 409);
  }
}

async function loadGrant(tx: Tx, id: number) {
  const grant = await tx.dm_goal_reward_grants.findUnique({ where: { id: BigInt(id) } });
  if (!grant) throw new GoalError('Reward not found', 404);
  return grant;
}

/**
 * Brings the driver's ledger up to date with current order statuses and recounts, so a decision
 * is never made on figures the background worker has not refreshed yet. Returns the grant after.
 */
async function refreshGrant(tx: Tx, id: number) {
  const grant = await loadGrant(tx, id);
  const key = {
    goal_id: grant.goal_id,
    delivery_man_id: grant.delivery_man_id,
    period_key: grant.period_key,
  };
  const progress = await tx.dm_goal_progress.findUnique({
    where: { goal_id_delivery_man_id_period_key: key },
  });
  const goal = await tx.dm_goals.findUnique({
    where: { id: grant.goal_id },
    include: COUNTABLE_GOAL_INCLUDE,
  });
  if (!progress || !goal) throw new GoalError('Reward record is incomplete', 409);

  const credits = await tx.dm_goal_delivery_credits.findMany({
    where: {
      delivery_man_id: grant.delivery_man_id,
      delivered_at: { gte: progress.period_starts_at, lt: progress.period_ends_at },
    },
  });
  const orders = await tx.orders.findMany({
    where: { id: { in: credits.map((c) => c.order_id) } },
    select: { id: true, order_status: true },
  });
  const statusByOrder = new Map(orders.map((o) => [o.id, o.order_status]));

  const changed: Date[] = [];
  for (const credit of credits) {
    const status = statusByOrder.get(credit.order_id) ?? 'missing';
    const counts = COUNTING_ORDER_STATUSES.includes(status);
    if (counts === (credit.reversed_at == null)) continue;
    await tx.dm_goal_delivery_credits.update({
      where: { id: credit.id },
      data: {
        reversed_at: counts ? null : new Date(),
        reversal_reason: counts ? null : status.slice(0, 64),
      },
    });
    changed.push(credit.delivered_at);
  }

  // Every goal sharing these deliveries, then this one even if nothing changed.
  await recalculateForDeliveries(tx, grant.delivery_man_id, changed);
  await recalculateProgress(tx, goal, grant.delivery_man_id, {
    key: progress.period_key,
    startsAt: progress.period_starts_at,
    endsAt: progress.period_ends_at,
  });

  return {
    grant: await loadGrant(tx, id),
    closesAt: approvableAt(progress.period_ends_at, goal.ends_at),
  };
}

/** Moves a grant between states only if it is still where we expect, so each step happens once. */
async function moveGrant(
  tx: Tx,
  id: bigint,
  from: string[],
  data: Prisma.dm_goal_reward_grantsUpdateManyMutationInput
): Promise<void> {
  const moved = await tx.dm_goal_reward_grants.updateMany({
    where: { id, status: { in: from } },
    data: { ...data, updated_at: new Date() },
  });
  if (moved.count !== 1) throw new GoalError('This reward was already processed. Refresh.', 409);
}

/**
 * Runs `step` on a freshly recounted grant. If the recount revoked it, the revocation is kept
 * (the transaction commits) and the caller is told why nothing else happened.
 */
async function onRefreshedGrant(
  id: number,
  requiredStatus: string,
  step: (tx: Tx, grant: Awaited<ReturnType<typeof loadGrant>>, closesAt: Date) => Promise<void>
): Promise<{ id: number }> {
  await assertFeatureEnabled();
  const failure = await prisma.$transaction(async (tx) => {
    await lockGoals(tx);
    const { grant, closesAt } = await refreshGrant(tx, id);
    if (grant.status === GOAL_GRANT_STATUS.revoked) return NO_LONGER_EARNED;
    if (grant.status !== requiredStatus) {
      throw new GoalError(`Reward is ${grant.status}, not ${requiredStatus}`, 409);
    }
    await step(tx, grant, closesAt);
    return null;
  }, TX_OPTIONS);
  if (failure) throw new GoalError(failure, 409);
  return { id };
}

export function approveGoalGrant(id: number, adminId: number) {
  return onRefreshedGrant(id, GOAL_GRANT_STATUS.pending, async (tx, grant, closesAt) => {
    if (new Date() < closesAt) {
      throw new GoalError('This reward can be approved after its period ends', 409);
    }
    await moveGrant(tx, grant.id, [GOAL_GRANT_STATUS.pending], {
      status: GOAL_GRANT_STATUS.approved,
      approved_at: new Date(),
      approved_by_admin_id: BigInt(adminId),
    });
  });
}

/** Credits the driver wallet; the money is then withdrawable through the existing payout flow. */
export function payGoalGrant(id: number, adminId: number) {
  return onRefreshedGrant(id, GOAL_GRANT_STATUS.approved, async (tx, grant) => {
    const amount = grant.reward_amount_nis?.toNumber() ?? 0;
    if (grant.reward_type !== 'cash' || !(amount > 0)) {
      throw new GoalError('Only cash rewards can be paid');
    }
    // Claim first: the credit below commits only with this status change.
    await moveGrant(tx, grant.id, [GOAL_GRANT_STATUS.approved], {
      status: GOAL_GRANT_STATUS.paid,
      paid_at: new Date(),
      paid_by_admin_id: BigInt(adminId),
    });
    const transactionId = await creditDriverWalletInTx(
      tx,
      Number(grant.delivery_man_id),
      amount,
      `dm_goal_grant:${grant.id}`,
      GOAL_REWARD_WALLET_TYPE
    );
    await tx.dm_goal_reward_grants.update({
      where: { id: grant.id },
      data: { wallet_transaction_id: transactionId },
    });
  });
}

export function fulfillGoalGrant(id: number, adminId: number, note?: string | null) {
  return onRefreshedGrant(id, GOAL_GRANT_STATUS.approved, async (tx, grant) => {
    if (grant.reward_type !== 'custom') {
      throw new GoalError('Cash rewards are paid, not marked fulfilled');
    }
    await moveGrant(tx, grant.id, [GOAL_GRANT_STATUS.approved], {
      status: GOAL_GRANT_STATUS.fulfilled,
      fulfilled_at: new Date(),
      fulfilled_by_admin_id: BigInt(adminId),
      fulfillment_note: note || null,
    });
  });
}

export async function rejectGoalGrant(id: number, adminId: number, reason: string) {
  await prisma.$transaction(async (tx) => {
    await lockGoals(tx);
    const grant = await loadGrant(tx, id);
    await moveGrant(tx, grant.id, [GOAL_GRANT_STATUS.pending, GOAL_GRANT_STATUS.approved], {
      status: GOAL_GRANT_STATUS.rejected,
      rejected_at: new Date(),
      rejected_by_admin_id: BigInt(adminId),
      rejection_reason: reason,
    });
  }, TX_OPTIONS);
  return { id };
}

/** Records the decision on a post-payout flag. Never moves money. */
export async function reviewGoalGrant(id: number, adminId: number, note: string) {
  const reviewed = await prisma.dm_goal_reward_grants.updateMany({
    where: { id: BigInt(id), needs_review: true },
    data: {
      needs_review: false,
      reviewed_at: new Date(),
      reviewed_by_admin_id: BigInt(adminId),
      review_note: note,
      updated_at: new Date(),
    },
  });
  if (reviewed.count !== 1) throw new GoalError('This reward is not waiting for review', 409);
  return { id };
}
