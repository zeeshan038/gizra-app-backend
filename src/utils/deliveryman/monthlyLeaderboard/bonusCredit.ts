import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { BONUS_GRANT_STATUS, MONTHLY_BONUS_WALLET_TYPE } from './constants';

async function advisoryLockGrant(tx: Prisma.TransactionClient, grantId: bigint): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dm:monthly:grant:${grantId.toString()}`}))`;
}

/**
 * Super Admin approval step (no wallet movement).
 */
export async function approveMonthlyBonusGrant(
  grantId: number,
  adminId: number,
  deliveryManId?: number,
  adminNotes?: string
): Promise<{ ok: boolean; msg?: string }> {
  return prisma.$transaction(async (tx) => {
    await advisoryLockGrant(tx, BigInt(grantId));
    const grant = await tx.dm_monthly_bonus_grants.findUnique({ where: { id: BigInt(grantId) } });
    if (!grant) return { ok: false, msg: 'Grant not found' };

    if (grant.status === BONUS_GRANT_STATUS.credited) {
      return { ok: true, msg: 'Already credited' };
    }
    if (grant.status === BONUS_GRANT_STATUS.tie_pending_review) {
      if (deliveryManId == null) {
        return { ok: false, msg: 'Select winning courier to resolve tie' };
      }
    } else if (grant.status !== BONUS_GRANT_STATUS.pending_approval) {
      return { ok: false, msg: `Cannot approve grant in status ${grant.status}` };
    }

    const winnerId =
      grant.status === BONUS_GRANT_STATUS.tie_pending_review
        ? BigInt(deliveryManId!)
        : grant.delivery_man_id;

    if (winnerId == null) {
      return { ok: false, msg: 'No winner courier on grant' };
    }

    const amount = new Prisma.Decimal(grant.bonus_amount_nis);
    if (amount.lte(0)) {
      return { ok: false, msg: 'Bonus amount must be positive' };
    }

    const now = new Date();
    await tx.dm_monthly_bonus_grants.update({
      where: { id: grant.id },
      data: {
        delivery_man_id: winnerId,
        status: BONUS_GRANT_STATUS.approved,
        approved_by_admin_id: BigInt(adminId),
        approved_at: now,
        admin_notes: adminNotes ?? grant.admin_notes,
        updated_at: now,
      },
    });
    return { ok: true };
  });
}

/**
 * Idempotent wallet credit after approval (same grant cannot credit twice).
 */
export async function creditApprovedMonthlyBonusGrant(
  grantId: number
): Promise<{ ok: boolean; msg?: string; wallet_transaction_id?: number }> {
  try {
    return await prisma.$transaction(async (tx) => {
      await advisoryLockGrant(tx, BigInt(grantId));
      const grant = await tx.dm_monthly_bonus_grants.findUnique({ where: { id: BigInt(grantId) } });
      if (!grant) return { ok: false, msg: 'Grant not found' };
      if (grant.status === BONUS_GRANT_STATUS.credited) {
        return {
          ok: true,
          msg: 'Already credited',
          wallet_transaction_id: grant.wallet_transaction_id
            ? Number(grant.wallet_transaction_id)
            : undefined,
        };
      }
      if (grant.status !== BONUS_GRANT_STATUS.approved) {
        return { ok: false, msg: `Grant must be approved before credit (status=${grant.status})` };
      }
      if (grant.delivery_man_id == null) {
        return { ok: false, msg: 'Missing winner courier' };
      }

      const dmId = Number(grant.delivery_man_id);
      const amount = Number(new Prisma.Decimal(grant.bonus_amount_nis).toFixed(2));
      if (!Number.isFinite(amount) || amount <= 0) {
        return { ok: false, msg: 'Invalid bonus amount' };
      }

      const reference = grant.idempotency_key;

      let wallet = await tx.delivery_man_wallets.findFirst({
        where: { delivery_man_id: dmId },
      });
      if (!wallet) {
        const now = new Date();
        wallet = await tx.delivery_man_wallets.create({
          data: {
            delivery_man_id: dmId,
            created_at: now,
            updated_at: now,
          },
        });
      }

      const prevTotal = Number(wallet.total_earning);
      const newBalance = prevTotal + amount;
      const now = new Date();

      const wt = await tx.wallet_transactions.create({
        data: {
          transaction_id: randomUUID(),
          reference,
          transaction_type: MONTHLY_BONUS_WALLET_TYPE,
          admin_bonus: amount,
          credit: amount,
          debit: 0,
          balance: newBalance,
          delivery_man_id: dmId,
          created_at: now,
          updated_at: now,
        },
      });

      await tx.delivery_man_wallets.update({
        where: { id: wallet.id },
        data: { total_earning: newBalance, updated_at: now },
      });

      await tx.expenses.create({
        data: {
          type: MONTHLY_BONUS_WALLET_TYPE,
          amount,
          created_by: 'admin',
          delivery_man_id: dmId,
          created_at: now,
          updated_at: now,
        },
      });

      await tx.dm_monthly_bonus_grants.update({
        where: { id: grant.id },
        data: {
          status: BONUS_GRANT_STATUS.credited,
          credited_at: now,
          wallet_transaction_id: wt.id,
          updated_at: now,
        },
      });

      return { ok: true, wallet_transaction_id: Number(wt.id) };
    });
  } catch (e) {
    console.error('[creditApprovedMonthlyBonusGrant]', e);
    return { ok: false, msg: 'Wallet credit failed' };
  }
}