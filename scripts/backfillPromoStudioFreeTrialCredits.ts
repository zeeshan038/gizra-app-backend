/**
 * Idempotent backfill: grant Promo Studio free-trial credits to restaurants that never received them.
 *
 * Usage:
 *   npx ts-node scripts/backfillPromoStudioFreeTrialCredits.ts          # dry-run
 *   npx ts-node scripts/backfillPromoStudioFreeTrialCredits.ts --apply  # writes
 */
import dotenv from 'dotenv';
import prisma from '../src/config/database';
import { grantFreeTrialForRestaurant } from '../src/utils/promoStudio/adCreditService';
import { freeTrialIdempotencyKey } from '../src/utils/promoStudio/constants';

dotenv.config();

const APPLY = process.argv.includes('--apply');

async function main() {
  const restaurants = await prisma.restaurants.findMany({
    select: { id: true },
    orderBy: { id: 'asc' },
  });

  let wouldGrant = 0;
  let granted = 0;
  let skipped = 0;
  let failed = 0;

  for (const row of restaurants) {
    const restaurantId = Number(row.id);
    const idempotencyKey = freeTrialIdempotencyKey(restaurantId);

    const [account, ledger] = await Promise.all([
      prisma.restaurant_ad_credit_accounts.findUnique({
        where: { restaurant_id: row.id },
      }),
      prisma.restaurant_ad_credit_transactions.findUnique({
        where: { idempotency_key: idempotencyKey },
      }),
    ]);

    if (account?.free_trial_granted || ledger) {
      skipped += 1;
      continue;
    }

    wouldGrant += 1;
    if (!APPLY) continue;

    try {
      const result = await grantFreeTrialForRestaurant(restaurantId);
      if (result.ok) granted += 1;
      else failed += 1;
    } catch (e) {
      console.error(`restaurant ${restaurantId}:`, e);
      failed += 1;
    }
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? 'apply' : 'dry-run',
        restaurants_total: restaurants.length,
        would_grant: wouldGrant,
        granted: APPLY ? granted : 0,
        skipped_already_granted: skipped,
        failed: APPLY ? failed : 0,
      },
      null,
      2
    )
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());