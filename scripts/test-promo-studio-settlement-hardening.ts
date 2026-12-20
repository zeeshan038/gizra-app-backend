/**
 * Phase 5 settlement hardening — isolated dev DB (DATABASE_URL in .env, typically 5434).
 * npx ts-node scripts/test-promo-studio-settlement-hardening.ts
 */
import { Prisma } from '@prisma/client';
import prisma from '../src/config/database';
import { decimalToNumber, roundMoney, toDecimal } from '../src/utils/vendor/walletHelpers';
import { restaurantDisbursementAmount } from '../src/utils/vendor/restaurantWithdrawable';
import { upsertBusinessSettings } from '../src/utils/admin/businessSetup/store';
import { clearBusinessSettingsCache } from '../src/utils/consumer/businessSettings';
import { createPackagePurchase } from '../src/utils/promoStudio/packages/purchaseService';
import {
  getReservedPlannedDeductionAgorot,
  previewAdvertisingDeductionFromIls,
  recordDisbursementDeductionPlan,
} from '../src/utils/promoStudio/settlement/deductionService';
import { updateRestaurantDisbursementDetailStatus } from '../src/utils/admin/disbursement/restaurantDetailStatus';
import { getRestaurantOutstandingAgorot } from '../src/utils/promoStudio/packages/purchaseService';
import { agorotToIls } from '../src/utils/promoStudio/money';

const TAG = `settle-hard-${Date.now()}`;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function ensureWallet(vendorId: number, totalEarning: number) {
  const w = await prisma.restaurant_wallets.findFirst({ where: { vendor_id: vendorId } });
  assert(Boolean(w), 'wallet missing');
  await prisma.restaurant_wallets.update({
    where: { id: w!.id },
    data: {
      total_earning: toDecimal(totalEarning),
      total_withdrawn: toDecimal(0),
      pending_withdraw: toDecimal(0),
      collected_cash: toDecimal(0),
      total_advertising_settled: toDecimal(0),
      updated_at: new Date(),
    },
  });
}

async function walletSnapshot(vendorId: number) {
  const w = await prisma.restaurant_wallets.findFirst({ where: { vendor_id: vendorId } });
  return {
    te: decimalToNumber(w!.total_earning as Prisma.Decimal),
    tw: decimalToNumber(w!.total_withdrawn as Prisma.Decimal),
    pw: decimalToNumber(w!.pending_withdraw as Prisma.Decimal),
  };
}

function withdrawable(wallet: {
  total_earning: unknown;
  total_withdrawn: unknown;
  pending_withdraw: unknown;
  collected_cash: unknown;
  total_advertising_settled?: unknown;
}) {
  return restaurantDisbursementAmount(wallet);
}

async function main() {
  await upsertBusinessSettings({
    promo_studio_enabled: '1',
    promo_studio_purchase_requires_approval: '0',
  });
  clearBusinessSettingsCache();

  const restaurant = await prisma.restaurants.findFirst({
    orderBy: { id: 'asc' },
    select: { id: true, vendor_id: true },
  });
  assert(Boolean(restaurant?.vendor_id), 'restaurant');
  const restaurantId = Number(restaurant!.id);
  const vendorId = Number(restaurant!.vendor_id);

  await ensureWallet(vendorId, 500);

  await createPackagePurchase({
    restaurantId,
    packageSlug: 'single_boost',
    idempotencyKey: `promo_studio:purchase:${TAG}`,
    settlementConsentAt: new Date(),
  });

  const outstanding0 = await getRestaurantOutstandingAgorot(restaurantId);
  assert(outstanding0 > 0, 'outstanding after purchase');

  const walletRow0 = await prisma.restaurant_wallets.findFirst({ where: { vendor_id: vendorId } });
  const gross = withdrawable(walletRow0!);
  assert(gross > 0, 'gross withdrawable');

  const reservedBeforePlan = await getReservedPlannedDeductionAgorot(restaurantId);
  const preview = await previewAdvertisingDeductionFromIls(restaurantId, gross);
  const net = roundMoney(agorotToIls(preview.net_payout_agorot));
  const ded = roundMoney(agorotToIls(preview.planned_deduction_agorot));
  assert(roundMoney(gross) === roundMoney(net + ded) || Math.abs(gross - (net + ded)) < 0.02, `gross=net+ded (${gross} vs ${net}+${ded})`);

  const [previewA, previewB] = await Promise.all([
    previewAdvertisingDeductionFromIls(restaurantId, gross),
    previewAdvertisingDeductionFromIls(restaurantId, gross),
  ]);
  assert(previewA.planned_deduction_agorot === previewB.planned_deduction_agorot, 'concurrent preview stable');

  const before = await walletSnapshot(vendorId);
  const walletBeforeGenerate = await prisma.restaurant_wallets.findFirst({
    where: { vendor_id: vendorId },
  });
  const now = new Date();

  await prisma.disbursements.upsert({
    where: { id: BigInt(999_002) },
    create: {
      id: BigInt(999_002),
      title: `Test ${TAG}`,
      total_amount: 0,
      status: 'pending',
      created_for: 'restaurant',
      created_at: now,
      updated_at: now,
    },
    update: {},
  });

  const detail = await prisma.$transaction(async (tx) => {
    const d = await tx.disbursement_details.create({
      data: {
        disbursement_id: new Prisma.Decimal(999_002),
        restaurant_id: new Prisma.Decimal(restaurantId),
        disbursement_amount: net,
        payment_method: new Prisma.Decimal(1),
        status: 'pending',
        created_at: now,
        updated_at: now,
      },
    });
    await recordDisbursementDeductionPlan(
      {
        disbursementDetailId: Number(d.id),
        restaurantId,
        preview,
      },
      tx
    );
    const wal = await tx.restaurant_wallets.findFirst({ where: { vendor_id: vendorId } });
    await tx.restaurant_wallets.update({
      where: { id: wal!.id },
      data: { pending_withdraw: { increment: toDecimal(gross) }, updated_at: now },
    });
    return d;
  });

  const mid = await walletSnapshot(vendorId);
  const walletMid = await prisma.restaurant_wallets.findFirst({ where: { vendor_id: vendorId } });
  assert(
    withdrawable(walletMid!) < withdrawable(walletBeforeGenerate!),
    'gross reserved in pending'
  );
  assert(Math.abs(mid.pw - before.pw - gross) < 0.02, 'pending increased by gross');

  const reserved = await getReservedPlannedDeductionAgorot(restaurantId);
  assert(
    reserved - reservedBeforePlan === preview.planned_deduction_agorot,
    'reserved matches plan delta'
  );

  const preview2 = await previewAdvertisingDeductionFromIls(restaurantId, gross);
  assert(
    preview2.available_liability_agorot <= preview.available_liability_agorot - preview.planned_deduction_agorot + 1,
    'second plan sees reduced available liability'
  );

  const outstandingBeforeComplete = await getRestaurantOutstandingAgorot(restaurantId);

  const fin = await updateRestaurantDisbursementDetailStatus(Number(detail.id), 'completed');
  if (!fin.ok) throw new Error(fin.msg);

  const fin2 = await updateRestaurantDisbursementDetailStatus(Number(detail.id), 'completed');
  assert(fin2.ok, 'repeated complete ok');

  const after = await walletSnapshot(vendorId);
  const walletAfter = await prisma.restaurant_wallets.findFirst({ where: { vendor_id: vendorId } });
  assert(Math.abs(after.pw - before.pw) < 0.02, 'pending returned to baseline');
  assert(Math.abs(after.tw - before.tw - net) < 0.02, 'withdrawn increased by net only');
  assert(Math.abs(withdrawable(walletAfter!) - 0) < 0.01, 'withdrawable zero after complete');

  const outstandingAfter = await getRestaurantOutstandingAgorot(restaurantId);
  assert(outstandingAfter === outstandingBeforeComplete - preview.planned_deduction_agorot, 'liability reduced once');

  const wr = await prisma.withdraw_requests.findFirst({
    where: { vendor_id: vendorId, transaction_note: String(detail.id) },
  });
  if (net > 0) {
    assert(Boolean(wr && Number(wr.amount) === net), 'withdraw_request = net cash');
  }

  // Cancel path: plan released, outstanding unchanged
  await ensureWallet(vendorId, 300);
  const wallet1 = await prisma.restaurant_wallets.findFirst({ where: { vendor_id: vendorId } });
  const g2 = withdrawable(wallet1!);
  const pv2 = await previewAdvertisingDeductionFromIls(restaurantId, g2);
  const n2 = roundMoney(agorotToIls(pv2.net_payout_agorot));
  await prisma.disbursements.upsert({
    where: { id: BigInt(999_003) },
    create: {
      id: BigInt(999_003),
      title: `Test cancel ${TAG}`,
      total_amount: 0,
      status: 'pending',
      created_for: 'restaurant',
      created_at: now,
      updated_at: now,
    },
    update: {},
  });

  const d2 = await prisma.$transaction(async (tx) => {
    const row = await tx.disbursement_details.create({
      data: {
        disbursement_id: new Prisma.Decimal(999_003),
        restaurant_id: new Prisma.Decimal(restaurantId),
        disbursement_amount: n2,
        payment_method: new Prisma.Decimal(1),
        status: 'pending',
        created_at: now,
        updated_at: now,
      },
    });
    await recordDisbursementDeductionPlan(
      { disbursementDetailId: Number(row.id), restaurantId, preview: pv2 },
      tx
    );
    const wal2 = await tx.restaurant_wallets.findFirst({ where: { vendor_id: vendorId } });
    await tx.restaurant_wallets.update({
      where: { id: wal2!.id },
      data: { pending_withdraw: { increment: toDecimal(g2) }, updated_at: now },
    });
    return row;
  });

  const osBeforeCancel = await getRestaurantOutstandingAgorot(restaurantId);
  const snapBefore = await walletSnapshot(vendorId);
  const cancel = await updateRestaurantDisbursementDetailStatus(Number(d2.id), 'canceled');
  if (!cancel.ok) throw new Error(cancel.msg);
  const snapAfterCancel = await walletSnapshot(vendorId);
  assert(Math.abs(snapAfterCancel.pw - snapBefore.pw + g2) < 0.02, 'cancel releases gross pending');
  const osAfterCancel = await getRestaurantOutstandingAgorot(restaurantId);
  assert(osAfterCancel === osBeforeCancel, 'cancel does not consume outstanding');

  const plan = await prisma.promo_studio_disbursement_deduction_plans.findUnique({
    where: { disbursement_detail_id: d2.id },
  });
  assert(plan?.status === 'released', 'plan released');

  console.log('[settlement-hardening] OK', {
    restaurantId,
    gross,
    net,
    ded,
    outstandingAfter,
    reservedDuringPending: reserved,
  });

  await prisma.promo_studio_settlement_deduction_allocations.deleteMany({
    where: { disbursement_detail_id: { in: [detail.id, d2.id] } },
  });
  await prisma.promo_studio_disbursement_deduction_plans.deleteMany({
    where: { disbursement_detail_id: { in: [detail.id, d2.id] } },
  });
  await prisma.withdraw_requests.deleteMany({
    where: { transaction_note: { in: [String(detail.id), String(d2.id)] } },
  });
  await prisma.disbursement_details.deleteMany({ where: { id: { in: [detail.id, d2.id] } } });
  await prisma.promo_studio_package_purchases.deleteMany({
    where: { idempotency_key: { contains: TAG } },
  });
}

main()
  .catch((e) => {
    console.error('[settlement-hardening] FAILED', e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());