/**
 * Customer wallet Phase 2 — integration tests (requires DATABASE_URL + migration applied).
 * Run: npm run test:customer-wallet-phase2:integration
 */
import dotenv from 'dotenv';
import path from 'path';
import crypto from 'crypto';
import prisma from '../src/config/database';
import { ledgerIdempotencyKey, legacyBackfillIdempotencyKey } from '../src/utils/customerWallet/constants';
import {
  computeAvailableBalanceMilli,
  customerWalletCredit,
  customerWalletDebit,
  ensureLegacyBackfillBucket,
  reconcileUserWalletBuckets,
  toMilli,
} from '../src/utils/customerWallet/customerWalletService';
import { CustomerWalletError } from '../src/utils/customerWallet/errors';
import { expireDueWalletCreditBuckets } from '../src/utils/customerWallet/expiryWorker';
import { createWalletTransaction } from '../src/utils/consumer/walletTransactions';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const TAG = `cwal-${Date.now().toString(36)}`;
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

async function createTestUser(initialBalance = 0) {
  const phone = `+9725${String(Date.now()).slice(-8)}${crypto.randomInt(10, 99)}`;
  const now = new Date();
  return prisma.users.create({
    data: {
      f_name: TAG,
      l_name: 'wallet-test',
      phone,
      wallet_balance: initialBalance,
      created_at: now,
      updated_at: now,
    },
    select: { id: true, wallet_balance: true },
  });
}

async function cleanupUser(userId: number) {
  await prisma.wallet_debit_allocations.deleteMany({
    where: {
      credit_bucket: { user_id: userId },
    },
  });
  await prisma.wallet_ledger_idempotency.deleteMany({ where: { user_id: userId } });
  await prisma.wallet_credit_buckets.deleteMany({ where: { user_id: userId } });
  await prisma.wallet_transactions.deleteMany({
    where: { user_id: userId, delivery_man_id: null },
  });
  await prisma.loyalty_point_transactions.deleteMany({ where: { user_id: userId } });
  await prisma.users.delete({ where: { id: BigInt(userId) } }).catch(() => undefined);
}

async function run() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }

  console.log(`Customer wallet Phase 2 integration (${TAG})\n`);

  // --- backfill ---
  {
    const u = await createTestUser(42.5);
    const uid = Number(u.id);
    const idem = legacyBackfillIdempotencyKey(uid);
    const balMilli = toMilli(42.5);
    await prisma.$transaction((tx) => ensureLegacyBackfillBucket(tx, uid, idem, balMilli));
    await prisma.$transaction((tx) => ensureLegacyBackfillBucket(tx, uid, idem, balMilli));
    const buckets = await prisma.wallet_credit_buckets.count({
      where: { user_id: uid, idempotency_key: idem },
    });
    assertOk('backfill creates one legacy bucket', buckets === 1);
    const recon = await prisma.$transaction((tx) => reconcileUserWalletBuckets(tx, uid));
    assertOk(
      'backfill reconciles balance',
      recon.match,
      recon.match ? '' : `wallet/buckets milli mismatch`
    );
    await cleanupUser(uid);
  }

  // --- spend priority ---
  {
    const u = await createTestUser(0);
    const uid = Number(u.id);
    const soon = new Date(Date.now() + 60_000);
    const later = new Date(Date.now() + 120_000);
    await prisma.$transaction(async (tx) => {
      await customerWalletCredit(tx, {
        userId: uid,
        amountMilli: toMilli(10),
        transactionType: 'promotional',
        creditSource: 'promotional',
        idempotencyKey: `${TAG}:prio:personal`,
        expiresAt: null,
      });
      await customerWalletCredit(tx, {
        userId: uid,
        amountMilli: toMilli(5),
        transactionType: 'promotional',
        creditSource: 'promotional',
        idempotencyKey: `${TAG}:prio:later`,
        expiresAt: later,
      });
      await customerWalletCredit(tx, {
        userId: uid,
        amountMilli: toMilli(5),
        transactionType: 'promotional',
        creditSource: 'promotional',
        idempotencyKey: `${TAG}:prio:soon`,
        expiresAt: soon,
      });
    });
    await prisma.$transaction((tx) =>
      customerWalletDebit(tx, {
        userId: uid,
        amountMilli: toMilli(7),
        transactionType: 'order_place',
        reference: '9001',
        idempotencyKey: `${TAG}:prio:debit`,
      })
    );
    const soonBucket = await prisma.wallet_credit_buckets.findFirst({
      where: { user_id: uid, idempotency_key: `${TAG}:prio:soon:bucket` },
    });
    const laterBucket = await prisma.wallet_credit_buckets.findFirst({
      where: { user_id: uid, idempotency_key: `${TAG}:prio:later:bucket` },
    });
    assertOk(
      'earliest-expiring spent first',
      Boolean(soonBucket && Number(soonBucket.remaining_amount) === 0),
      `soon remaining=${soonBucket?.remaining_amount}`
    );
    assertOk(
      'later bucket partially used',
      Boolean(laterBucket && Number(laterBucket.remaining_amount) === 3),
      `later remaining=${laterBucket?.remaining_amount}`
    );
    await cleanupUser(uid);
  }

  // --- insufficient + concurrent debit ---
  {
    const u = await createTestUser(0);
    const uid = Number(u.id);
    await prisma.$transaction((tx) =>
      customerWalletCredit(tx, {
        userId: uid,
        amountMilli: toMilli(10),
        transactionType: 'add_fund_by_admin',
        idempotencyKey: `${TAG}:insuf:credit`,
      })
    );
    let insufficient = false;
    try {
      await prisma.$transaction((tx) =>
        customerWalletDebit(tx, {
          userId: uid,
          amountMilli: toMilli(15),
          transactionType: 'order_place',
          reference: '9002',
          idempotencyKey: `${TAG}:insuf:debit`,
        })
      );
    } catch (e) {
      insufficient = e instanceof CustomerWalletError && e.code === 'insufficient_balance';
    }
    assertOk('rejects insufficient balance', insufficient);

    await prisma.$transaction((tx) =>
      customerWalletCredit(tx, {
        userId: uid,
        amountMilli: toMilli(10),
        transactionType: 'add_fund_by_admin',
        idempotencyKey: `${TAG}:race:credit`,
      })
    );

    const results = await Promise.allSettled([
      prisma.$transaction((tx) =>
        customerWalletDebit(tx, {
          userId: uid,
          amountMilli: toMilli(15),
          transactionType: 'order_place',
          reference: '9003a',
          idempotencyKey: `${TAG}:race:a`,
        })
      ),
      prisma.$transaction((tx) =>
        customerWalletDebit(tx, {
          userId: uid,
          amountMilli: toMilli(15),
          transactionType: 'order_place',
          reference: '9003b',
          idempotencyKey: `${TAG}:race:b`,
        })
      ),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled').length;
    const rejected = results.filter((r) => r.status === 'rejected').length;
    assertOk('concurrent double-spend allows only one', fulfilled === 1 && rejected === 1, `f=${fulfilled} r=${rejected}`);
    await cleanupUser(uid);
  }

  // --- idempotent credit / add_fund hook ---
  {
    const u = await createTestUser(0);
    const uid = Number(u.id);
    const wp = await prisma.wallet_payments.create({
      data: {
        user_id: uid,
        amount: 25,
        payment_status: 'paid',
        payment_method: 'hyper_pay',
        created_at: new Date(),
        updated_at: new Date(),
      },
    });
    const payId = Number(wp.id);
    await createWalletTransaction(prisma, {
      userId: uid,
      amount: 25,
      transactionType: 'add_fund',
      reference: 'hyper_pay',
      walletPaymentId: payId,
      skipStatusCheck: true,
    });
    await createWalletTransaction(prisma, {
      userId: uid,
      amount: 25,
      transactionType: 'add_fund',
      reference: 'hyper_pay',
      walletPaymentId: payId,
      skipStatusCheck: true,
    });
    const idemCount = await prisma.wallet_ledger_idempotency.count({
      where: { user_id: uid, idempotency_key: { contains: String(payId) } },
    });
    assertOk('duplicate add_fund callback idempotent', idemCount >= 1);
    const userAfter = await prisma.users.findUnique({ where: { id: u.id } });
    assertOk('add_fund credited once', Number(userAfter?.wallet_balance) === 25);
    await prisma.wallet_payments.delete({ where: { id: wp.id } }).catch(() => undefined);
    await cleanupUser(uid);
  }

  // --- refund restores expiry ---
  {
    const u = await createTestUser(0);
    const uid = Number(u.id);
    const exp = new Date(Date.now() + 3600_000);
    await prisma.$transaction(async (tx) => {
      await customerWalletCredit(tx, {
        userId: uid,
        amountMilli: toMilli(20),
        transactionType: 'promotional',
        creditSource: 'promotional',
        idempotencyKey: `${TAG}:ref:credit`,
        expiresAt: exp,
      });
    });
    await prisma.$transaction((tx) =>
      customerWalletDebit(tx, {
        userId: uid,
        amountMilli: toMilli(20),
        transactionType: 'order_place',
        reference: '9100',
        idempotencyKey: ledgerIdempotencyKey('debit', 'order_place', '9100'),
      })
    );
    await prisma.$transaction((tx) =>
      customerWalletCredit(tx, {
        userId: uid,
        amountMilli: toMilli(20),
        transactionType: 'order_refund',
        idempotencyKey: ledgerIdempotencyKey('credit', 'order_refund', '9100'),
        reference: '9100',
        restoreFromOrderId: 9100,
      })
    );
    const restored = await prisma.wallet_credit_buckets.findFirst({
      where: {
        user_id: uid,
        source_reference: '9100',
        remaining_amount: { gt: 0 },
      },
    });
    assertOk('refund restores expiring bucket', restored?.expires_at != null);
    await prisma.$transaction((tx) =>
      customerWalletCredit(tx, {
        userId: uid,
        amountMilli: toMilli(20),
        transactionType: 'order_refund',
        idempotencyKey: ledgerIdempotencyKey('credit', 'order_refund', '9100'),
        reference: '9100',
        restoreFromOrderId: 9100,
      })
    );
    const refundIdem = await prisma.wallet_ledger_idempotency.count({
      where: { idempotency_key: ledgerIdempotencyKey('credit', 'order_refund', '9100') },
    });
    assertOk('duplicate refund idempotent', refundIdem === 1);
    await cleanupUser(uid);
  }

  // --- expiration ---
  {
    const u = await createTestUser(0);
    const uid = Number(u.id);
    const past = new Date(Date.now() - 60_000);
    await prisma.$transaction(async (tx) => {
      await customerWalletCredit(tx, {
        userId: uid,
        amountMilli: toMilli(8),
        transactionType: 'promotional',
        creditSource: 'promotional',
        idempotencyKey: `${TAG}:exp:credit`,
        expiresAt: past,
      });
    });
    const availableBefore = await computeAvailableBalanceMilli(prisma, uid);
    assertOk('expired not spendable before worker', availableBefore === 0n);
    const n = await expireDueWalletCreditBuckets(new Date());
    assertOk('expiry worker ran', n >= 1);
    const userAfter = await prisma.users.findUnique({ where: { id: u.id } });
    assertOk('balance reduced after expiry', Number(userAfter?.wallet_balance) === 0);
    await cleanupUser(uid);
  }

  // --- legacy admin credit path ---
  {
    const u = await createTestUser(0);
    const uid = Number(u.id);
    await createWalletTransaction(prisma, {
      userId: uid,
      amount: 12,
      transactionType: 'add_fund_by_admin',
      reference: 'admin-test',
      idempotencyKey: `${TAG}:admin:1`,
      skipStatusCheck: true,
    });
    const recon = await prisma.$transaction((tx) => reconcileUserWalletBuckets(tx, uid));
    assertOk('admin credit reconciles', recon.match);
    await cleanupUser(uid);
  }

  console.log('');
  if (failures > 0) {
    console.log(`${failures} test(s) failed`);
    process.exit(1);
  }
  console.log('All integration checks passed.');
}

run()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());