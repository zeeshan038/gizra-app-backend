import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import type { PaymentRequestRow } from './paymentRequestRepository';
import { runAtomicVerifiedOrderPayment } from './hypAtomicPaymentCommit';
import { recoverStuckPaidPendingPaymentOrder } from './confirmHyperPayPayment';
import { ensureFulfillmentOutboxRow, runFulfillmentOutboxOnce } from './orderFulfillmentOutbox';
import { recordManualReviewException } from './hypCheckoutRecoveryEligibility';
import { hyperPayLog } from './hyperPayLogger';

export async function applyRestaurantSubscriptionDecrement(orderId: bigint): Promise<void> {
  const order = await prisma.orders.findUnique({
    where: { id: orderId },
    select: { restaurant_id: true },
  });
  if (!order?.restaurant_id) return;
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(Number(order.restaurant_id)) },
    select: { id: true, restaurant_model: true },
  });
  if (restaurant?.restaurant_model !== 'subscription') return;
  const sub = await prisma.restaurant_subscriptions.findFirst({
    where: { restaurant_id: new Prisma.Decimal(restaurant.id.toString()) },
    select: { id: true, max_order: true },
  });
  if (!sub || sub.max_order === 'unlimited') return;
  const max = Number(sub.max_order);
  if (!Number.isFinite(max) || max <= 0) return;
  await prisma.restaurant_subscriptions.update({
    where: { id: sub.id },
    data: { max_order: String(max - 1), updated_at: new Date() },
  });
}

/**
 * Idempotent activation for a verified paid order-linked payment (B1 pending / B2).
 * Requires durable `transaction_id` on the payment row except internal recovery path.
 */
export async function activateVerifiedPaidOrderPayment(
  payment: PaymentRequestRow,
  options?: { allowInternalRecovery?: boolean }
): Promise<boolean> {
  if (payment.attribute !== 'order' || !payment.attribute_id || !payment.is_paid) {
    return false;
  }

  const orderId = BigInt(payment.attribute_id);
  const order = await prisma.orders.findUnique({ where: { id: orderId } });
  if (!order) return false;

  if (order.payment_status === 'paid' && order.order_status !== 'pending_payment') {
    await ensureFulfillmentOutboxRow(orderId, payment.id);
    await runFulfillmentOutboxOnce(orderId, payment.id);
    return true;
  }

  const txRef = payment.transaction_id?.trim();
  if (!txRef) {
    if (options?.allowInternalRecovery && order.order_status === 'pending_payment') {
      const result = await recoverStuckPaidPendingPaymentOrder(payment.id);
      return result.ok;
    }
    await recordManualReviewException(payment, 'Paid payment missing verified transaction_id');
    hyperPayLog('activation_missing_tx_ref', { payment_id: payment.id, order_id: orderId.toString() });
    return false;
  }

  try {
    const commit = await runAtomicVerifiedOrderPayment({
      paymentRequestId: payment.id,
      hypTransactionId: txRef,
      gatewaySign: payment.gateway_callback_url,
    });
    if (commit.newlyMarkedPaid) {
      await applyRestaurantSubscriptionDecrement(orderId);
    }
    if (commit.fulfillmentDispatchNeeded && commit.orderId) {
      await runFulfillmentOutboxOnce(commit.orderId, payment.id);
    }
    return true;
  } catch (e) {
    hyperPayLog('atomic_activation_failed', {
      payment_id: payment.id,
      error: e instanceof Error ? e.message : String(e),
    });
    if (order.order_status === 'pending_payment') {
      const result = await recoverStuckPaidPendingPaymentOrder(payment.id);
      return result.ok;
    }
    return false;
  }
}