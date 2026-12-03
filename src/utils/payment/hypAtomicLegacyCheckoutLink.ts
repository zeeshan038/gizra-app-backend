import type { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { CheckoutPaymentError } from './checkoutPayment';
import { ensureOutboxRowInTx } from './hypAtomicPaymentCommit';
import type { PaymentRequestRow } from './paymentRequestRepository';

async function lockPaymentForLink(
  tx: Prisma.TransactionClient,
  paymentRequestId: string
): Promise<PaymentRequestRow | null> {
  const rows = await tx.$queryRaw<Record<string, unknown>[]>`
    SELECT * FROM payment_requests WHERE id = ${paymentRequestId} FOR UPDATE
  `;
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: String(r.id),
    payer_id: r.payer_id != null ? String(r.payer_id) : null,
    receiver_id: r.receiver_id != null ? String(r.receiver_id) : null,
    payment_amount: Number(r.payment_amount) || 0,
    gateway_callback_url: r.gateway_callback_url != null ? String(r.gateway_callback_url) : null,
    success_hook: r.success_hook != null ? String(r.success_hook) : null,
    failure_hook: r.failure_hook != null ? String(r.failure_hook) : null,
    transaction_id: r.transaction_id != null ? String(r.transaction_id) : null,
    currency_code: String(r.currency_code ?? 'USD'),
    payment_method: r.payment_method != null ? String(r.payment_method) : null,
    additional_data: r.additional_data != null ? String(r.additional_data) : null,
    is_paid: r.is_paid === true,
    payer_information: r.payer_information != null ? String(r.payer_information) : null,
    external_redirect_link:
      r.external_redirect_link != null ? String(r.external_redirect_link) : null,
    receiver_information: r.receiver_information != null ? String(r.receiver_information) : null,
    attribute_id: r.attribute_id != null ? String(r.attribute_id) : null,
    attribute: r.attribute != null ? String(r.attribute) : null,
    payment_platform: r.payment_platform != null ? String(r.payment_platform) : null,
  };
}

/**
 * Atomically link a paid checkout payment to a created order and enqueue fulfillment outbox.
 * Safe to call repeatedly — idempotent when already linked to the same order.
 */
export async function finalizePaidCheckoutOrderLinkInTx(
  tx: Prisma.TransactionClient,
  params: { paymentRequestId: string; orderId: bigint; userId: number }
): Promise<void> {
  const payment = await lockPaymentForLink(tx, params.paymentRequestId);
  if (!payment) {
    throw new CheckoutPaymentError('Payment not found');
  }
  if (!payment.is_paid) {
    throw new CheckoutPaymentError('Payment not completed');
  }
  if (payment.payer_id !== String(params.userId)) {
    throw new CheckoutPaymentError('Payment does not belong to this user');
  }

  const orderIdStr = params.orderId.toString();

  if (payment.attribute === 'order' && payment.attribute_id === orderIdStr) {
    await ensureOutboxRowInTx(tx, params.orderId, params.paymentRequestId);
    return;
  }

  if (payment.attribute !== 'order_checkout') {
    throw new CheckoutPaymentError('Payment already used or invalid for checkout');
  }

  const now = new Date();
  await tx.$executeRaw`
    UPDATE payment_requests
    SET attribute = 'order',
        attribute_id = ${orderIdStr},
        updated_at = ${now}
    WHERE id = ${params.paymentRequestId}
      AND attribute = 'order_checkout'
  `;

  await ensureOutboxRowInTx(tx, params.orderId, params.paymentRequestId);
}

export async function finalizePaidCheckoutOrderLink(params: {
  paymentRequestId: string;
  orderId: bigint;
  userId: number;
}): Promise<void> {
  await prisma.$transaction((tx) => finalizePaidCheckoutOrderLinkInTx(tx, params), {
    maxWait: 15_000,
    timeout: 30_000,
  });
}