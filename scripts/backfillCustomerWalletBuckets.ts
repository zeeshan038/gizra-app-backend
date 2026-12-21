/**
 * Idempotent backfill: one legacy_backfill bucket per customer matching users.wallet_balance.
 * Usage:
 *   npx ts-node scripts/backfillCustomerWalletBuckets.ts           # dry-run
 *   npx ts-node scripts/backfillCustomerWalletBuckets.ts --apply
 */
import dotenv from 'dotenv';
import path from 'path';
import prisma from '../src/config/database';
import { legacyBackfillIdempotencyKey } from '../src/utils/customerWallet/constants';
import {
  ensureLegacyBackfillBucket,
  reconcileUserWalletBuckets,
  toMilli,
} from '../src/utils/customerWallet/customerWalletService';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const apply = process.argv.includes('--apply');

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }

  const users = await prisma.users.findMany({
    where: { wallet_balance: { gt: 0 } },
    select: { id: true, wallet_balance: true },
    orderBy: { id: 'asc' },
  });

  let wouldCreate = 0;
  let created = 0;
  let skippedExisting = 0;
  const mismatches: string[] = [];

  for (const user of users) {
    const userId = Number(user.id);
    const balanceMilli = toMilli(user.wallet_balance);
    const idem = legacyBackfillIdempotencyKey(userId);

    const existing = await prisma.wallet_credit_buckets.findUnique({
      where: { idempotency_key: idem },
    });
    if (existing) {
      skippedExisting += 1;
      const recon = await prisma.$transaction((tx) => reconcileUserWalletBuckets(tx, userId));
      if (!recon.match) {
        mismatches.push(
          `user ${userId}: wallet=${recon.walletBalanceMilli} buckets=${recon.bucketsTotalMilli}`
        );
      }
      continue;
    }

    wouldCreate += 1;
    if (apply) {
      await prisma.$transaction(async (tx) => {
        const { created: did } = await ensureLegacyBackfillBucket(tx, userId, idem, balanceMilli);
        if (did) created += 1;
        const recon = await reconcileUserWalletBuckets(tx, userId);
        if (!recon.match) {
          mismatches.push(
            `user ${userId} after backfill: wallet=${recon.walletBalanceMilli} buckets=${recon.bucketsTotalMilli}`
          );
        }
      });
    }
  }

  console.log(`Customers with balance > 0: ${users.length}`);
  console.log(`Already had legacy bucket: ${skippedExisting}`);
  console.log(`${apply ? 'Created' : 'Would create'} legacy buckets: ${apply ? created : wouldCreate}`);
  if (mismatches.length) {
    console.log('\nReconciliation mismatches (not auto-corrected):');
    for (const line of mismatches) console.log(`  - ${line}`);
    process.exit(2);
  }
  console.log(apply ? '\nBackfill apply complete.' : '\nDry-run complete (pass --apply to write).');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());