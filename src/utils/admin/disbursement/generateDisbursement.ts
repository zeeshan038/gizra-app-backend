import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { getBusinessSetting } from '../../consumer/businessSettings';
import { lockDriverWallet } from '../../deliveryman/driverWalletLock';
import { decimalToNumber, roundMoney, toDecimal } from '../../vendor/walletHelpers';
import { restaurantDisbursementAmount } from '../../vendor/restaurantWithdrawable';
import {
  previewAdvertisingDeductionFromIls,
  recordDisbursementDeductionPlan,
} from '../../promoStudio/settlement/deductionService';
import { agorotToIls } from '../../promoStudio/money';

function dec(value: number | string | bigint): Prisma.Decimal {
  return new Prisma.Decimal(value.toString());
}

function deliveryManDisbursementAmount(wallet: {
  total_earning: unknown;
  total_withdrawn: unknown;
  pending_withdraw: unknown;
  collected_cash: unknown;
}): number {
  const totalEarning = decimalToNumber(wallet.total_earning as never);
  const totalWithdraw =
    decimalToNumber(wallet.total_withdrawn as never) +
    decimalToNumber(wallet.pending_withdraw as never);
  const cash = decimalToNumber(wallet.collected_cash as never);
  if (totalEarning > totalWithdraw + cash) {
    return roundMoney(totalEarning - totalWithdraw - cash);
  }
  return 0;
}

async function nextDisbursementId(tx: Prisma.TransactionClient): Promise<bigint> {
  const count = await tx.disbursements.count();
  let id = BigInt(1000 + count + 1);
  for (let i = 0; i < 50; i++) {
    const exists = await tx.disbursements.findUnique({ where: { id } });
    if (!exists) return id;
    id += BigInt(1);
  }
  const last = await tx.disbursements.findFirst({ orderBy: { id: 'desc' }, select: { id: true } });
  return (last?.id ?? BigInt(1000)) + BigInt(1);
}

/**
 * PHP RestaurantDisbursementController::generate_disbursement
 */
export async function generateRestaurantDisbursement() {
  const minRaw = await getBusinessSetting('restaurant_disbursement_min_amount');
  const minAmount = Number(minRaw ?? 0) || 0;

  const restaurants = await prisma.restaurants.findMany({
    select: { id: true, vendor_id: true },
  });

  const details: Array<{
    restaurant_id: number;
    amount: number;
    grossAmount: number;
    deductionPreview: Awaited<ReturnType<typeof previewAdvertisingDeductionFromIls>>;
    payment_method: number;
  }> = [];

  for (const restaurant of restaurants) {
    const wallet = await prisma.restaurant_wallets.findFirst({
      where: { vendor_id: restaurant.vendor_id },
    });
    if (!wallet) continue;

    const grossAmount = restaurantDisbursementAmount(wallet);
    if (!(grossAmount > minAmount)) continue;

    const deductionPreview = await previewAdvertisingDeductionFromIls(
      Number(restaurant.id),
      grossAmount
    );
    const amount = roundMoney(agorotToIls(deductionPreview.net_payout_agorot));
    const hasDeductionOnly =
      amount <= 0 && deductionPreview.planned_deduction_agorot > 0 && grossAmount > minAmount;
    if (amount <= 0 && !hasDeductionOnly) continue;

    const method = await prisma.disbursement_withdrawal_methods.findFirst({
      where: {
        restaurant_id: dec(restaurant.id),
        is_default: 1,
      },
      select: { id: true },
    });
    if (!method) continue;

    details.push({
      restaurant_id: Number(restaurant.id),
      amount,
      grossAmount,
      deductionPreview,
      payment_method: Number(method.id),
    });
  }

  if (!details.length) {
    return { created: false, msg: 'No eligible restaurants for disbursement', data: null };
  }

  const totalAmount = roundMoney(details.reduce((sum, d) => sum + d.amount, 0));
  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    const id = await nextDisbursementId(tx);
    const title = `Disbursement # ${id}`;
    const batch = await tx.disbursements.create({
      data: {
        id,
        title,
        description: null,
        total_amount: totalAmount,
        status: 'pending',
        created_for: 'restaurant',
        created_at: now,
        updated_at: now,
      },
    });

    for (const detail of details) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`promo_studio:disburse_gen:${detail.restaurant_id}`}))`;

      const createdDetail = await tx.disbursement_details.create({
        data: {
          disbursement_id: dec(batch.id),
          restaurant_id: dec(detail.restaurant_id),
          delivery_man_id: null,
          disbursement_amount: detail.amount,
          payment_method: dec(detail.payment_method),
          status: 'pending',
          created_at: now,
          updated_at: now,
        },
      });

      await recordDisbursementDeductionPlan(
        {
          disbursementDetailId: Number(createdDetail.id),
          restaurantId: detail.restaurant_id,
          preview: detail.deductionPreview,
        },
        tx
      );

      const restaurant = restaurants.find((r) => Number(r.id) === detail.restaurant_id);
      if (!restaurant) continue;
      const wallet = await tx.restaurant_wallets.findFirst({
        where: { vendor_id: restaurant.vendor_id },
      });
      if (!wallet) continue;
      await tx.restaurant_wallets.update({
        where: { id: wallet.id },
        data: {
          pending_withdraw: { increment: toDecimal(detail.grossAmount) },
          updated_at: now,
        },
      });
    }

    return {
      id: Number(batch.id),
      title: batch.title,
      total_amount: totalAmount,
      details_count: details.length,
      status: batch.status,
    };
  });

  return { created: true, msg: 'Restaurant disbursement generated', data: result };
}

/**
 * PHP DeliveryManDisbursementController::generate_disbursement
 */
export async function generateDeliveryManDisbursement() {
  const minRaw = await getBusinessSetting('dm_disbursement_min_amount');
  const minAmount = Number(minRaw ?? 0) || 0;

  const deliveryMen = await prisma.delivery_men.findMany({
    where: { type: 'zone_wise', earning: true },
    select: { id: true },
  });

  // Cheap pre-filter only. Amounts are recalculated under each driver's lock below.
  const candidates: Array<{ delivery_man_id: number; payment_method: number }> = [];

  for (const dm of deliveryMen) {
    const wallet = await prisma.delivery_man_wallets.findFirst({
      where: { delivery_man_id: dec(dm.id) },
    });
    if (!wallet) continue;

    if (!(deliveryManDisbursementAmount(wallet) > minAmount)) continue;

    const method = await prisma.disbursement_withdrawal_methods.findFirst({
      where: {
        delivery_man_id: dec(dm.id),
        is_default: 1,
      },
      select: { id: true },
    });
    if (!method) continue;

    candidates.push({ delivery_man_id: Number(dm.id), payment_method: Number(method.id) });
  }

  const noneEligible = {
    created: false,
    msg: 'No eligible delivery men for disbursement',
    data: null,
  };
  if (!candidates.length) return noneEligible;

  // Ascending order, as required by lockDriverWallet when holding several driver locks.
  candidates.sort((a, b) => a.delivery_man_id - b.delivery_man_id);

  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    // One generation at a time: a second one then sees the first one's reservations.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('dm:disbursement:generate'))`;

    const details: Array<{
      delivery_man_id: number;
      wallet_id: bigint;
      amount: number;
      payment_method: number;
    }> = [];
    for (const candidate of candidates) {
      const wallet = await lockDriverWallet(tx, candidate.delivery_man_id);
      const amount = deliveryManDisbursementAmount(wallet);
      if (!(amount > minAmount)) continue;
      details.push({ ...candidate, wallet_id: wallet.id, amount });
    }
    if (!details.length) return null;

    const totalAmount = roundMoney(details.reduce((sum, d) => sum + d.amount, 0));
    const id = await nextDisbursementId(tx);
    const title = `Disbursement # ${id}`;
    const batch = await tx.disbursements.create({
      data: {
        id,
        title,
        description: null,
        total_amount: totalAmount,
        status: 'pending',
        created_for: 'delivery_man',
        created_at: now,
        updated_at: now,
      },
    });

    for (const detail of details) {
      await tx.disbursement_details.create({
        data: {
          disbursement_id: dec(batch.id),
          restaurant_id: null,
          delivery_man_id: dec(detail.delivery_man_id),
          disbursement_amount: detail.amount,
          payment_method: dec(detail.payment_method),
          status: 'pending',
          created_at: now,
          updated_at: now,
        },
      });

      await tx.delivery_man_wallets.update({
        where: { id: detail.wallet_id },
        data: {
          pending_withdraw: { increment: toDecimal(detail.amount) },
          updated_at: now,
        },
      });
    }

    return {
      id: Number(batch.id),
      title: batch.title,
      total_amount: totalAmount,
      details_count: details.length,
      status: batch.status,
    };
  }, { maxWait: 10_000, timeout: 60_000 });

  if (!result) return noneEligible;

  return { created: true, msg: 'Delivery man disbursement generated', data: result };
}
