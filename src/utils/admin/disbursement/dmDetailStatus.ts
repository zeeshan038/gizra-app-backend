import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { DRIVER_WALLET_TX_OPTIONS, lockDriverWallet } from '../../deliveryman/driverWalletLock';
import { computeDeliveryManWithdrawableBalance } from '../../deliveryman/walletHelpers';
import { syncParentDisbursementStatus } from './syncParentDisbursementStatus';

function walletMismatch(totalEarning: number, totalWithdrawn: number, pendingWithdraw: number): boolean {
  return totalEarning < totalWithdrawn + pendingWithdraw;
}

async function applyDmDetailStatus(
  detailId: number,
  newStatus: 'pending' | 'completed' | 'canceled'
): Promise<string | null> {
  const detail = await prisma.disbursement_details.findUnique({
    where: { id: BigInt(detailId) },
  });
  if (!detail?.delivery_man_id) return 'Disbursement detail not found';

  const dm = await prisma.delivery_men.findUnique({
    where: { id: BigInt(Number(detail.delivery_man_id)) },
    select: { id: true, f_name: true, l_name: true },
  });
  if (!dm) return 'Delivery man not found';

  const wallet = await prisma.delivery_man_wallets.findFirst({
    where: { delivery_man_id: Number(detail.delivery_man_id) },
    select: { id: true },
  });
  if (!wallet) return 'Delivery man wallet not found';

  const amount = Number(detail.disbursement_amount);
  const dmName = [dm.f_name, dm.l_name].filter(Boolean).join(' ') || 'delivery man';

  const withdrawMethod = await prisma.disbursement_withdrawal_methods.findUnique({
    where: { id: BigInt(Number(detail.payment_method)) },
  });

  const failure = await prisma.$transaction(async (tx) => {
    const w = await lockDriverWallet(tx, Number(detail.delivery_man_id));

    // Re-read under the lock: another request may already have moved this detail.
    const fresh = await tx.disbursement_details.findUnique({
      where: { id: BigInt(detailId) },
      select: { status: true },
    });
    if (!fresh) return 'Disbursement detail not found';
    const prev = fresh.status ?? 'pending';
    if (prev === newStatus) return null;

    const te = Number(w.total_earning);
    const tw = Number(w.total_withdrawn);
    const pw = Number(w.pending_withdraw);
    if (walletMismatch(te, tw, pw)) {
      return `Balance mismatched — total earning is too low for ${dmName}`;
    }

    if (newStatus === 'completed') {
      // A canceled detail released its reservation, so the money may have been paid since.
      if (
        prev === 'canceled' &&
        computeDeliveryManWithdrawableBalance({
          total_earning: te,
          total_withdrawn: tw,
          pending_withdraw: pw,
          collected_cash: Number(w.collected_cash),
        }) < amount
      ) {
        return `Balance mismatched — this amount is no longer available for ${dmName}`;
      }

      const now = new Date();
      await tx.provide_d_m_earnings.create({
        data: {
          delivery_man_id: Number(detail.delivery_man_id),
          method: withdrawMethod?.method_name ?? null,
          ref: String(detailId),
          amount,
          created_at: now,
          updated_at: now,
        },
      });

      await tx.delivery_man_wallets.update({
        where: { id: w.id },
        data: {
          ...(prev === 'canceled'
            ? {}
            : { pending_withdraw: new Prisma.Decimal(Math.max(0, pw - amount)) }),
          total_withdrawn: new Prisma.Decimal(tw + amount),
          updated_at: now,
        },
      });
    } else if (newStatus === 'canceled') {
      if (prev === 'completed') {
        throw new Error('Cannot cancel completed disbursement');
      }
      await tx.delivery_man_wallets.update({
        where: { id: w.id },
        data: {
          pending_withdraw: new Prisma.Decimal(Math.max(0, pw - amount)),
          updated_at: new Date(),
        },
      });
    } else if (newStatus === 'pending') {
      if (prev === 'canceled') {
        throw new Error('Cannot revert canceled disbursement to pending');
      }
      if (prev === 'completed') {
        await tx.provide_d_m_earnings.deleteMany({
          where: { delivery_man_id: Number(detail.delivery_man_id), ref: String(detailId) },
        });
        await tx.delivery_man_wallets.update({
          where: { id: w.id },
          data: {
            total_withdrawn: new Prisma.Decimal(Math.max(0, tw - amount)),
            pending_withdraw: new Prisma.Decimal(pw + amount),
            updated_at: new Date(),
          },
        });
      }
    }

    await tx.disbursement_details.update({
      where: { id: BigInt(detailId) },
      data: { status: newStatus, updated_at: new Date() },
    });
    return null;
  }, DRIVER_WALLET_TX_OPTIONS);
  if (failure) return failure;

  await syncParentDisbursementStatus(Number(detail.disbursement_id));
  return null;
}

export async function updateDmDisbursementDetailStatus(
  detailId: number,
  status: 'pending' | 'completed' | 'canceled'
): Promise<{ ok: true } | { ok: false; msg: string }> {
  try {
    const err = await applyDmDetailStatus(detailId, status);
    if (err) return { ok: false, msg: err };
    return { ok: true };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Status update failed';
    return { ok: false, msg };
  }
}

export async function bulkUpdateDmDisbursementStatus(
  disbursementId: number,
  deliveryManIds: number[],
  status: 'pending' | 'completed' | 'canceled'
): Promise<{ ok: true } | { ok: false; msg: string }> {
  const details = await prisma.disbursement_details.findMany({
    where: {
      disbursement_id: disbursementId,
      delivery_man_id: { in: deliveryManIds.map((id) => id) },
    },
  });
  for (const d of details) {
    const result = await updateDmDisbursementDetailStatus(Number(d.id), status);
    if (!result.ok) return result;
  }
  return { ok: true };
}
