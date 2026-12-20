/**
 * Phase 5 integration tests (local dev DB). Does not deploy to production.
 * Usage: npx ts-node scripts/test-promo-studio-packages-phase5.ts
 */
import prisma from '../src/config/database';
import { upsertBusinessSettings } from '../src/utils/admin/businessSetup/store';
import { clearBusinessSettingsCache } from '../src/utils/consumer/businessSettings';
import {
  createPackagePurchase,
  getRestaurantOutstandingAgorot,
} from '../src/utils/promoStudio/packages/purchaseService';
import {
  previewAdvertisingDeductionFromIls,
  finalizeAdvertisingDeductionsForDetail,
} from '../src/utils/promoStudio/settlement/deductionService';
import { purchaseTotals } from '../src/utils/promoStudio/money';

const TAG = `phase5-${Date.now()}`;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function pickRestaurantId(): Promise<number> {
  const row = await prisma.restaurants.findFirst({ select: { id: true }, orderBy: { id: 'asc' } });
  assert(Boolean(row), 'No restaurant in DB');
  return Number(row!.id);
}

async function main() {
  const restaurantId = await pickRestaurantId();
  await upsertBusinessSettings({
    promo_studio_enabled: '1',
    promo_studio_purchase_requires_approval: '0',
    promo_studio_vat_rate_bps: '1800',
  });
  clearBusinessSettingsCache();

  const growth = await prisma.promo_studio_ad_packages.findUnique({ where: { slug: 'growth_pack' } });
  assert(Boolean(growth), 'growth_pack seed missing — run migration');

  const totals = purchaseTotals(growth!.net_price_agorot, 1800);
  assert(totals.total_agorot === growth!.net_price_agorot + totals.vat_amount_agorot, 'VAT math');

  const purchase = await createPackagePurchase({
    restaurantId,
    packageSlug: 'growth_pack',
    idempotencyKey: `promo_studio:purchase:${TAG}:growth`,
    settlementConsentAt: new Date(),
  });
  assert(purchase.status === 'approved', 'auto-approve purchase');
  const outstanding = await getRestaurantOutstandingAgorot(restaurantId);
  assert(outstanding === totals.total_agorot, 'outstanding equals total');

  const dup = await createPackagePurchase({
    restaurantId,
    packageSlug: 'growth_pack',
    idempotencyKey: `promo_studio:purchase:${TAG}:growth`,
    settlementConsentAt: new Date(),
  });
  assert(dup.id === purchase.id, 'duplicate idempotent');

  const previewFull = await previewAdvertisingDeductionFromIls(restaurantId, outstanding / 100 + 1);
  assert(previewFull.planned_deduction_agorot === outstanding, 'full deduction preview');

  const previewPartial = await previewAdvertisingDeductionFromIls(restaurantId, 100);
  assert(
    previewPartial.planned_deduction_agorot === Math.min(10000, outstanding),
    'partial deduction preview'
  );

  const previewZero = await previewAdvertisingDeductionFromIls(restaurantId, 0);
  assert(previewZero.planned_deduction_agorot === 0, 'zero payout');

  // viewing reports does not consume outstanding
  const afterPreview = await getRestaurantOutstandingAgorot(restaurantId);
  assert(afterPreview === outstanding, 'preview does not consume');

  const now = new Date();
  const detail = await prisma.disbursement_details.create({
    data: {
      disbursement_id: 999001,
      restaurant_id: restaurantId,
      disbursement_amount: previewPartial.net_payout_agorot / 100,
      payment_method: 1,
      status: 'pending',
      created_at: now,
      updated_at: now,
    },
  });

  await prisma.promo_studio_disbursement_deduction_plans.create({
    data: {
      disbursement_detail_id: detail.id,
      restaurant_id: BigInt(restaurantId),
      gross_payout_agorot: previewPartial.gross_payout_agorot,
      planned_deduction_agorot: previewPartial.planned_deduction_agorot,
      net_payout_agorot: previewPartial.net_payout_agorot,
      created_at: now,
    },
  });

  const fin1 = await finalizeAdvertisingDeductionsForDetail(Number(detail.id));
  const fin2 = await finalizeAdvertisingDeductionsForDetail(Number(detail.id));
  assert(fin1.allocated_agorot === fin2.allocated_agorot, 'finalize idempotent');
  assert(fin2.idempotent_replay === true, 'second finalize replay');

  const outstandingAfter = await getRestaurantOutstandingAgorot(restaurantId);
  assert(outstandingAfter === outstanding - fin1.allocated_agorot, 'rollover remaining');

  console.log('[phase5] OK', {
    restaurantId,
    purchaseId: purchase.id,
    allocated: fin1.allocated_agorot,
    outstandingAfter,
  });

  await prisma.promo_studio_settlement_deduction_allocations.deleteMany({
    where: { disbursement_detail_id: detail.id },
  });
  await prisma.promo_studio_disbursement_deduction_plans.deleteMany({
    where: { disbursement_detail_id: detail.id },
  });
  await prisma.disbursement_details.delete({ where: { id: detail.id } });
  await prisma.promo_studio_package_purchases.deleteMany({
    where: { idempotency_key: { contains: TAG } },
  });
}

main()
  .catch((e) => {
    console.error('[phase5] FAILED', e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());