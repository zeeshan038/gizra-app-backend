import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { PROMO_STUDIO_TX_OPTIONS } from '../constants';
import { agorotToIls, payoutIlsToAgorot } from '../money';
import { roundMoney } from '../../vendor/walletHelpers';
import { getRestaurantOutstandingAgorot } from '../packages/purchaseService';

export type DeductionPreview = {
  gross_payout_agorot: number;
  outstanding_agorot: number;
  reserved_planned_agorot: number;
  available_liability_agorot: number;
  planned_deduction_agorot: number;
  net_payout_agorot: number;
};

type Tx = Prisma.TransactionClient;

async function advisoryLockRestaurant(tx: Tx, restaurantId: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`promo_studio:deduction:${restaurantId}`}))`;
}

/** Sum of planned ad deductions on disbursement details still pending (not finalized/released). */
export async function getReservedPlannedDeductionAgorot(
  restaurantId: number,
  tx: Tx = prisma as unknown as Tx
): Promise<number> {
  const agg = await tx.promo_studio_disbursement_deduction_plans.aggregate({
    where: {
      restaurant_id: BigInt(restaurantId),
      status: 'pending',
    },
    _sum: { planned_deduction_agorot: true },
  });
  return Number(agg._sum.planned_deduction_agorot ?? 0);
}

/** Read-only: preview ad deduction from a gross positive payout (agorot). */
export async function previewAdvertisingDeduction(
  restaurantId: number,
  grossPayoutAgorot: number
): Promise<DeductionPreview> {
  const gross = Math.max(0, Math.floor(grossPayoutAgorot));
  const outstanding = await getRestaurantOutstandingAgorot(restaurantId);
  const reserved = await getReservedPlannedDeductionAgorot(restaurantId);
  const availableLiability = Math.max(0, outstanding - reserved);
  const planned = Math.min(gross, availableLiability);
  return {
    gross_payout_agorot: gross,
    outstanding_agorot: outstanding,
    reserved_planned_agorot: reserved,
    available_liability_agorot: availableLiability,
    planned_deduction_agorot: planned,
    net_payout_agorot: gross - planned,
  };
}

export async function previewAdvertisingDeductionFromIls(
  restaurantId: number,
  grossPayoutIls: number
): Promise<DeductionPreview> {
  return previewAdvertisingDeduction(restaurantId, payoutIlsToAgorot(grossPayoutIls));
}

export async function loadDeductionPlanForDetail(detailId: number, tx: Tx = prisma as unknown as Tx) {
  return tx.promo_studio_disbursement_deduction_plans.findUnique({
    where: { disbursement_detail_id: BigInt(detailId) },
  });
}

export function grossIlsFromPlan(plan: {
  gross_payout_agorot: number;
} | null | undefined,
fallbackNetIls: number
): number {
  if (plan) return roundMoney(agorotToIls(plan.gross_payout_agorot));
  return fallbackNetIls;
}

export async function recordDisbursementDeductionPlan(
  params: {
    disbursementDetailId: number;
    restaurantId: number;
    preview: DeductionPreview;
  },
  tx: Tx
) {
  const now = new Date();
  await tx.promo_studio_disbursement_deduction_plans.create({
    data: {
      disbursement_detail_id: BigInt(params.disbursementDetailId),
      restaurant_id: BigInt(params.restaurantId),
      gross_payout_agorot: params.preview.gross_payout_agorot,
      planned_deduction_agorot: params.preview.planned_deduction_agorot,
      net_payout_agorot: params.preview.net_payout_agorot,
      status: 'pending',
      created_at: now,
    },
  });
}

export async function releaseDeductionPlanForDetail(detailId: number, tx: Tx) {
  const plan = await loadDeductionPlanForDetail(detailId, tx);
  if (!plan || plan.status !== 'pending') return plan;
  return tx.promo_studio_disbursement_deduction_plans.update({
    where: { id: plan.id },
    data: { status: 'released', released_at: new Date() },
  });
}

async function finalizeAdvertisingDeductionsInTransaction(
  tx: Tx,
  detailId: number,
  restaurantId: number
): Promise<{ allocated_agorot: number; idempotent_replay: boolean }> {
  await advisoryLockRestaurant(tx, restaurantId);

  const priorAlloc = await tx.promo_studio_settlement_deduction_allocations.findFirst({
    where: { disbursement_detail_id: BigInt(detailId), amount_agorot: { gt: 0 } },
  });
  if (priorAlloc) {
    const sum = await tx.promo_studio_settlement_deduction_allocations.aggregate({
      where: { disbursement_detail_id: BigInt(detailId) },
      _sum: { amount_agorot: true },
    });
    return {
      allocated_agorot: Number(sum._sum.amount_agorot ?? 0),
      idempotent_replay: true,
    };
  }

  const plan = await loadDeductionPlanForDetail(detailId, tx);
  if (plan?.status === 'released') {
    return { allocated_agorot: 0, idempotent_replay: false };
  }

  let toAllocate = plan?.planned_deduction_agorot ?? 0;
  if (!plan) {
    const detail = await tx.disbursement_details.findUnique({ where: { id: BigInt(detailId) } });
    const grossAg = payoutIlsToAgorot(Number(detail?.disbursement_amount ?? 0));
    const preview = await previewAdvertisingDeduction(restaurantId, grossAg);
    toAllocate = preview.planned_deduction_agorot;
  }

  if (toAllocate <= 0) {
    if (plan && plan.status === 'pending') {
      await tx.promo_studio_disbursement_deduction_plans.update({
        where: { id: plan.id },
        data: { status: 'finalized', finalized_at: new Date() },
      });
    }
    return { allocated_agorot: 0, idempotent_replay: false };
  }

  const purchases = await tx.promo_studio_package_purchases.findMany({
    where: {
      restaurant_id: BigInt(restaurantId),
      status: 'approved',
      remaining_deduction_agorot: { gt: 0 },
    },
    orderBy: [{ approved_at: 'asc' }, { id: 'asc' }],
  });

  let remaining = toAllocate;
  let allocated = 0;
  let seq = 0;
  for (const purchase of purchases) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, purchase.remaining_deduction_agorot);
    if (take <= 0) continue;

    const idempotencyKey = `promo_studio:alloc:detail:${detailId}:purchase:${purchase.id}:${seq}`;
    await tx.promo_studio_settlement_deduction_allocations.create({
      data: {
        idempotency_key: idempotencyKey,
        restaurant_id: BigInt(restaurantId),
        purchase_id: purchase.id,
        disbursement_detail_id: BigInt(detailId),
        amount_agorot: take,
        created_at: new Date(),
      },
    });

    await tx.promo_studio_package_purchases.update({
      where: { id: purchase.id },
      data: {
        remaining_deduction_agorot: purchase.remaining_deduction_agorot - take,
        updated_at: new Date(),
      },
    });

    remaining -= take;
    allocated += take;
    seq += 1;
  }

  if (plan && plan.status === 'pending') {
    await tx.promo_studio_disbursement_deduction_plans.update({
      where: { id: plan.id },
      data: { status: 'finalized', finalized_at: new Date() },
    });
  }

  return { allocated_agorot: allocated, idempotent_replay: false };
}

/** Finalize advertising deduction allocations (standalone; prefer in-tx with wallet). */
export async function finalizeAdvertisingDeductionsForDetail(detailId: number): Promise<{
  allocated_agorot: number;
  idempotent_replay: boolean;
}> {
  return prisma.$transaction(async (tx) => {
    const detail = await tx.disbursement_details.findUnique({
      where: { id: BigInt(detailId) },
    });
    if (!detail?.restaurant_id) {
      return { allocated_agorot: 0, idempotent_replay: false };
    }
    return finalizeAdvertisingDeductionsInTransaction(
      tx,
      detailId,
      Number(detail.restaurant_id)
    );
  }, PROMO_STUDIO_TX_OPTIONS);
}

export async function finalizeAdvertisingDeductionsForDetailInTx(
  tx: Tx,
  detailId: number,
  restaurantId: number
) {
  return finalizeAdvertisingDeductionsInTransaction(tx, detailId, restaurantId);
}

export type SettlementReportItem = {
  purchase_id: number;
  package_name: string;
  package_slug: string;
  credits: number;
  purchased_at: string | null;
  net_price_ils: string;
  vat_amount_ils: string;
  total_ils: string;
  remaining_outstanding_ils: string;
  allocations: Array<{
    disbursement_detail_id: number;
    amount_ils: string;
    allocated_at: string;
  }>;
};

export async function buildSettlementDeductionReport(restaurantId: number, limit = 50) {
  const [outstanding, purchases, allocations] = await Promise.all([
    getRestaurantOutstandingAgorot(restaurantId),
    prisma.promo_studio_package_purchases.findMany({
      where: { restaurant_id: BigInt(restaurantId), status: 'approved' },
      orderBy: { approved_at: 'desc' },
      take: limit,
    }),
    prisma.promo_studio_settlement_deduction_allocations.findMany({
      where: { restaurant_id: BigInt(restaurantId) },
      orderBy: { created_at: 'desc' },
      take: 200,
    }),
  ]);

  const allocByPurchase = new Map<number, typeof allocations>();
  for (const a of allocations) {
    if (a.amount_agorot <= 0) continue;
    const pid = Number(a.purchase_id);
    const list = allocByPurchase.get(pid) ?? [];
    list.push(a);
    allocByPurchase.set(pid, list);
  }

  const reserved = await getReservedPlannedDeductionAgorot(restaurantId);

  const items: SettlementReportItem[] = purchases.map((p) => ({
    purchase_id: Number(p.id),
    package_name: p.package_name,
    package_slug: p.package_slug,
    credits: p.credits,
    purchased_at: p.approved_at?.toISOString() ?? p.created_at.toISOString(),
    net_price_ils: agorotToIls(p.net_price_agorot).toFixed(2),
    vat_amount_ils: agorotToIls(p.vat_amount_agorot).toFixed(2),
    total_ils: agorotToIls(p.total_agorot).toFixed(2),
    remaining_outstanding_ils: agorotToIls(p.remaining_deduction_agorot).toFixed(2),
    allocations: (allocByPurchase.get(Number(p.id)) ?? []).map((a) => ({
      disbursement_detail_id: Number(a.disbursement_detail_id),
      amount_ils: agorotToIls(a.amount_agorot).toFixed(2),
      allocated_at: a.created_at.toISOString(),
    })),
  }));

  const pendingPlans = await prisma.promo_studio_disbursement_deduction_plans.findMany({
    where: { restaurant_id: BigInt(restaurantId), status: 'pending' },
    orderBy: { created_at: 'desc' },
    take: limit,
  });

  return {
    outstanding_agorot: outstanding,
    outstanding_ils: agorotToIls(outstanding).toFixed(2),
    reserved_planned_agorot: reserved,
    reserved_planned_ils: agorotToIls(reserved).toFixed(2),
    items,
    pending_disbursement_plans: pendingPlans.map((pl) => ({
      disbursement_detail_id: Number(pl.disbursement_detail_id),
      gross_payout_ils: agorotToIls(pl.gross_payout_agorot).toFixed(2),
      planned_deduction_ils: agorotToIls(pl.planned_deduction_agorot).toFixed(2),
      net_payout_ils: agorotToIls(pl.net_payout_agorot).toFixed(2),
      status: pl.status,
    })),
  };
}

/** @deprecated use buildSettlementDeductionReport */
export async function listSettlementDeductionsForRestaurant(restaurantId: number, limit = 50) {
  return buildSettlementDeductionReport(restaurantId, limit);
}