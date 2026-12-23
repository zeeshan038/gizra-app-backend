import type { PaymentRequestRow } from './paymentRequestRepository';
import { createWalletTransaction } from '../consumer/walletTransactions';
import prisma from '../../config/database';
import { activateVerifiedPaidOrderPayment } from './hypOrderPaymentActivation';
import { hyperPayLog } from './hyperPayLogger';
import { recordManualReviewException } from './hypCheckoutRecoveryEligibility';

/** PHP `order_place($data)` after successful digital payment. */
export async function runOrderPlacePaymentHook(payment: PaymentRequestRow): Promise<void> {
  if (payment.attribute === 'order_checkout') {
    return;
  }
  if (payment.attribute !== 'order' || !payment.attribute_id) return;

  if (!payment.is_paid) {
    return;
  }

  const activated = await activateVerifiedPaidOrderPayment(payment);
  if (!activated) {
    await recordManualReviewException(
      payment,
      'Paid order_place hook could not activate order atomically'
    );
    hyperPayLog('hook_activation_unresolved', { payment_id: payment.id });
  }
}

/** PHP `order_failed($data)`. */
export async function runOrderFailedPaymentHook(payment: PaymentRequestRow): Promise<void> {
  if (payment.attribute === 'order_checkout') {
    return;
  }
  if (payment.attribute !== 'order' || !payment.attribute_id) return;

  const orderId = BigInt(payment.attribute_id);
  const payMethod = payment.payment_method ?? 'hypay';
  const now = new Date();

  // One conditional statement: a late decline must not overwrite a paid order, and a
  // decline for a superseded attempt must not fail the order its replacement is paying.
  await prisma.$executeRaw`
    UPDATE orders
    SET order_status = 'failed',
        payment_method = CASE
          WHEN payment_method = 'partial_payment' THEN payment_method
          ELSE ${payMethod}
        END,
        failed = ${now},
        updated_at = ${now}
    WHERE id = ${orderId}
      AND payment_status IS DISTINCT FROM 'paid'
      AND order_status IN ('pending_payment', 'pending', 'failed')
      AND NOT EXISTS (
        SELECT 1 FROM payment_requests pr
        WHERE pr.id = ${payment.id}
          AND (pr.is_paid = true OR pr.superseded_at IS NOT NULL)
      )
  `;
}

/** PHP `wallet_success` after HyperPay add-fund. */
export async function runWalletSuccessPaymentHook(payment: PaymentRequestRow): Promise<void> {
  if (payment.attribute !== 'wallet_payments' || !payment.attribute_id) return;
  const walletPaymentId = BigInt(payment.attribute_id);
  const row = await prisma.wallet_payments.findUnique({ where: { id: walletPaymentId } });
  if (!row || row.payment_status === 'paid') return;

  await prisma.wallet_payments.update({
    where: { id: walletPaymentId },
    data: {
      payment_status: 'paid',
      transaction_ref: payment.transaction_id,
      updated_at: new Date(),
    },
  });

  await createWalletTransaction(prisma, {
    userId: Number(row.user_id),
    amount: Number(row.amount),
    transactionType: 'add_fund',
    reference: payment.payment_method,
    walletPaymentId: Number(row.id),
  });
}

export async function runWalletFailedPaymentHook(payment: PaymentRequestRow): Promise<void> {
  if (payment.attribute !== 'wallet_payments' || !payment.attribute_id) return;
  const walletPaymentId = BigInt(payment.attribute_id);
  const row = await prisma.wallet_payments.findUnique({ where: { id: walletPaymentId } });
  if (!row || row.payment_status === 'paid') return;
  await prisma.wallet_payments.update({
    where: { id: walletPaymentId },
    data: { payment_status: 'failed', updated_at: new Date() },
  });
}

export async function dispatchPaymentHook(
  hookName: string | null | undefined,
  payment: PaymentRequestRow
): Promise<void> {
  if (!hookName) return;
  if (hookName === 'order_place') {
    await runOrderPlacePaymentHook(payment);
    return;
  }
  if (hookName === 'order_failed') {
    await runOrderFailedPaymentHook(payment);
    return;
  }
  if (hookName === 'wallet_success') {
    await runWalletSuccessPaymentHook(payment);
    return;
  }
  if (hookName === 'wallet_failed') {
    await runWalletFailedPaymentHook(payment);
  }
}