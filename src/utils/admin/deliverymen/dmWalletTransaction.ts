import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import {
  DRIVER_WALLET_TX_OPTIONS,
  DuplicateMoneyRequestError,
  duplicateWindowStart,
  lockDriverWallet,
} from '../../deliveryman/driverWalletLock';

/**
 * Credits the driver wallet inside the caller's transaction, so the credit commits or rolls back
 * together with whatever record authorised it.
 */
export async function creditDriverWalletInTx(
  tx: Prisma.TransactionClient,
  deliveryManId: number,
  amount: number,
  reference: string | null,
  type: string
): Promise<bigint> {
  const wallet = await lockDriverWallet(tx, deliveryManId);
  const now = new Date();

  const updated = await tx.delivery_man_wallets.update({
    where: { id: wallet.id },
    data: { total_earning: { increment: amount }, updated_at: now },
  });

  const transaction = await tx.wallet_transactions.create({
    data: {
      transaction_id: randomUUID(),
      reference,
      transaction_type: type,
      admin_bonus: amount,
      credit: amount,
      debit: 0,
      balance: updated.total_earning,
      delivery_man_id: deliveryManId,
      created_at: now,
      updated_at: now,
    },
  });

  await tx.expenses.create({
    data: {
      type,
      amount,
      created_by: 'admin',
      delivery_man_id: deliveryManId,
      created_at: now,
      updated_at: now,
    },
  });

  return transaction.id;
}

/**
 * Mirrors Laravel Helpers::dm_wallet_transaction, for manual admin bonuses.
 * Throws DuplicateMoneyRequestError for a repeat of the same bonus within the duplicate window.
 */
export async function dmWalletTransaction(
  deliveryManId: number,
  amount: number,
  reference: string | null = null,
  type = 'dm_admin_bonus'
): Promise<boolean> {
  if (!Number.isFinite(amount) || amount <= 0) return false;

  try {
    await prisma.$transaction(async (tx) => {
      // Lock first, so a concurrent identical request is visible to the check below.
      await lockDriverWallet(tx, deliveryManId);
      const repeat = await tx.wallet_transactions.findFirst({
        where: {
          delivery_man_id: deliveryManId,
          transaction_type: type,
          // Rounded as the column stores it, or a repeat with more decimals would not match.
          credit: new Prisma.Decimal(amount).toDecimalPlaces(3),
          // An empty reference is stored as '' and a missing one as NULL.
          ...(reference ? { reference } : { OR: [{ reference: null }, { reference: '' }] }),
          created_at: { gte: duplicateWindowStart() },
        },
        select: { id: true },
      });
      if (repeat) throw new DuplicateMoneyRequestError();

      await creditDriverWalletInTx(tx, deliveryManId, amount, reference, type);
    }, DRIVER_WALLET_TX_OPTIONS);
    return true;
  } catch (e) {
    if (e instanceof DuplicateMoneyRequestError) throw e;
    console.error('[dmWalletTransaction]', e);
    return false;
  }
}
