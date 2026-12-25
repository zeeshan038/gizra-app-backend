import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import {
  addFundBonusIdempotencyKey,
  creditSourceForTransactionType,
  legacyBackfillIdempotencyKey,
  ledgerIdempotencyKey,
  WALLET_TX_CREDIT_EXPIRED,
} from './constants';
import { CustomerWalletError } from './errors';
import { addMilli, fromMilli, milliToDecimal, minMilli, subMilli, toMilli } from './money';

type Tx = Prisma.TransactionClient;

export function isPrismaRootClient(db: unknown): boolean {
  return Boolean(db && typeof db === 'object' && '$connect' in db);
}

export async function lockCustomerWalletUser(tx: Tx, userId: number): Promise<void> {
  await tx.$executeRaw`SELECT id FROM users WHERE id = ${BigInt(userId)} FOR UPDATE`;
}

type BucketRow = {
  id: bigint;
  remaining_amount: Prisma.Decimal;
  expires_at: Date | null;
  credit_source: string;
};

function bucketSpendableAt(row: BucketRow, now: Date): boolean {
  const remaining = toMilli(row.remaining_amount);
  if (remaining <= 0n) return false;
  if (row.expires_at != null && row.expires_at.getTime() <= now.getTime()) return false;
  return true;
}

/** Spending priority: earliest-expiring promo first, then other expiring, then non-expiring. */
function sortBucketsForSpend(rows: BucketRow[], now: Date): BucketRow[] {
  const eligible = rows.filter((r) => bucketSpendableAt(r, now));
  return eligible.sort((a, b) => {
    const aExp = a.expires_at;
    const bExp = b.expires_at;
    if (aExp && bExp) {
      const diff = aExp.getTime() - bExp.getTime();
      if (diff !== 0) return diff;
      return Number(a.id - b.id);
    }
    if (aExp && !bExp) return -1;
    if (!aExp && bExp) return 1;
    return Number(a.id - b.id);
  });
}

async function findIdempotentLedgerTx(
  tx: Tx,
  idempotencyKey: string
): Promise<{ id: bigint } | null> {
  const row = await tx.wallet_ledger_idempotency.findUnique({
    where: { idempotency_key: idempotencyKey },
    select: { wallet_transaction_id: true },
  });
  if (!row) return null;
  const wt = await tx.wallet_transactions.findUnique({
    where: { id: row.wallet_transaction_id },
    select: { id: true },
  });
  return wt;
}

async function recordIdempotency(
  tx: Tx,
  userId: number,
  idempotencyKey: string,
  walletTransactionId: bigint
): Promise<void> {
  await tx.wallet_ledger_idempotency.create({
    data: {
      user_id: userId,
      idempotency_key: idempotencyKey,
      wallet_transaction_id: walletTransactionId,
    },
  });
}

async function loadUserBalanceMilli(tx: Tx, userId: number): Promise<bigint> {
  const user = await tx.users.findUnique({
    where: { id: BigInt(userId) },
    select: { wallet_balance: true },
  });
  if (!user) throw new CustomerWalletError('Customer not found', 'not_found');
  return toMilli(user.wallet_balance);
}

async function loadSpendableBuckets(tx: Tx, userId: number, now: Date): Promise<BucketRow[]> {
  const rows = await tx.wallet_credit_buckets.findMany({
    where: {
      user_id: userId,
      remaining_amount: { gt: 0 },
    },
    select: {
      id: true,
      remaining_amount: true,
      expires_at: true,
      credit_source: true,
    },
  });
  return sortBucketsForSpend(rows, now);
}

export async function computeAvailableBalanceMilli(
  tx: Tx,
  userId: number,
  now = new Date()
): Promise<bigint> {
  const buckets = await loadSpendableBuckets(tx, userId, now);
  let sum = 0n;
  for (const b of buckets) {
    sum = addMilli(sum, toMilli(b.remaining_amount));
  }
  return sum;
}

export async function reconcileUserWalletBuckets(
  tx: Tx,
  userId: number
): Promise<{ walletBalanceMilli: bigint; bucketsTotalMilli: bigint; match: boolean }> {
  const walletBalanceMilli = await loadUserBalanceMilli(tx, userId);
  const agg = await tx.wallet_credit_buckets.aggregate({
    where: { user_id: userId, remaining_amount: { gt: 0 } },
    _sum: { remaining_amount: true },
  });
  const bucketsTotalMilli = toMilli(agg._sum.remaining_amount ?? 0);
  const match = walletBalanceMilli === bucketsTotalMilli;
  return { walletBalanceMilli, bucketsTotalMilli, match };
}

type CreditBucketInput = {
  amountMilli: bigint;
  creditSource: string;
  description?: string | null;
  expiresAt?: Date | null;
  sourceReference?: string | null;
  idempotencyKey: string;
  walletTransactionId?: bigint;
};

async function createCreditBucketIfAbsent(
  tx: Tx,
  userId: number,
  input: CreditBucketInput
): Promise<{ id: bigint; created: boolean }> {
  const existing = await tx.wallet_credit_buckets.findUnique({
    where: { idempotency_key: input.idempotencyKey },
    select: { id: true },
  });
  if (existing) return { id: existing.id, created: false };

  const row = await tx.wallet_credit_buckets.create({
    data: {
      user_id: userId,
      original_amount: milliToDecimal(input.amountMilli),
      remaining_amount: milliToDecimal(input.amountMilli),
      credit_source: input.creditSource,
      description: input.description ?? null,
      expires_at: input.expiresAt ?? null,
      source_reference: input.sourceReference ?? null,
      idempotency_key: input.idempotencyKey,
      wallet_transaction_id: input.walletTransactionId ?? null,
      updated_at: new Date(),
    },
  });
  return { id: row.id, created: true };
}

async function insertLedgerRow(
  tx: Tx,
  params: {
    userId: number;
    creditMilli: bigint;
    debitMilli: bigint;
    adminBonusMilli: bigint;
    balanceAfterMilli: bigint;
    transactionType: string;
    reference: string | null;
  }
) {
  const now = new Date();
  return tx.wallet_transactions.create({
    data: {
      user_id: params.userId,
      transaction_id: randomUUID(),
      credit: milliToDecimal(params.creditMilli),
      debit: milliToDecimal(params.debitMilli),
      admin_bonus: milliToDecimal(params.adminBonusMilli),
      balance: milliToDecimal(params.balanceAfterMilli),
      transaction_type: params.transactionType,
      reference: params.reference,
      created_at: now,
      updated_at: now,
    },
  });
}

export type CustomerWalletCreditParams = {
  userId: number;
  amountMilli: bigint;
  transactionType: string;
  reference?: string | number | null;
  idempotencyKey: string;
  adminBonusMilli?: bigint;
  adminBonusIdempotencyKey?: string;
  expiresAt?: Date | null;
  description?: string | null;
  /** Refund: rebuild buckets from original order debit allocations */
  restoreFromOrderId?: number;
  creditSource?: string;
};

export async function customerWalletCredit(tx: Tx, params: CustomerWalletCreditParams) {
  if (params.amountMilli < 0n) throw new CustomerWalletError('Invalid credit amount', 'invalid_amount');
  const adminBonusMilli = params.adminBonusMilli ?? 0n;
  if (adminBonusMilli < 0n) throw new CustomerWalletError('Invalid bonus amount', 'invalid_amount');

  await lockCustomerWalletUser(tx, params.userId);
  await ensureZeroBucketLegacyCoverage(tx, params.userId);
  const replay = await findIdempotentLedgerTx(tx, params.idempotencyKey);
  if (replay) {
    return tx.wallet_transactions.findUniqueOrThrow({ where: { id: replay.id } });
  }

  const refStr = params.reference != null ? String(params.reference) : null;
  let balanceMilli = await loadUserBalanceMilli(tx, params.userId);

  const creditTotalMilli = addMilli(params.amountMilli, adminBonusMilli);
  balanceMilli = addMilli(balanceMilli, creditTotalMilli);

  const ledger = await insertLedgerRow(tx, {
    userId: params.userId,
    creditMilli: params.amountMilli,
    debitMilli: 0n,
    adminBonusMilli,
    balanceAfterMilli: balanceMilli,
    transactionType: params.transactionType,
    reference: refStr,
  });

  await recordIdempotency(tx, params.userId, params.idempotencyKey, ledger.id);

  if (params.restoreFromOrderId != null && params.transactionType === 'order_refund') {
    await restoreRefundBucketsFromOrder(tx, {
      userId: params.userId,
      orderId: params.restoreFromOrderId,
      refundAmountMilli: params.amountMilli,
      walletTransactionId: ledger.id,
      idempotencyPrefix: params.idempotencyKey,
    });
  } else if (params.amountMilli > 0n) {
    await createCreditBucketIfAbsent(tx, params.userId, {
      amountMilli: params.amountMilli,
      creditSource: params.creditSource ?? creditSourceForTransactionType(params.transactionType),
      description: params.description ?? null,
      expiresAt: params.expiresAt ?? null,
      sourceReference: refStr,
      idempotencyKey: `${params.idempotencyKey}:bucket`,
      walletTransactionId: ledger.id,
    });
  }

  if (adminBonusMilli > 0n && params.adminBonusIdempotencyKey) {
    await createCreditBucketIfAbsent(tx, params.userId, {
      amountMilli: adminBonusMilli,
      creditSource: 'top_up_bonus',
      description: 'Top-up bonus',
      expiresAt: null,
      sourceReference: refStr,
      idempotencyKey: params.adminBonusIdempotencyKey,
      walletTransactionId: ledger.id,
    });
  }

  await tx.users.update({
    where: { id: BigInt(params.userId) },
    data: { wallet_balance: milliToDecimal(balanceMilli), updated_at: new Date() },
  });

  return ledger;
}

async function restoreRefundBucketsFromOrder(
  tx: Tx,
  params: {
    userId: number;
    orderId: number;
    refundAmountMilli: bigint;
    walletTransactionId: bigint;
    idempotencyPrefix: string;
  }
) {
  const debitKey = ledgerIdempotencyKey('debit', 'order_place', String(params.orderId));
  const debitIdem = await tx.wallet_ledger_idempotency.findUnique({
    where: { idempotency_key: debitKey },
    select: { wallet_transaction_id: true },
  });

  if (!debitIdem) {
    await createCreditBucketIfAbsent(tx, params.userId, {
      amountMilli: params.refundAmountMilli,
      creditSource: 'order_refund',
      description: 'Refund (legacy debit — no bucket allocations)',
      expiresAt: null,
      sourceReference: String(params.orderId),
      idempotencyKey: `${params.idempotencyPrefix}:bucket:legacy`,
      walletTransactionId: params.walletTransactionId,
    });
    return;
  }

  const allocations = await tx.wallet_debit_allocations.findMany({
    where: { wallet_transaction_id: debitIdem.wallet_transaction_id },
    include: {
      credit_bucket: {
        select: { id: true, credit_source: true, expires_at: true, description: true },
      },
    },
  });

  if (!allocations.length) {
    await createCreditBucketIfAbsent(tx, params.userId, {
      amountMilli: params.refundAmountMilli,
      creditSource: 'order_refund',
      description: 'Refund (no allocations on debit)',
      expiresAt: null,
      sourceReference: String(params.orderId),
      idempotencyKey: `${params.idempotencyPrefix}:bucket:unallocated`,
      walletTransactionId: params.walletTransactionId,
    });
    return;
  }

  let remainingRefund = params.refundAmountMilli;
  for (let i = 0; i < allocations.length; i++) {
    const alloc = allocations[i];
    const allocMilli = toMilli(alloc.amount);
  if (allocMilli <= 0n) continue;
    const isLast = i === allocations.length - 1;
    const slice = isLast ? remainingRefund : minMilli(allocMilli, remainingRefund);
    if (slice <= 0n) break;
    remainingRefund = subMilli(remainingRefund, slice);

    const src = alloc.credit_bucket;
    await createCreditBucketIfAbsent(tx, params.userId, {
      amountMilli: slice,
      creditSource: src.credit_source,
      description: src.description ?? 'Restored from order refund',
      expiresAt: src.expires_at,
      sourceReference: String(params.orderId),
      idempotencyKey: `${params.idempotencyPrefix}:bucket:${alloc.credit_bucket_id}:${i}`,
      walletTransactionId: params.walletTransactionId,
    });
  }

  if (remainingRefund > 0n) {
    await createCreditBucketIfAbsent(tx, params.userId, {
      amountMilli: remainingRefund,
      creditSource: 'order_refund',
      description: 'Refund remainder',
      expiresAt: null,
      sourceReference: String(params.orderId),
      idempotencyKey: `${params.idempotencyPrefix}:bucket:remainder`,
      walletTransactionId: params.walletTransactionId,
    });
  }
}

export type CustomerWalletDebitParams = {
  userId: number;
  amountMilli: bigint;
  transactionType: string;
  reference?: string | number | null;
  idempotencyKey: string;
};

export async function customerWalletDebit(tx: Tx, params: CustomerWalletDebitParams) {
  if (params.amountMilli <= 0n) throw new CustomerWalletError('Invalid debit amount', 'invalid_amount');

  await lockCustomerWalletUser(tx, params.userId);
  await ensureZeroBucketLegacyCoverage(tx, params.userId);
  const replay = await findIdempotentLedgerTx(tx, params.idempotencyKey);
  if (replay) {
    return tx.wallet_transactions.findUniqueOrThrow({ where: { id: replay.id } });
  }

  const now = new Date();
  const available = await computeAvailableBalanceMilli(tx, params.userId, now);
  if (available < params.amountMilli) {
    throw new CustomerWalletError('Insufficient wallet balance', 'insufficient_balance');
  }

  let balanceMilli = await loadUserBalanceMilli(tx, params.userId);
  if (balanceMilli < params.amountMilli) {
    throw new CustomerWalletError('Insufficient wallet balance', 'insufficient_balance');
  }
  balanceMilli = subMilli(balanceMilli, params.amountMilli);

  const refStr = params.reference != null ? String(params.reference) : null;
  const ledger = await insertLedgerRow(tx, {
    userId: params.userId,
    creditMilli: 0n,
    debitMilli: params.amountMilli,
    adminBonusMilli: 0n,
    balanceAfterMilli: balanceMilli,
    transactionType: params.transactionType,
    reference: refStr,
  });

  await recordIdempotency(tx, params.userId, params.idempotencyKey, ledger.id);

  let toAllocate = params.amountMilli;
  const buckets = await loadSpendableBuckets(tx, params.userId, now);
  for (const bucket of buckets) {
    if (toAllocate <= 0n) break;
    const bucketMilli = toMilli(bucket.remaining_amount);
    if (bucketMilli <= 0n) continue;
    const take = minMilli(bucketMilli, toAllocate);
    toAllocate = subMilli(toAllocate, take);
    const newRemaining = subMilli(bucketMilli, take);
    await tx.wallet_credit_buckets.update({
      where: { id: bucket.id },
      data: {
        remaining_amount: milliToDecimal(newRemaining),
        updated_at: new Date(),
      },
    });
    await tx.wallet_debit_allocations.create({
      data: {
        wallet_transaction_id: ledger.id,
        credit_bucket_id: bucket.id,
        amount: milliToDecimal(take),
      },
    });
  }

  if (toAllocate > 0n) {
    throw new CustomerWalletError('Insufficient wallet balance', 'insufficient_balance');
  }

  await tx.users.update({
    where: { id: BigInt(params.userId) },
    data: { wallet_balance: milliToDecimal(balanceMilli), updated_at: new Date() },
  });

  return ledger;
}

/** Expire one bucket's remaining balance (promotional / expires_at set only). */
export async function expireWalletCreditBucket(
  tx: Tx,
  bucketId: bigint,
  now: Date
): Promise<boolean> {
  const owner = await tx.wallet_credit_buckets.findUnique({
    where: { id: bucketId },
    select: { user_id: true },
  });
  if (!owner) return false;
  const userId = Number(owner.user_id);

  // Checkout holds this same lock while spending, so read the bucket only after acquiring it.
  await lockCustomerWalletUser(tx, userId);
  const bucket = await tx.wallet_credit_buckets.findUnique({ where: { id: bucketId } });
  if (!bucket) return false;
  if (bucket.expires_at == null) return false;
  if (bucket.expires_at.getTime() > now.getTime()) return false;

  const remainingMilli = toMilli(bucket.remaining_amount);
  if (remainingMilli <= 0n) return false;

  const idempotencyKey = ledgerIdempotencyKey('expire', WALLET_TX_CREDIT_EXPIRED, String(bucketId));
  const replay = await findIdempotentLedgerTx(tx, idempotencyKey);
  if (replay) return false;

  let balanceMilli = await loadUserBalanceMilli(tx, userId);
  if (balanceMilli < remainingMilli) {
    throw new CustomerWalletError('Wallet balance/bucket mismatch', 'reconciliation_mismatch');
  }
  balanceMilli = subMilli(balanceMilli, remainingMilli);

  const ledger = await insertLedgerRow(tx, {
    userId,
    creditMilli: 0n,
    debitMilli: remainingMilli,
    adminBonusMilli: 0n,
    balanceAfterMilli: balanceMilli,
    transactionType: WALLET_TX_CREDIT_EXPIRED,
    reference: String(bucketId),
  });
  await recordIdempotency(tx, userId, idempotencyKey, ledger.id);

  await tx.wallet_debit_allocations.create({
    data: {
      wallet_transaction_id: ledger.id,
      credit_bucket_id: bucketId,
      amount: milliToDecimal(remainingMilli),
    },
  });

  await tx.wallet_credit_buckets.update({
    where: { id: bucketId },
    data: { remaining_amount: milliToDecimal(0n), updated_at: new Date() },
  });

  await tx.users.update({
    where: { id: BigInt(userId) },
    data: { wallet_balance: milliToDecimal(balanceMilli), updated_at: new Date() },
  });

  return true;
}

export async function ensureLegacyBackfillBucket(
  tx: Tx,
  userId: number,
  idempotencyKey: string,
  amountMilli: bigint
): Promise<{ created: boolean }> {
  if (amountMilli <= 0n) return { created: false };
  const { created } = await createCreditBucketIfAbsent(tx, userId, {
    amountMilli,
    creditSource: 'legacy_backfill',
    description: 'Legacy wallet balance (pre bucket migration)',
    expiresAt: null,
    sourceReference: 'backfill',
    idempotencyKey,
  });
  return { created };
}

/** If user has balance but no buckets yet (pre-backfill), create a single legacy lot before spend/credit. */
export async function ensureZeroBucketLegacyCoverage(tx: Tx, userId: number): Promise<void> {
  const recon = await reconcileUserWalletBuckets(tx, userId);
  if (recon.match) return;
  if (recon.bucketsTotalMilli === 0n && recon.walletBalanceMilli > 0n) {
    await ensureLegacyBackfillBucket(
      tx,
      userId,
      legacyBackfillIdempotencyKey(userId),
      recon.walletBalanceMilli
    );
  }
}

export { addFundBonusIdempotencyKey, ledgerIdempotencyKey, fromMilli, toMilli };