import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { addFundIdempotencyKey } from '../customerWallet/constants';
import { createWalletTransaction } from '../consumer/walletTransactions';
import {
  HypPaymentCommitError,
  lockPaymentRow,
  markPaymentPaidInTx,
  recordFinancialException,
} from './hypAtomicPaymentCommit';
import { HYP_CHECKOUT_CURRENCY } from './hyperPayConfig';
import { hyperPayLog } from './hyperPayLogger';
import { findPaymentRequestById, type PaymentRequestRow } from './paymentRequestRepository';

export const WALLET_TOP_UP_ATTRIBUTE = 'wallet_payments';

export type WalletTopUpCommitResult = {
  walletPaymentId: bigint;
  alreadyProcessed: boolean;
  duplicateSuccessfulCharge: boolean;
};

/** The charge does not match the top-up it claims to pay. Retrying cannot fix it. */
export class WalletTopUpMismatchError extends HypPaymentCommitError {
  constructor(message: string) {
    super(message);
    this.name = 'WalletTopUpMismatchError';
  }
}

const toCents = (amount: unknown): number => Math.round(Number(amount) * 100);

export async function recordWalletTopUpManualReview(
  payment: PaymentRequestRow,
  gatewayTransactionId: string,
  reason: string
): Promise<void> {
  hyperPayLog('wallet_top_up_manual_review', { payment_id: payment.id, reason });
  await prisma.$transaction((tx) =>
    recordFinancialException(
      tx,
      {
        // Top-ups have no order; the wallet payment id is in the detail text.
        orderId: 0n,
        paymentRequestId: payment.id,
        gatewayTransactionId,
        amount: payment.payment_amount,
        detail: `Wallet top-up ${payment.attribute_id ?? '?'}: ${reason}`,
      },
      'manual_review_required'
    )
  );
}

async function commitInTransaction(
  tx: Prisma.TransactionClient,
  input: {
    paymentRequestId: string;
    hypTransactionId: string;
    gatewaySign: string | null;
    gatewayAmount: number;
  }
): Promise<WalletTopUpCommitResult> {
  const payment = await lockPaymentRow(tx, input.paymentRequestId);
  if (!payment) throw new HypPaymentCommitError('Payment request not found');
  if (
    payment.attribute !== WALLET_TOP_UP_ATTRIBUTE ||
    !payment.attribute_id ||
    !/^\d+$/.test(payment.attribute_id)
  ) {
    throw new WalletTopUpMismatchError('Payment is not linked to a wallet top-up');
  }

  const walletPaymentId = BigInt(payment.attribute_id);
  await tx.$executeRaw`SELECT id FROM wallet_payments WHERE id = ${walletPaymentId} FOR UPDATE`;
  const topUp = await tx.wallet_payments.findUnique({ where: { id: walletPaymentId } });
  if (!topUp) throw new WalletTopUpMismatchError('Wallet payment not found');

  const userId = Number(topUp.user_id);
  if (payment.payer_id !== String(userId)) {
    throw new WalletTopUpMismatchError('Payer does not match the wallet owner');
  }
  if (payment.currency_code.toUpperCase() !== HYP_CHECKOUT_CURRENCY) {
    throw new WalletTopUpMismatchError('Currency mismatch');
  }
  const cents = toCents(topUp.amount);
  if (
    cents <= 0 ||
    toCents(payment.payment_amount) !== cents ||
    toCents(input.gatewayAmount) !== cents
  ) {
    throw new WalletTopUpMismatchError('Amount mismatch');
  }

  // A second real charge on the same top-up needs a refund, not a second credit.
  if (
    payment.is_paid &&
    payment.transaction_id &&
    payment.transaction_id !== input.hypTransactionId
  ) {
    await recordFinancialException(tx, {
      orderId: 0n,
      paymentRequestId: payment.id,
      gatewayTransactionId: input.hypTransactionId,
      amount: payment.payment_amount,
      detail: `Wallet top-up ${walletPaymentId} already paid by transaction ${payment.transaction_id}`,
    });
    return { walletPaymentId, alreadyProcessed: true, duplicateSuccessfulCharge: true };
  }

  const credited = await tx.wallet_ledger_idempotency.findUnique({
    where: { idempotency_key: addFundIdempotencyKey(walletPaymentId.toString()) },
    select: { id: true },
  });

  // Marked paid without a ledger key: written by older code that may already have credited it.
  if (!credited && topUp.payment_status === 'paid') {
    const possibleCredit = await tx.wallet_transactions.findFirst({
      where: {
        user_id: topUp.user_id,
        delivery_man_id: null,
        transaction_type: 'add_fund',
        credit: topUp.amount,
        ...(topUp.created_at ? { created_at: { gte: topUp.created_at } } : {}),
      },
      select: { id: true },
    });
    if (possibleCredit) {
      throw new WalletTopUpMismatchError('Top-up may already have been credited');
    }
  }

  if (!payment.is_paid) {
    const updated = await markPaymentPaidInTx(
      tx,
      payment.id,
      input.hypTransactionId,
      input.gatewaySign
    );
    if (updated !== 1) throw new HypPaymentCommitError('Failed to mark payment as paid');
  }
  if (topUp.payment_status !== 'paid') {
    await tx.wallet_payments.update({
      where: { id: walletPaymentId },
      data: {
        payment_status: 'paid',
        transaction_ref: input.hypTransactionId,
        updated_at: new Date(),
      },
    });
  }
  if (!credited) {
    await createWalletTransaction(tx, {
      userId,
      amount: cents / 100,
      transactionType: 'add_fund',
      reference: walletPaymentId.toString(),
      walletPaymentId: walletPaymentId.toString(),
      // The customer has been charged, so credit even if the wallet was disabled since.
      skipStatusCheck: true,
    });
  }

  return {
    walletPaymentId,
    alreadyProcessed: Boolean(credited),
    duplicateSuccessfulCharge: false,
  };
}

/**
 * Marks the payment paid and credits the wallet in one transaction.
 * Caller must run gateway VERIFY first.
 */
export async function runAtomicVerifiedWalletTopUp(input: {
  paymentRequestId: string;
  hypTransactionId: string;
  gatewaySign: string | null;
  gatewayAmount: number;
}): Promise<WalletTopUpCommitResult> {
  return prisma.$transaction((tx) => commitInTransaction(tx, input), {
    maxWait: 15_000,
    timeout: 30_000,
  });
}

/** Credit a top-up whose payment is already recorded as paid (verified earlier). */
export async function recoverPaidWalletTopUp(paymentRequestId: string): Promise<void> {
  const payment = await findPaymentRequestById(paymentRequestId);
  if (!payment?.is_paid || payment.attribute !== WALLET_TOP_UP_ATTRIBUTE) return;
  if (!payment.transaction_id) {
    await recordWalletTopUpManualReview(payment, '', 'Paid without a gateway transaction id');
    return;
  }
  try {
    await runAtomicVerifiedWalletTopUp({
      paymentRequestId: payment.id,
      hypTransactionId: payment.transaction_id,
      gatewaySign: null,
      gatewayAmount: payment.payment_amount,
    });
  } catch (e) {
    if (!(e instanceof WalletTopUpMismatchError)) throw e;
    await recordWalletTopUpManualReview(payment, payment.transaction_id, e.message);
  }
}
