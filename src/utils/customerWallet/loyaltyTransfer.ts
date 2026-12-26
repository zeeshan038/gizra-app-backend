import { randomUUID } from 'crypto';
import prisma from '../../config/database';
import { createLoyaltyPointTransaction, createWalletTransaction } from '../consumer/walletTransactions';
import { ledgerIdempotencyKey } from './constants';
import { lockCustomerWalletUser } from './customerWalletService';
import { CustomerWalletError } from './errors';

/** Deducts points and credits the wallet in one transaction. */
export async function transferLoyaltyPointsToWallet(params: {
  userId: number;
  point: number;
  minimumPoints: number;
  reference?: string | null;
  idempotencyKey?: string | null;
}): Promise<{ duplicate: boolean }> {
  const { userId, point } = params;
  const clientKey = params.idempotencyKey?.trim();
  // Without a client key every request is its own transfer.
  const ledgerKey = ledgerIdempotencyKey(
    'credit',
    'loyalty_point',
    `${userId}:${clientKey ? `key:${clientKey}` : randomUUID()}`
  );

  return prisma.$transaction(async (tx) => {
    await lockCustomerWalletUser(tx, userId);

    const prior = await tx.wallet_ledger_idempotency.findUnique({
      where: { idempotency_key: ledgerKey },
    });
    if (prior) {
      const credit = await tx.wallet_transactions.findUniqueOrThrow({
        where: { id: prior.wallet_transaction_id },
      });
      const original = await tx.loyalty_point_transactions.findFirst({
        where: { user_id: userId, reference: credit.transaction_id },
      });
      if (Number(original?.debit) !== point) {
        throw new CustomerWalletError(
          'This idempotency key was already used for a different transfer',
          'idempotency_conflict'
        );
      }
      return { duplicate: true };
    }

    // Read under the lock, so concurrent transfers cannot spend the same points.
    const user = await tx.users.findUnique({
      where: { id: BigInt(userId) },
      select: { loyalty_point: true },
    });
    const current = Number(user?.loyalty_point ?? 0);
    if (current <= 0 || current < params.minimumPoints || point > current) {
      throw new CustomerWalletError('Insufficient point', 'insufficient_points');
    }

    const credit = await createWalletTransaction(tx, {
      userId,
      amount: point,
      transactionType: 'loyalty_point',
      reference: params.reference?.trim() || null,
      idempotencyKey: ledgerKey,
    });
    if (!credit) throw new CustomerWalletError('Customer wallet is disabled', 'disabled');
    if (Number(credit.credit) <= 0) {
      throw new CustomerWalletError(
        'Not enough points to convert to wallet balance',
        'insufficient_points'
      );
    }
    const debit = await createLoyaltyPointTransaction(tx, {
      userId,
      amount: point,
      transactionType: 'point_to_wallet',
      reference: credit.transaction_id,
    });
    if (!debit) throw new Error('Loyalty points are disabled');
    return { duplicate: false };
  });
}
