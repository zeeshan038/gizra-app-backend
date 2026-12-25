/**
 * Promo Studio advertising credits — integration tests (requires DATABASE_URL).
 * Run: npm run test:promo-studio-ad-credits:integration
 */
import dotenv from 'dotenv';
import path from 'path';
import crypto from 'crypto';
import prisma from '../src/config/database';
import {
  grantFreeTrialForRestaurant,
  grantFreeTrialInTransaction,
  grantManualBonusCredits,
  reserveAdvertisingCredit,
  consumeReservedAdvertisingCredit,
  releaseReservedAdvertisingCredit,
} from '../src/utils/promoStudio/adCreditService';
import { PromoStudioCreditError } from '../src/utils/promoStudio/errors';
import { freeTrialIdempotencyKey } from '../src/utils/promoStudio/constants';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const TAG = `promo-cr-${Date.now().toString(36)}`;
let failures = 0;

function pass(name: string) {
  console.log(`  ✓ ${name}`);
}

function fail(name: string, detail: string) {
  console.log(`  ✗ ${name} — ${detail}`);
  failures += 1;
}

function assertOk(name: string, ok: boolean, detail = '') {
  if (ok) pass(name);
  else fail(name, detail);
}

async function createFixtureRestaurant() {
  const suffix = crypto.randomUUID().slice(0, 8);
  const phone = `9${String(Date.now()).slice(-9)}`;
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const vendor = await tx.vendors.create({
      data: {
        f_name: TAG,
        l_name: 'credit-test',
        email: `${TAG}-${suffix}@example.com`,
        phone,
        password: 'x',
        status: true,
        created_at: now,
        updated_at: now,
      },
    });
    const restaurant = await tx.restaurants.create({
      data: {
        name: `${TAG} restaurant ${suffix}`,
        phone: `8${String(Date.now()).slice(-8)}${suffix.slice(0, 1)}`,
        vendor_id: Number(vendor.id),
        status: true,
        active: true,
        created_at: now,
        updated_at: now,
      },
    });
    return { vendorId: Number(vendor.id), restaurantId: Number(restaurant.id) };
  });
}

async function cleanup(restaurantId: number) {
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(restaurantId) },
    select: { vendor_id: true },
  });
  const account = await prisma.restaurant_ad_credit_accounts.findUnique({
    where: { restaurant_id: BigInt(restaurantId) },
  });
  if (account) {
    await prisma.restaurant_ad_credit_transactions.deleteMany({
      where: { account_id: account.id },
    });
    await prisma.restaurant_ad_credit_reservations.deleteMany({
      where: { account_id: account.id },
    });
    await prisma.restaurant_ad_credit_accounts.delete({ where: { id: account.id } });
  }
  await prisma.restaurants.delete({ where: { id: BigInt(restaurantId) } }).catch(() => undefined);
  if (restaurant?.vendor_id != null) {
    await prisma.vendors
      .delete({ where: { id: BigInt(Number(restaurant.vendor_id)) } })
      .catch(() => undefined);
  }
}

async function loadBalances(restaurantId: number) {
  const account = await prisma.restaurant_ad_credit_accounts.findUnique({
    where: { restaurant_id: BigInt(restaurantId) },
  });
  return {
    available: account?.available_credits ?? 0,
    reserved: account?.reserved_credits ?? 0,
    freeTrial: account?.free_trial_granted ?? false,
  };
}

async function creditTablesMigrated(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1 FROM restaurant_ad_credit_accounts LIMIT 1`;
    return true;
  } catch {
    return false;
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log('SKIP integration: DATABASE_URL not set');
    return;
  }
  if (!(await creditTablesMigrated())) {
    console.log(
      'SKIP integration: promo studio tables missing — apply migration 20261220120000_promo_studio_ad_credits_phase1 locally first'
    );
    return;
  }

  console.log(`Promo Studio ad credits integration (${TAG})\n`);

  const { restaurantId } = await createFixtureRestaurant();
  try {
    const grant1 = await grantFreeTrialForRestaurant(restaurantId);
    assertOk('free trial grant ok', grant1.ok === true, JSON.stringify(grant1));
    let bal = await loadBalances(restaurantId);
    assertOk('free trial adds 2 credits', bal.available === 2 && bal.freeTrial, JSON.stringify(bal));

    const grant2 = await grantFreeTrialForRestaurant(restaurantId);
    assertOk('free trial idempotent', grant2.idempotentReplay === true, JSON.stringify(grant2));
    bal = await loadBalances(restaurantId);
    assertOk('balance unchanged on replay', bal.available === 2, JSON.stringify(bal));

    const ledgerCountAfterDouble = await prisma.restaurant_ad_credit_transactions.count({
      where: { idempotency_key: freeTrialIdempotencyKey(restaurantId) },
    });
    assertOk('single free trial ledger row', ledgerCountAfterDouble === 1);

    const bonusKey = `bonus:${TAG}:${crypto.randomUUID()}`;
    await grantManualBonusCredits({
      restaurantId,
      amount: 3,
      idempotencyKey: bonusKey,
      adminId: 1,
    });
    bal = await loadBalances(restaurantId);
    assertOk('manual bonus', bal.available === 5, JSON.stringify(bal));

    const replay = await grantManualBonusCredits({
      restaurantId,
      amount: 3,
      idempotencyKey: bonusKey,
      adminId: 1,
    });
    bal = await loadBalances(restaurantId);
    assertOk('manual bonus replay adds nothing', replay.idempotentReplay === true && bal.available === 5);
    let conflict = '';
    try {
      await grantManualBonusCredits({ restaurantId, amount: 4, idempotencyKey: bonusKey, adminId: 1 });
    } catch (e) {
      conflict = e instanceof PromoStudioCreditError ? e.code : String(e);
    }
    assertOk('same key with another amount rejected', conflict === 'IDEMPOTENCY_CONFLICT', conflict);
    const bonusRow = await prisma.restaurant_ad_credit_transactions.findUnique({
      where: { idempotency_key: bonusKey },
    });
    assertOk(
      'ledger records admin and amount',
      bonusRow?.kind === 'manual_bonus' && Number(bonusRow.created_by_id) === 1 && bonusRow.amount === 3
    );
    const owed = await prisma.promo_studio_package_purchases.count({
      where: { restaurant_id: BigInt(restaurantId) },
    });
    assertOk('manual bonus creates no purchase, VAT or settlement debt', owed === 0);

    const ref = `campaign:${TAG}:${crypto.randomUUID()}`;
    const reserveKey = `reserve:${ref}`;
    const r1 = await reserveAdvertisingCredit({
      restaurantId,
      campaignReference: ref,
      idempotencyKey: reserveKey,
    });
    assertOk('reserve ok', r1.ok === true);
    bal = await loadBalances(restaurantId);
    assertOk('reserve moves balance', bal.available === 4 && bal.reserved === 1, JSON.stringify(bal));

    const r1b = await reserveAdvertisingCredit({
      restaurantId,
      campaignReference: ref,
      idempotencyKey: reserveKey,
    });
    assertOk('reserve idempotent', r1b.idempotentReplay === true);

    const consumeKey = `consume:${ref}`;
    await consumeReservedAdvertisingCredit({
      restaurantId,
      campaignReference: ref,
      idempotencyKey: consumeKey,
    });
    bal = await loadBalances(restaurantId);
    assertOk('consume burns reserved', bal.available === 4 && bal.reserved === 0, JSON.stringify(bal));

    const consumeAgain = await consumeReservedAdvertisingCredit({
      restaurantId,
      campaignReference: ref,
      idempotencyKey: consumeKey,
    });
    assertOk('duplicate approval idempotent', consumeAgain.idempotentReplay === true);

    let duplicateApproveRejected = false;
    try {
      await consumeReservedAdvertisingCredit({
        restaurantId,
        campaignReference: ref,
        idempotencyKey: `consume:${ref}:other`,
      });
    } catch (e) {
      duplicateApproveRejected =
        e instanceof PromoStudioCreditError && e.code === 'RESERVATION_CONFLICT';
    }
    assertOk('second approval without idempotency rejected', duplicateApproveRejected);

    const ref2 = `campaign:${TAG}:release:${crypto.randomUUID()}`;
    await reserveAdvertisingCredit({
      restaurantId,
      campaignReference: ref2,
      idempotencyKey: `reserve:${ref2}`,
    });
    await releaseReservedAdvertisingCredit({
      restaurantId,
      campaignReference: ref2,
      idempotencyKey: `release:${ref2}`,
    });
    bal = await loadBalances(restaurantId);
    assertOk('release restores available', bal.available === 4 && bal.reserved === 0, JSON.stringify(bal));

    const releaseKey2 = `release:${ref2}`;
    const releaseAgain = await releaseReservedAdvertisingCredit({
      restaurantId,
      campaignReference: ref2,
      idempotencyKey: releaseKey2,
    });
    assertOk('duplicate rejection idempotent', releaseAgain.idempotentReplay === true);

    const poorId = restaurantId;
    await prisma.restaurant_ad_credit_accounts.update({
      where: { restaurant_id: BigInt(poorId) },
      data: { available_credits: 0, reserved_credits: 0 },
    });
    let insufficient = false;
    try {
      await reserveAdvertisingCredit({
        restaurantId: poorId,
        campaignReference: `campaign:${TAG}:no-credits`,
        idempotencyKey: `reserve:nope:${TAG}`,
      });
    } catch (e) {
      insufficient = e instanceof PromoStudioCreditError && e.code === 'INSUFFICIENT_CREDITS';
    }
    assertOk('reserve rejects insufficient credits', insufficient);
    const balAfterFail = await loadBalances(restaurantId);
    assertOk(
      'failed reserve rolls back balance',
      balAfterFail.available === 0 && balAfterFail.reserved === 0,
      JSON.stringify(balAfterFail)
    );
    const orphanRes = await prisma.restaurant_ad_credit_reservations.count({
      where: { restaurant_id: BigInt(poorId), status: 'pending' },
    });
    assertOk('failed reserve creates no reservation', orphanRes === 0);

    console.log('\nConcurrent reserve (same idempotency key)\n');
    await prisma.restaurant_ad_credit_accounts.update({
      where: { restaurant_id: BigInt(restaurantId) },
      data: { available_credits: 10, reserved_credits: 0 },
    });
    const ref3 = `campaign:${TAG}:concurrent:${crypto.randomUUID()}`;
    const concurrentKey = `reserve:concurrent:${ref3}`;
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, () =>
        reserveAdvertisingCredit({
          restaurantId,
          campaignReference: ref3,
          idempotencyKey: concurrentKey,
        })
      )
    );
    const oks = outcomes.filter((o) => o.ok).length;
    assertOk('all concurrent reserve calls succeed', oks === 8, `oks=${oks}`);
    const resCount = await prisma.restaurant_ad_credit_reservations.count({
      where: { campaign_reference: ref3 },
    });
    assertOk('one reservation row', resCount === 1);
    bal = await loadBalances(restaurantId);
    assertOk('only one credit reserved', bal.available === 9 && bal.reserved === 1, JSON.stringify(bal));

    console.log('\nConcurrent free trial grants\n');
    const { restaurantId: restaurantId2 } = await createFixtureRestaurant();
    try {
      const grants = await Promise.all(
        Array.from({ length: 6 }, () => grantFreeTrialForRestaurant(restaurantId2))
      );
      assertOk('parallel grants all ok', grants.every((g) => g.ok));
      const trialRows = await prisma.restaurant_ad_credit_transactions.count({
        where: { idempotency_key: freeTrialIdempotencyKey(restaurantId2) },
      });
      assertOk('one trial transaction', trialRows === 1);
      const b2 = await loadBalances(restaurantId2);
      assertOk('trial balance 2', b2.available === 2, JSON.stringify(b2));
    } finally {
      await cleanup(restaurantId2);
    }

    console.log('\nRestaurant create + free trial (promo_studio_enabled off)\n');
    const flagRow = await prisma.business_settings.findFirst({
      where: { key: 'promo_studio_enabled' },
      select: { value: true },
    });
    assertOk('promo studio flag disabled in settings', flagRow?.value === '0');
    const { restaurantId: restaurantId3 } = await prisma.$transaction(async (tx) => {
      const flagSuffix = crypto.randomUUID().slice(0, 8);
      const phone = `7${String(Date.now()).slice(-9)}`;
      const now = new Date();
      const vendor = await tx.vendors.create({
        data: {
          f_name: TAG,
          l_name: 'flag-off',
          email: `${TAG}-flag-${flagSuffix}@example.com`,
          phone,
          password: 'x',
          status: true,
          created_at: now,
          updated_at: now,
        },
      });
      const restaurant = await tx.restaurants.create({
        data: {
          name: `${TAG} flag-off`,
          phone: `6${String(Date.now()).slice(-9)}`,
          vendor_id: Number(vendor.id),
          status: true,
          active: true,
          created_at: now,
          updated_at: now,
        },
      });
      const rid = Number(restaurant.id);
      await grantFreeTrialInTransaction(tx, rid);
      return { restaurantId: rid };
    });
    try {
      const b3 = await loadBalances(restaurantId3);
      assertOk('creation path grants trial when flag off', b3.available === 2 && b3.freeTrial);
    } finally {
      await cleanup(restaurantId3);
    }
  } finally {
    await cleanup(restaurantId);
  }

  if (failures > 0) {
    console.log(`\n${failures} failed`);
    process.exit(1);
  }
  console.log('\nIntegration checks passed.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());