import { createHash } from 'crypto';
import type { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { notifyWalletCredit } from '../notifications/walletCreditNotification';
import { createWalletTransaction } from '../consumer/walletTransactions';
import { ledgerIdempotencyKey } from './constants';
import { lockCustomerWalletUser, toMilli } from './customerWalletService';
import { CustomerWalletError } from './errors';

const TYPE = 'add_fund_by_admin';
export const ADMIN_CREDIT_LOG_MODEL = 'wallet_transactions';
/** Without a key or reference, an identical credit this soon is treated as a retry. */
const RETRY_WINDOW_MS = 60_000;

/** Audit row for one ledger row. Call it in the transaction that writes the ledger row. */
export async function writeAdminWalletLog(
  tx: Prisma.TransactionClient,
  params: {
    adminId: number;
    ip?: string | null;
    actionType: 'wallet_credit' | 'wallet_debit';
    ledgerId: bigint;
    details: string;
    state: Record<string, unknown>;
  }
): Promise<void> {
  const now = new Date();
  await tx.logs.create({
    data: {
      logable_id: params.adminId,
      logable_type: 'App\\Models\\Admin',
      action_type: params.actionType,
      model: ADMIN_CREDIT_LOG_MODEL,
      model_id: params.ledgerId.toString(),
      action_details: params.details.slice(0, 255),
      ip_address: params.ip ?? null,
      after_state: JSON.stringify(params.state),
      created_at: now,
      updated_at: now,
    },
  });
}

/** Credits a customer and records which admin did it, in one transaction. */
export async function creditWalletByAdmin(params: {
  adminId: number;
  customerId: number;
  amount: number;
  reference?: string | null;
  idempotencyKey?: string | null;
  ip?: string | null;
}): Promise<{ id: bigint; transactionId: string; duplicate: boolean }> {
  const reference = params.reference?.trim() || null;
  const clientKey = params.idempotencyKey?.trim() || null;
  const amountMilli = toMilli(params.amount);

  const result = await prisma.$transaction(async (tx) => {
    // Serializes credits for this customer, so the duplicate checks below are reliable.
    await lockCustomerWalletUser(tx, params.customerId);

    // Hashed because the ledger key column is as long as a reference may be.
    const token = clientKey ? `key:${clientKey}` : reference ? `ref:${reference}` : null;
    const ledgerKey = token
      ? ledgerIdempotencyKey(
          'credit',
          TYPE,
          `${params.customerId}:${createHash('sha256').update(token).digest('hex')}`
        )
      : null;

    let existing = null;
    if (ledgerKey) {
      const prior = await tx.wallet_ledger_idempotency.findUnique({
        where: { idempotency_key: ledgerKey },
      });
      if (prior) {
        existing = await tx.wallet_transactions.findUniqueOrThrow({
          where: { id: prior.wallet_transaction_id },
        });
        if (toMilli(existing.credit) !== amountMilli) {
          throw new CustomerWalletError(
            'This reference was already used for this customer with a different amount',
            'idempotency_conflict'
          );
        }
      }
    } else {
      existing = await tx.wallet_transactions.findFirst({
        where: {
          user_id: params.customerId,
          delivery_man_id: null,
          transaction_type: TYPE,
          credit: params.amount,
          reference: null,
          created_at: { gte: new Date(Date.now() - RETRY_WINDOW_MS) },
        },
        orderBy: { id: 'desc' },
      });
    }
    if (existing) {
      return { id: existing.id, transactionId: existing.transaction_id, duplicate: true };
    }

    const row = await createWalletTransaction(tx, {
      userId: params.customerId,
      amount: params.amount,
      transactionType: TYPE,
      reference,
      idempotencyKey:
        ledgerKey ??
        ledgerIdempotencyKey('credit', TYPE, `${params.customerId}:${Date.now()}`),
      skipStatusCheck: true,
    });
    if (!row) throw new Error('Failed to create transaction');

    await writeAdminWalletLog(tx, {
      adminId: params.adminId,
      ip: params.ip,
      actionType: 'wallet_credit',
      ledgerId: row.id,
      details: `Credited ${params.amount} to customer ${params.customerId} (${row.transaction_id})`,
      state: {
        customer_id: params.customerId,
        amount: params.amount,
        reference,
        transaction_id: row.transaction_id,
      },
    });
    return { id: row.id, transactionId: row.transaction_id, duplicate: false };
  });

  if (!result.duplicate) {
    await notifyWalletCredit({
      customerId: params.customerId,
      amount: params.amount,
      walletTransactionId: result.id,
    });
  }
  return result;
}
