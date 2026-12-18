import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { WEEKLY_RESTRICTION_TYPE } from './constants';
import { WeeklyTargetLockedError } from './errors';
import { publishDriverRestrictionChanged } from '../../../sockets/publishDriverRestriction';

type Tx = Prisma.TransactionClient;

export async function getActiveWeeklyTargetRestriction(
  deliveryManId: number | bigint,
  tx?: Tx
): Promise<{
  id: bigint;
  period_id: bigint | null;
  locked_at: Date;
  explanation_text: string | null;
  explanation_submitted_at: Date | null;
} | null> {
  const client = tx ?? prisma;
  return client.dm_operational_restrictions.findFirst({
    where: {
      delivery_man_id: BigInt(deliveryManId),
      restriction_type: WEEKLY_RESTRICTION_TYPE,
      active: true,
    },
    select: {
      id: true,
      period_id: true,
      locked_at: true,
      explanation_text: true,
      explanation_submitted_at: true,
    },
  });
}

export async function assertCourierNotWeeklyTargetLocked(
  deliveryManId: number,
  tx?: Tx
): Promise<void> {
  const row = await getActiveWeeklyTargetRestriction(deliveryManId, tx);
  if (row) {
    throw new WeeklyTargetLockedError();
  }
}

export async function createWeeklyTargetRestriction(
  tx: Tx,
  input: {
    deliveryManId: bigint;
    periodId: bigint;
    lockedAt: Date;
  }
): Promise<{ created: boolean; restrictionId: bigint | null }> {
  const now = input.lockedAt;
  try {
    const row = await tx.dm_operational_restrictions.create({
      data: {
        delivery_man_id: input.deliveryManId,
        restriction_type: WEEKLY_RESTRICTION_TYPE,
        period_id: input.periodId,
        active: true,
        locked_at: now,
        created_at: now,
        updated_at: now,
      },
    });
    await tx.dm_restriction_events.create({
      data: {
        restriction_id: row.id,
        delivery_man_id: input.deliveryManId,
        event_type: 'locked',
        actor_type: 'system',
        notes: 'weekly_target_missed',
      },
    });
    await tx.delivery_men.update({
      where: { id: input.deliveryManId },
      data: { active: false, updated_at: now },
    });
    return { created: true, restrictionId: row.id };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      return { created: false, restrictionId: null };
    }
    throw e;
  }
}

export async function submitWeeklyTargetExplanation(
  deliveryManId: number,
  explanation: string
): Promise<{ ok: true } | { ok: false; msg: string }> {
  const row = await getActiveWeeklyTargetRestriction(deliveryManId);
  if (!row) {
    return { ok: false, msg: 'No active weekly target restriction' };
  }
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.dm_operational_restrictions.update({
      where: { id: row.id },
      data: {
        explanation_text: explanation.trim(),
        explanation_submitted_at: now,
        updated_at: now,
      },
    });
    await tx.dm_restriction_events.create({
      data: {
        restriction_id: row.id,
        delivery_man_id: BigInt(deliveryManId),
        event_type: 'explanation_submitted',
        actor_type: 'delivery_man',
        actor_id: BigInt(deliveryManId),
      },
    });
  });
  return { ok: true };
}

export async function unlockWeeklyTargetRestriction(
  deliveryManId: number,
  adminId: number,
  reason: string
): Promise<{ ok: true } | { ok: false; msg: string }> {
  const row = await getActiveWeeklyTargetRestriction(deliveryManId);
  if (!row) {
    return { ok: false, msg: 'No active weekly target restriction' };
  }
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.dm_operational_restrictions.update({
      where: { id: row.id },
      data: {
        active: false,
        unlocked_at: now,
        unlocked_by_admin_id: BigInt(adminId),
        unlock_reason: reason.trim(),
        updated_at: now,
      },
    });
    await tx.dm_restriction_events.create({
      data: {
        restriction_id: row.id,
        delivery_man_id: BigInt(deliveryManId),
        event_type: 'unlocked',
        actor_type: 'admin',
        actor_id: BigInt(adminId),
        notes: reason.trim(),
      },
    });
  });
  void publishDriverRestrictionChanged(Number(deliveryManId), {
    active: false,
    restriction_type: WEEKLY_RESTRICTION_TYPE,
  });
  return { ok: true };
}

export function emitWeeklyRestrictionLocked(deliveryManId: number): void {
  void publishDriverRestrictionChanged(deliveryManId, {
    active: true,
    restriction_type: WEEKLY_RESTRICTION_TYPE,
  });
}