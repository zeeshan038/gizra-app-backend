import { delivery_man_wallets, Prisma } from '@prisma/client';

/** Waiting for the driver lock counts toward the transaction timeout, so allow more than 5s. */
export const DRIVER_WALLET_TX_OPTIONS = { maxWait: 10_000, timeout: 20_000 } as const;

/** Window in which an identical money request is treated as a double submit. */
export const DUPLICATE_SUBMIT_WINDOW_MS = 60_000;

export class DuplicateMoneyRequestError extends Error {
  readonly statusCode = 409;
  constructor(message = 'This request was just submitted. Check the history before trying again.') {
    super(message);
    this.name = 'DuplicateMoneyRequestError';
  }
}

export function duplicateWindowStart(): Date {
  return new Date(Date.now() - DUPLICATE_SUBMIT_WINDOW_MS);
}

/**
 * Serialises all money changes for one driver until the transaction ends, then returns the wallet
 * as it is now (creating it if missing). Every `delivery_man_wallets` writer must call this before
 * it reads balances.
 *
 * To avoid deadlocks: take it before updating any other wallet row, and when locking several
 * drivers in one transaction, lock them in ascending id order.
 */
export async function lockDriverWallet(
  tx: Prisma.TransactionClient,
  deliveryManId: number | bigint | Prisma.Decimal
): Promise<delivery_man_wallets> {
  const dmId = Number(deliveryManId);
  if (!Number.isInteger(dmId) || dmId <= 0) throw new Error('Invalid delivery man id');

  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dm:wallet:${dmId}`}))`;

  const existing = await tx.delivery_man_wallets.findFirst({
    where: { delivery_man_id: dmId },
    orderBy: { id: 'asc' },
  });
  if (existing) return existing;

  const now = new Date();
  return tx.delivery_man_wallets.create({
    data: { delivery_man_id: dmId, created_at: now, updated_at: now },
  });
}
