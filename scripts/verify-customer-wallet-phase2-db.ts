/**
 * Read-only DB verification for Customer Wallet Phase 2.
 * Run: npx ts-node scripts/verify-customer-wallet-phase2-db.ts
 */
import dotenv from 'dotenv';
import path from 'path';
import prisma from '../src/config/database';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

async function main() {
  const tables = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name IN (
      'wallet_credit_buckets','wallet_debit_allocations','wallet_ledger_idempotency'
    ) ORDER BY 1`;

  const usersWithBal = await prisma.users.findMany({
    where: { wallet_balance: { gt: 0 } },
    select: { id: true, wallet_balance: true },
  });

  const mismatches: { uid: number; wallet: number; buckets: number }[] = [];
  for (const u of usersWithBal) {
    const uid = Number(u.id);
    const agg = await prisma.wallet_credit_buckets.aggregate({
      where: { user_id: uid, remaining_amount: { gt: 0 } },
      _sum: { remaining_amount: true },
    });
    const wb = Number(u.wallet_balance);
    const bs = Number(agg._sum.remaining_amount ?? 0);
    if (Math.abs(wb - bs) > 0.001) mismatches.push({ uid, wallet: wb, buckets: bs });
  }

  const legacyDupes = await prisma.$queryRaw<{ user_id: unknown; c: number }[]>`
    SELECT user_id, COUNT(*)::int AS c FROM wallet_credit_buckets
    WHERE idempotency_key LIKE 'legacy_balance:user:%'
    GROUP BY user_id HAVING COUNT(*) > 1`;

  const legacyCount = await prisma.wallet_credit_buckets.count({
    where: { idempotency_key: { startsWith: 'legacy_balance:user:' } },
  });

  console.log(
    JSON.stringify(
      {
        datasource: process.env.DATABASE_URL?.replace(/:[^:@/]+@/, ':***@'),
        tables: tables.map((t) => t.table_name),
        usersWithPositiveBalance: usersWithBal.length,
        legacyBackfillBuckets: legacyCount,
        duplicateLegacyPerUser: legacyDupes,
        reconciliationMismatches: mismatches,
        totalBuckets: await prisma.wallet_credit_buckets.count(),
        totalLedgerIdempotencyRows: await prisma.wallet_ledger_idempotency.count(),
        totalDebitAllocations: await prisma.wallet_debit_allocations.count(),
      },
      null,
      2
    )
  );

  if (mismatches.length || legacyDupes.length) process.exit(2);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());