import prisma from '../../config/database';
import type { PaymentRequestRow } from './paymentRequestRepository';
import { getStoredCheckoutPayload } from './checkoutPayment';

const INELIGIBLE_ORDER_STATUSES = new Set(['canceled', 'failed', 'refunded', 'refund_requested']);

export type RecoveryEligibility =
  | { eligible: true }
  | { eligible: false; reason: string; manualReview: boolean };

export function hypRecoveryCutoffDate(): Date | null {
  const raw = process.env.HYP_RECOVERY_CUTOFF_ISO?.trim();
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function assessLegacyCheckoutRecoveryEligibility(
  payment: PaymentRequestRow
): Promise<RecoveryEligibility> {
  if (!payment.is_paid) {
    return { eligible: false, reason: 'Payment not verified', manualReview: false };
  }

  const cutoff = hypRecoveryCutoffDate();
  if (cutoff) {
    const created = await prisma.$queryRaw<Array<{ created_at: Date | null }>>`
      SELECT created_at FROM payment_requests WHERE id = ${payment.id} LIMIT 1
    `;
    const createdAt = created[0]?.created_at;
    if (createdAt && createdAt < cutoff) {
      return {
        eligible: false,
        reason: 'Payment predates recovery cutoff',
        manualReview: true,
      };
    }
  }

  if (payment.attribute === 'order' && payment.attribute_id) {
    const order = await prisma.orders.findUnique({
      where: { id: BigInt(payment.attribute_id) },
    });
    if (order && INELIGIBLE_ORDER_STATUSES.has(String(order.order_status ?? ''))) {
      return {
        eligible: false,
        reason: 'Linked order is cancelled or refunded',
        manualReview: true,
      };
    }
    if (order && order.payment_status === 'paid') {
      return { eligible: false, reason: 'Order already paid', manualReview: false };
    }
  }

  if (payment.attribute === 'order_checkout') {
    const snapshot = getStoredCheckoutPayload(payment);
    if (!snapshot) {
      return {
        eligible: false,
        reason: 'Checkout snapshot missing',
        manualReview: true,
      };
    }
  }

  return { eligible: true };
}

export async function recordManualReviewException(
  payment: PaymentRequestRow,
  reason: string
): Promise<void> {
  const now = new Date();
  await prisma.$executeRaw`
    INSERT INTO hyp_payment_financial_exceptions (
      order_id, payment_request_id, gateway_transaction_id,
      exception_type, payment_amount, detail, created_at
    ) VALUES (
      ${payment.attribute_id ?? '0'},
      ${payment.id},
      ${payment.transaction_id},
      'manual_review_required',
      ${payment.payment_amount},
      ${reason},
      ${now}
    )
  `;
}