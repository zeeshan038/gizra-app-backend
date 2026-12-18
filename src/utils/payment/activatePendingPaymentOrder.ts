import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import type { PaymentRequestRow } from './paymentRequestRepository';

const STORED_PAYMENT_METHOD = 'hypay';

export async function activatePendingPaymentOrder(params: {
  orderId: bigint;
  payment: PaymentRequestRow;
}): Promise<void> {
  const order = await prisma.orders.findUnique({ where: { id: params.orderId } });
  if (!order) {
    throw new Error('Order not found for payment activation');
  }
  if (order.payment_status === 'paid' && order.order_status !== 'pending_payment') {
    return;
  }

  const payMethod = params.payment.payment_method ?? STORED_PAYMENT_METHOD;
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    const fresh = await tx.orders.findUnique({ where: { id: params.orderId } });
    if (!fresh) return;
    if (fresh.payment_status === 'paid' && fresh.order_status !== 'pending_payment') {
      return;
    }

    await tx.orders.update({
      where: { id: params.orderId },
      data: {
        payment_status: 'paid',
        payment_method:
          fresh.payment_method === 'partial_payment' ? fresh.payment_method : payMethod,
        order_status: fresh.order_status === 'pending_payment' ? 'pending' : fresh.order_status,
        checked: false,
        updated_at: now,
      },
    });

    await tx.order_payments.updateMany({
      where: {
        order_id: new Prisma.Decimal(params.orderId.toString()),
        payment_status: 'unpaid',
      },
      data: {
        payment_status: 'paid',
        payment_method: payMethod,
        updated_at: now,
      },
    });
  });

  const fresh = await prisma.orders.findUnique({ where: { id: params.orderId } });
  if (fresh) {
    const { emitAdminIncomingOrderIfEligible } = await import(
      '../admin/orders/adminIncomingOrderEmit'
    );
    await emitAdminIncomingOrderIfEligible(fresh);
  }
}