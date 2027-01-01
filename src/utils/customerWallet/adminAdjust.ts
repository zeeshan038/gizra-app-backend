import { createHash } from 'crypto';
import prisma from '../../config/database';
import { notifyWalletCredit } from '../notifications/walletCreditNotification';
import { writeAdminWalletLog } from './adminCredit';
import { WALLET_TX_ADMIN_CREDIT, WALLET_TX_ADMIN_DEBIT, WALLET_TX_PROMO_CREDIT } from './constants';
import {
  customerWalletCredit,
  customerWalletDebit,
  lockCustomerWalletUser,
} from './customerWalletService';
import { CustomerWalletError } from './errors';
import { fromMilli, toMilli } from './money';

export type AdminCreditType = 'permanent' | 'promotional';

export type AdminWalletChange = {
  adminId: number;
  customerId: number;
  /** Positive; `direction` decides the sign. */
  amount: number;
  reason: string;
  ip?: string | null;
} & (
  | { direction: 'debit' }
  | { direction: 'credit'; creditType: AdminCreditType; expiresAt?: Date | null }
);

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export function assertFutureExpiry(expiresAt: Date | null | undefined): void {
  if (expiresAt && expiresAt.getTime() <= Date.now()) {
    throw new CustomerWalletError('Expiry date must be in the future', 'invalid_amount');
  }
}

/**
 * Applies one admin credit or debit, then notifies the customer of a new credit.
 */
export async function changeWalletByAdmin(
  params: AdminWalletChange,
  ledgerKey: string,
  bulkCreditId?: string
) {
  const result = await applyWalletChange(params, ledgerKey, bulkCreditId);
  // Outside the transaction: the money is committed whatever happens to the notification.
  if (params.direction === 'credit' && !result.duplicate) {
    await notifyWalletCredit({
      customerId: params.customerId,
      amount: params.amount,
      walletTransactionId: result.id,
      expiresAt: params.expiresAt,
    });
  }
  return result;
}

/**
 * Applies one admin credit or debit and its audit row in one transaction.
 * The same `ledgerKey` is applied once; reusing it for a different change is a conflict.
 */
async function applyWalletChange(
  params: AdminWalletChange,
  ledgerKey: string,
  bulkCreditId?: string
): Promise<{ id: bigint; transactionId: string; balance: number; duplicate: boolean }> {
  const amountMilli = toMilli(params.amount);
  const isCredit = params.direction === 'credit';
  const expiresAt = isCredit ? params.expiresAt ?? null : null;
  const transactionType = !isCredit
    ? WALLET_TX_ADMIN_DEBIT
    : params.creditType === 'promotional'
      ? WALLET_TX_PROMO_CREDIT
      : WALLET_TX_ADMIN_CREDIT;

  return prisma.$transaction(async (tx) => {
    await lockCustomerWalletUser(tx, params.customerId);

    const prior = await tx.wallet_ledger_idempotency.findUnique({
      where: { idempotency_key: ledgerKey },
    });
    if (prior) {
      const row = await tx.wallet_transactions.findUniqueOrThrow({
        where: { id: prior.wallet_transaction_id },
      });
      const bucket = await tx.wallet_credit_buckets.findUnique({
        where: { idempotency_key: `${ledgerKey}:bucket` },
        select: { expires_at: true },
      });
      const same =
        row.transaction_type === transactionType &&
        toMilli(isCredit ? row.credit : row.debit) === amountMilli &&
        (bucket?.expires_at?.getTime() ?? null) === (expiresAt?.getTime() ?? null);
      if (!same) {
        throw new CustomerWalletError(
          'This idempotency key was already used for a different wallet change',
          'idempotency_conflict'
        );
      }
      return {
        id: row.id,
        transactionId: row.transaction_id,
        balance: Number(row.balance),
        duplicate: true,
      };
    }

    assertFutureExpiry(expiresAt);
    const common = {
      userId: params.customerId,
      amountMilli,
      transactionType,
      // Customers can see the reference, so the reason is kept in the audit log only.
      reference: bulkCreditId ? `bulk:${bulkCreditId}` : null,
      idempotencyKey: ledgerKey,
    };
    const row = isCredit
      ? await customerWalletCredit(tx, { ...common, expiresAt })
      : await customerWalletDebit(tx, common);

    const balance = fromMilli(toMilli(row.balance));
    await writeAdminWalletLog(tx, {
      adminId: params.adminId,
      ip: params.ip,
      actionType: isCredit ? 'wallet_credit' : 'wallet_debit',
      ledgerId: row.id,
      details: `${isCredit ? 'Credited' : 'Debited'} ${params.amount} ${isCredit ? 'to' : 'from'} customer ${params.customerId}: ${params.reason}`,
      state: {
        customer_id: params.customerId,
        amount: params.amount,
        reason: params.reason,
        transaction_type: transactionType,
        expires_at: expiresAt?.toISOString() ?? null,
        transaction_id: row.transaction_id,
        balance_after: balance,
        bulk_credit_id: bulkCreditId ?? null,
      },
    });
    return { id: row.id, transactionId: row.transaction_id, balance, duplicate: false };
  });
}

/** Single-customer change. One client key covers credits and debits of that customer. */
export function adjustWalletByAdmin(params: AdminWalletChange, clientKey: string) {
  return changeWalletByAdmin(params, `admin_adjust:${params.customerId}:${sha256(clientKey)}`);
}
