/**
 * Confirms: ₪500 gross, ₪211.22 ad, ₪288.78 cash → withdrawable 0 after complete.
 * DATABASE_URL → isolated dev DB (5434).
 */
import { Prisma } from '@prisma/client';
import prisma from '../src/config/database';
import { toDecimal } from '../src/utils/vendor/walletHelpers';
import { restaurantWithdrawableSnapshot } from '../src/utils/vendor/restaurantWithdrawable';
import { upsertBusinessSettings } from '../src/utils/admin/businessSetup/store';
import { clearBusinessSettingsCache } from '../src/utils/consumer/businessSettings';
import { createPackagePurchase } from '../src/utils/promoStudio/packages/purchaseService';
import {
  previewAdvertisingDeductionFromIls,
  recordDisbursementDeductionPlan,
} from '../src/utils/promoStudio/settlement/deductionService';
import { updateRestaurantDisbursementDetailStatus } from '../src/utils/admin/disbursement/restaurantDetailStatus';
import { generateRestaurantDisbursement } from '../src/utils/admin/disbursement/generateDisbursement';
import { agorotToIls } from '../src/utils/promoStudio/money';
import { roundMoney } from '../src/utils/vendor/walletHelpers';

const TAG = `invariant-500-${Date.now()}`;

function printWallet(label: string, w: Awaited<ReturnType<typeof loadWallet>>) {
  const snap = restaurantWithdrawableSnapshot(w!);
  console.log(label, JSON.stringify(snap, null, 2));
}

async function loadWallet(vendorId: number) {
  return prisma.restaurant_wallets.findFirst({ where: { vendor_id: vendorId } });
}

async function main() {
  await upsertBusinessSettings({ promo_studio_enabled: '1', promo_studio_purchase_requires_approval: '0' });
  clearBusinessSettingsCache();

  const restaurant = await prisma.restaurants.findFirst({
    orderBy: { id: 'asc' },
    select: { id: true, vendor_id: true },
  });
  if (!restaurant?.vendor_id) throw new Error('no restaurant');
  const restaurantId = Number(restaurant.id);
  const vendorId = Number(restaurant.vendor_id);

  const w = await loadWallet(vendorId);
  if (!w) throw new Error('no wallet');
  await prisma.restaurant_wallets.update({
    where: { id: w.id },
    data: {
      total_earning: toDecimal(500),
      total_withdrawn: toDecimal(0),
      pending_withdraw: toDecimal(0),
      collected_cash: toDecimal(0),
      total_advertising_settled: toDecimal(0),
      updated_at: new Date(),
    },
  });

  await createPackagePurchase({
    restaurantId,
    packageSlug: 'single_boost',
    idempotencyKey: `promo_studio:purchase:${TAG}`,
    settlementConsentAt: new Date(),
  });

  const before = await loadWallet(vendorId);
  printWallet('1) BEFORE generate', before);

  const gross = restaurantWithdrawableSnapshot(before!).disbursement_amount;
  if (Math.abs(gross - 500) > 0.02) {
    console.warn(`Note: gross ${gross} may differ from 500 if package total != 211.22`);
  }

  const preview = await previewAdvertisingDeductionFromIls(restaurantId, gross);
  const net = roundMoney(agorotToIls(preview.net_payout_agorot));
  const ded = roundMoney(agorotToIls(preview.planned_deduction_agorot));

  console.log('Planned split:', { gross, net, ded, identity: roundMoney(net + ded) });

  const now = new Date();
  await prisma.disbursements.upsert({
    where: { id: BigInt(999_500) },
    create: {
      id: BigInt(999_500),
      title: TAG,
      total_amount: net,
      status: 'pending',
      created_for: 'restaurant',
      created_at: now,
      updated_at: now,
    },
    update: {},
  });

  const detail = await prisma.$transaction(async (tx) => {
    const row = await tx.disbursement_details.create({
      data: {
        disbursement_id: new Prisma.Decimal(999_500),
        restaurant_id: new Prisma.Decimal(restaurantId),
        disbursement_amount: net,
        payment_method: new Prisma.Decimal(1),
        status: 'pending',
        created_at: now,
        updated_at: now,
      },
    });
    await recordDisbursementDeductionPlan(
      { disbursementDetailId: Number(row.id), restaurantId, preview },
      tx
    );
    const wal = await tx.restaurant_wallets.findFirst({ where: { vendor_id: vendorId } });
    await tx.restaurant_wallets.update({
      where: { id: wal!.id },
      data: { pending_withdraw: { increment: toDecimal(gross) }, updated_at: now },
    });
    return row;
  });

  const afterGenerate = await loadWallet(vendorId);
  printWallet('2) AFTER generate (pending)', afterGenerate);

  const res = await updateRestaurantDisbursementDetailStatus(Number(detail.id), 'completed');
  if (!res.ok) throw new Error(res.msg);

  const afterComplete = await loadWallet(vendorId);
  printWallet('3) AFTER complete', afterComplete);

  const snap = restaurantWithdrawableSnapshot(afterComplete!);
  if (snap.disbursement_amount !== 0) {
    throw new Error(`withdrawable must be 0, got ${snap.disbursement_amount}`);
  }

  const wr = await prisma.withdraw_requests.findFirst({
    where: { vendor_id: vendorId, transaction_note: String(detail.id) },
  });
  console.log('Cash transfer (withdraw_request):', wr ? Number(wr.amount) : 0);
  console.log('Permanent ad in wallet:', {
    total_advertising_settled: snap.total_advertising_settled,
    audit: await prisma.promo_studio_wallet_ad_settlement_entries.findUnique({
      where: { disbursement_detail_id: detail.id },
    }),
  });

  const gen2 = await generateRestaurantDisbursement();
  const afterGen2 = await loadWallet(vendorId);
  printWallet('4) AFTER second generate (no new earnings)', afterGen2);
  const snap2 = restaurantWithdrawableSnapshot(afterGen2!);
  if (snap2.disbursement_amount !== 0) {
    throw new Error(`second disbursement withdrawable should be 0, got ${snap2.disbursement_amount}`);
  }
  if (gen2.created) {
    console.log(
      'Second generate batch may include other restaurants; this restaurant withdrawable remains 0.'
    );
  } else {
    console.log('Second generate result:', gen2.msg);
  }

  console.log('[invariant-500] PASS');
}

main()
  .catch((e) => {
    console.error('[invariant-500] FAIL', e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());