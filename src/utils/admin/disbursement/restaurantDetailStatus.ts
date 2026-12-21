import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { syncParentDisbursementStatus } from './syncParentDisbursementStatus';
import {
  finalizeAdvertisingDeductionsForDetailInTx,
  grossIlsFromPlan,
  loadDeductionPlanForDetail,
  releaseDeductionPlanForDetail,
} from '../../promoStudio/settlement/deductionService';
import { agorotToIls } from '../../promoStudio/money';
import { roundMoney } from '../../vendor/walletHelpers';

function walletMismatch(
  totalEarning: number,
  totalWithdrawn: number,
  pendingWithdraw: number,
  advertisingSettled: number
): boolean {
  return roundMoney(totalEarning) < roundMoney(totalWithdrawn + pendingWithdraw + advertisingSettled);
}

async function loadRestaurantWallet(vendorId: number) {
  return prisma.restaurant_wallets.findFirst({
    where: { vendor_id: vendorId },
  });
}

async function applyRestaurantDetailStatus(
  detailId: number,
  newStatus: 'pending' | 'completed' | 'canceled'
): Promise<string | null> {
  const detail = await prisma.disbursement_details.findUnique({
    where: { id: BigInt(detailId) },
  });
  if (!detail?.restaurant_id) return 'Disbursement detail not found';

  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(Number(detail.restaurant_id)) },
    select: { id: true, name: true, vendor_id: true },
  });
  if (!restaurant?.vendor_id) return 'Restaurant not found';

  const vendorId = Number(restaurant.vendor_id);
  const wallet = await loadRestaurantWallet(vendorId);
  if (!wallet) return 'Restaurant wallet not found';

  const netAmount = Number(detail.disbursement_amount);
  const prev = detail.status ?? 'pending';
  if (prev === newStatus) return null;

  const te = Number(wallet.total_earning);
  const tw = Number(wallet.total_withdrawn);
  const pw = Number(wallet.pending_withdraw);
  const adSettled = Number(wallet.total_advertising_settled ?? 0);

  if (walletMismatch(te, tw, pw, adSettled)) {
    return `Balance mismatched — total earning is too low for ${restaurant.name ?? 'restaurant'}`;
  }

  const withdrawMethod = await prisma.disbursement_withdrawal_methods.findUnique({
    where: { id: BigInt(Number(detail.payment_method)) },
  });

  await prisma.$transaction(async (tx) => {
    const w = await tx.restaurant_wallets.findFirst({ where: { vendor_id: vendorId } });
    if (!w) throw new Error('Wallet missing');

    const plan = await loadDeductionPlanForDetail(detailId, tx);
    const grossAmount = grossIlsFromPlan(plan, netAmount);

    if (newStatus === 'completed') {
      if (prev !== 'completed') {
        if (prev !== 'pending') {
          throw new Error('Only pending disbursements can be completed');
        }
        const { allocated_agorot } = await finalizeAdvertisingDeductionsForDetailInTx(
          tx,
          detailId,
          Number(restaurant.id)
        );
        const advertisingSettledIncrement = roundMoney(agorotToIls(allocated_agorot));
        const now = new Date();

        if (netAmount > 0) {
          await tx.withdraw_requests.create({
            data: {
              vendor_id: vendorId,
              amount: netAmount,
              withdrawal_method_id: withdrawMethod?.withdrawal_method_id ?? null,
              withdrawal_method_fields: withdrawMethod?.method_fields ?? null,
              approved: 1,
              transaction_note: String(detailId),
              type: 'disbursement',
              created_at: now,
              updated_at: now,
            },
          });
        }

        if (advertisingSettledIncrement > 0) {
          const auditKey = `promo_studio:wallet_ad_settled:detail:${detailId}`;
          const existingAudit = await tx.promo_studio_wallet_ad_settlement_entries.findUnique({
            where: { idempotency_key: auditKey },
          });
          if (!existingAudit) {
            await tx.promo_studio_wallet_ad_settlement_entries.create({
              data: {
                restaurant_id: BigInt(Number(restaurant.id)),
                disbursement_detail_id: BigInt(detailId),
                amount_agorot: allocated_agorot,
                idempotency_key: auditKey,
                created_at: now,
              },
            });
          }
        }

        await tx.restaurant_wallets.update({
          where: { id: w.id },
          data: {
            pending_withdraw: new Prisma.Decimal(
              Math.max(0, Number(w.pending_withdraw) - grossAmount)
            ),
            total_withdrawn: new Prisma.Decimal(Number(w.total_withdrawn) + netAmount),
            total_advertising_settled: new Prisma.Decimal(
              Number(w.total_advertising_settled ?? 0) + advertisingSettledIncrement
            ),
            updated_at: now,
          },
        });
      }
    } else if (newStatus === 'canceled') {
      if (prev === 'completed') {
        throw new Error('Cannot cancel completed disbursement');
      }
      if (prev === 'pending') {
        await releaseDeductionPlanForDetail(detailId, tx);
        await tx.restaurant_wallets.update({
          where: { id: w.id },
          data: {
            pending_withdraw: new Prisma.Decimal(
              Math.max(0, Number(w.pending_withdraw) - grossAmount)
            ),
            updated_at: new Date(),
          },
        });
      }
    } else if (newStatus === 'pending') {
      if (prev === 'canceled') {
        throw new Error('Cannot revert canceled disbursement to pending');
      }
      if (prev === 'completed') {
        await tx.withdraw_requests.deleteMany({
          where: { vendor_id: vendorId, transaction_note: String(detailId), type: 'disbursement' },
        });
        await tx.restaurant_wallets.update({
          where: { id: w.id },
          data: {
            total_withdrawn: new Prisma.Decimal(Math.max(0, Number(w.total_withdrawn) - netAmount)),
            pending_withdraw: new Prisma.Decimal(Number(w.pending_withdraw) + grossAmount),
            updated_at: new Date(),
          },
        });
      }
    }

    await tx.disbursement_details.update({
      where: { id: BigInt(detailId) },
      data: { status: newStatus, updated_at: new Date() },
    });
  });

  await syncParentDisbursementStatus(Number(detail.disbursement_id));
  return null;
}

export async function updateRestaurantDisbursementDetailStatus(
  detailId: number,
  status: 'pending' | 'completed' | 'canceled'
): Promise<{ ok: true } | { ok: false; msg: string }> {
  try {
    const err = await applyRestaurantDetailStatus(detailId, status);
    if (err) return { ok: false, msg: err };
    return { ok: true };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Status update failed';
    return { ok: false, msg };
  }
}

export async function bulkUpdateRestaurantDisbursementStatus(
  disbursementId: number,
  restaurantIds: number[],
  status: 'pending' | 'completed' | 'canceled'
): Promise<{ ok: true } | { ok: false; msg: string }> {
  const details = await prisma.disbursement_details.findMany({
    where: {
      disbursement_id: disbursementId,
      restaurant_id: { in: restaurantIds.map((id) => id) },
    },
  });
  for (const d of details) {
    const result = await updateRestaurantDisbursementDetailStatus(Number(d.id), status);
    if (!result.ok) return result;
  }
  return { ok: true };
}