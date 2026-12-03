import prisma from '../../config/database';
import { findPaymentRequestById, type PaymentRequestRow } from './paymentRequestRepository';
import { CheckoutPaymentError } from './checkoutPayment';

const AMOUNT_TOLERANCE = 0.02;

export type PlacePaymentContext =
  | { mode: 'order_checkout'; payment: PaymentRequestRow }
  | { mode: 'linked_order'; payment: PaymentRequestRow; orderId: bigint }
  | { mode: 'invalid'; message: string };

export async function resolvePlacePaymentContext(params: {
  paymentRequestId: string;
  userId: number;
  orderAmount?: number;
}): Promise<PlacePaymentContext> {
  const payment = await findPaymentRequestById(params.paymentRequestId.trim());
  if (!payment) {
    throw new CheckoutPaymentError('Payment not found');
  }
  if (payment.payer_id !== String(params.userId)) {
    throw new CheckoutPaymentError('Payment does not belong to this user');
  }
  if (!payment.is_paid) {
    throw new CheckoutPaymentError('Payment not completed');
  }

  if (payment.attribute === 'order' && payment.attribute_id && /^\d+$/.test(payment.attribute_id)) {
    const orderId = BigInt(payment.attribute_id);
    const order = await prisma.orders.findFirst({
      where: { id: orderId, user_id: params.userId },
    });
    if (!order) {
      return { mode: 'invalid', message: 'Payment linked to missing order' };
    }
    if (
      params.orderAmount != null &&
      Math.abs(params.orderAmount - Number(order.order_amount)) > AMOUNT_TOLERANCE
    ) {
      throw new CheckoutPaymentError('Order total does not match paid amount');
    }
    return { mode: 'linked_order', payment, orderId };
  }

  if (payment.attribute === 'order_checkout') {
    if (
      params.orderAmount != null &&
      Math.abs(params.orderAmount - payment.payment_amount) > AMOUNT_TOLERANCE
    ) {
      throw new CheckoutPaymentError('Order total does not match paid amount');
    }
    return { mode: 'order_checkout', payment };
  }

  return { mode: 'invalid', message: 'Payment already used or invalid for checkout' };
}

export async function loadOrderForIdempotentPlace(orderId: bigint, userId: number) {
  return prisma.orders.findFirst({
    where: { id: orderId, user_id: userId, is_guest: false },
  });
}