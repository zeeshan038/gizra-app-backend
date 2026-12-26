import { Request, Response } from 'express';
import Joi from 'joi';
import prisma from '../../config/database';
import { findPaymentRequestById } from '../../utils/payment/paymentRequestRepository';
import { paymentHasUnresolvedNativeWalletAttempt } from '../../utils/payment/hypNativeWalletAttempt';

const paymentStatusQuerySchema = Joi.object({
  payment_request_id: Joi.string().uuid().required(),
});

type PublicPaymentStatus =
  | 'awaiting_payment'
  | 'unresolved'
  | 'failed'
  | 'paid_processing'
  | 'confirmed';

export async function getCheckoutPaymentStatus(req: Request, res: Response): Promise<any> {
  const validated = paymentStatusQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(', '),
    });
  }

  const userId = Number(req.user?.id);
  if (!userId || req.user?.isGuest) {
    return res.status(401).json({ status: false, msg: 'Login required' });
  }

  const { payment_request_id: paymentRequestId } = validated.value as {
    payment_request_id: string;
  };

  const payment = await findPaymentRequestById(paymentRequestId);
  if (!payment) {
    return res.status(404).json({ status: false, msg: 'Payment not found' });
  }
  if (payment.payer_id !== String(userId)) {
    return res.status(403).json({ status: false, msg: 'Payment does not belong to this user' });
  }

  const unresolved = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM hyp_payment_events
    WHERE payment_request_id = ${paymentRequestId}
      AND processed_at IS NULL
    LIMIT 1
  `;

  let lifecycle: PublicPaymentStatus = payment.is_paid ? 'paid_processing' : 'awaiting_payment';
  if (!payment.is_paid && unresolved.length) {
    lifecycle = 'unresolved';
  }
  if (!payment.is_paid && lifecycle === 'awaiting_payment') {
    const nativeUnresolved = await paymentHasUnresolvedNativeWalletAttempt(paymentRequestId);
    if (nativeUnresolved) lifecycle = 'unresolved';
  }

  if (!payment.is_paid && payment.attribute === 'wallet_payments') {
    const [attempt] = await prisma.$queryRaw<Array<{ attempt_status: string }>>`
      SELECT attempt_status FROM hyp_native_wallet_attempts
      WHERE payment_request_id = ${paymentRequestId} ORDER BY id DESC LIMIT 1
    `;
    if (attempt?.attempt_status === 'in_progress') lifecycle = 'unresolved';
    if (attempt?.attempt_status === 'failed' && lifecycle === 'awaiting_payment') lifecycle = 'failed';
  }

  let orderId: string | null = null;
  let orderStatus: string | null = null;
  let orderPaymentStatus: string | null = null;

  if (payment.attribute === 'order' && payment.attribute_id && /^\d+$/.test(payment.attribute_id)) {
    orderId = payment.attribute_id;
    const order = await prisma.orders.findFirst({
      where: { id: BigInt(orderId), user_id: userId },
      select: { order_status: true, payment_status: true },
    });
    if (order) {
      orderStatus = order.order_status;
      orderPaymentStatus = order.payment_status;
      if (order.order_status === 'failed' && order.payment_status === 'paid') {
        // Charged but not yet reactivated: never invite the customer to pay again.
        lifecycle = 'paid_processing';
      } else if (order.order_status === 'failed' || order.order_status === 'canceled') {
        lifecycle = 'failed';
      } else if (order.order_status === 'pending_payment') {
        lifecycle = payment.is_paid ? 'paid_processing' : 'awaiting_payment';
      } else if (order.payment_status === 'paid') {
        lifecycle = 'confirmed';
      }
    }
  } else if (payment.is_paid && payment.attribute === 'order_checkout') {
    lifecycle = 'paid_processing';
  } else if (payment.is_paid && payment.attribute === 'wallet_payments') {
    lifecycle = 'confirmed';
  }

  const outbox = await prisma.$queryRaw<
    Array<{ status: string; pos_enqueued_at: Date | null }>
  >`
    SELECT status, pos_enqueued_at FROM order_fulfillment_outbox
    WHERE payment_request_id = ${paymentRequestId} LIMIT 1
  `;

  const dispatchStatus =
    outbox[0]?.status === 'completed'
      ? 'dispatched'
      : outbox.length
        ? 'pending'
        : null;

  const message =
    lifecycle === 'confirmed'
      ? payment.attribute === 'wallet_payments'
        ? 'Wallet top-up confirmed.'
        : 'Payment confirmed and order is active.'
      : lifecycle === 'paid_processing'
        ? 'Payment verified. Order activation or restaurant dispatch in progress.'
        : lifecycle === 'unresolved'
          ? 'Payment status is being verified with the gateway.'
          : lifecycle === 'failed'
            ? payment.attribute === 'wallet_payments'
              ? 'Payment was declined. You were not charged.'
              : 'Payment or order could not be completed.'
            : 'Awaiting payment confirmation.';

  return res.status(200).json({
    status: true,
    payment_request_id: paymentRequestId,
    payment_status: lifecycle,
    order_id: orderId,
    order_status: orderStatus,
    order_payment_status: orderPaymentStatus,
    dispatch_status: dispatchStatus,
    message,
  });
}