import prisma from '../../../config/database';
import { emitOrderStatusRealtime } from '../../../sockets/orderRealtime';
import { createOrderTransactionIfNeeded, ORDER_SETTLEMENT_TX_OPTIONS } from '../../order/createOrderTransaction';
import {
  creditReferrerOnFirstDeliveredOrder,
  incrementCustomerOrderCountOnDeliver,
} from '../../consumer/referralHelpers';
import { lockOrderForStatusChange, refundCanceledOrderToWallet } from '../../customerWallet/orderRefund';
import { notPosWhere } from '../../vendor/order/query';
import { syncDmCurrentOrdersCount } from '../../deliveryman/orderHelpers';

export async function updateAdminOrderStatus(
  orderId: number,
  status: string,
  cancellationReason?: string
): Promise<{ ok: true; order: any } | { ok: false; status: number; msg: string }> {
  const order = await prisma.orders.findFirst({
    where: { id: BigInt(orderId), ...notPosWhere },
  });
  if (!order) {
    return { ok: false, status: 404, msg: 'Order not found' };
  }

  const now = new Date();
  const updateData: Record<string, unknown> = {
    order_status: status,
    updated_at: now,
  };

  if (status === 'confirmed') updateData.confirmed = now;
  if (status === 'accepted') updateData.accepted = now;
  if (status === 'processing') updateData.processing = now;
  if (status === 'handover') updateData.handover = now;
  if (status === 'picked_up' || status === 'food_on_the_way') {
    updateData.picked_up = now;
  }
  if (status === 'delivered') {
    if (order.delivered == null) updateData.delivered = now;
    updateData.payment_status = 'paid';
  }
  if (status === 'canceled') {
    updateData.canceled = now;
    updateData.canceled_by = 'admin';
    updateData.cancellation_reason = cancellationReason || null;
  }

  const prevDmId = order.delivery_man_id != null ? Number(order.delivery_man_id) : null;

  // Re-marking a delivered order must not count the delivery twice.
  const firstDelivery = order.delivered == null;

  const updatedOrder = await prisma.$transaction(async (tx) => {
    await lockOrderForStatusChange(tx, order, status);
    if (status === 'delivered') {
      await createOrderTransactionIfNeeded(tx, BigInt(orderId));
      if (firstDelivery) {
        await tx.restaurants.update({
          where: { id: BigInt(Number(order.restaurant_id)) },
          data: { order_count: { increment: 1 }, updated_at: now },
        });
        // Credit referrer before bumping customer order_count (first-order check).
        await creditReferrerOnFirstDeliveredOrder(tx, order);
        await incrementCustomerOrderCountOnDeliver(tx, order.user_id, order.is_guest);
      }
    }

    const updated = await tx.orders.update({
      where: { id: BigInt(orderId) },
      data: updateData,
    });

    if (status === 'canceled') await refundCanceledOrderToWallet(tx, updated);

    if (status === 'delivered' && firstDelivery) {
      const { creditWeeklyDeliveryIfEligible } = await import(
        '../../deliveryman/weeklyTarget/credits'
      );
      await creditWeeklyDeliveryIfEligible(tx, updated);
      const { creditMonthlyDeliveryIfEligible } = await import(
        '../../deliveryman/monthlyLeaderboard/credits'
      );
      await creditMonthlyDeliveryIfEligible(tx, updated);
    }

    if ((status === 'delivered' || status === 'canceled') && prevDmId != null) {
      await syncDmCurrentOrdersCount(prevDmId, tx);
      if (status === 'delivered' && firstDelivery) {
        await tx.delivery_men.update({
          where: { id: BigInt(prevDmId) },
          data: { order_count: { increment: 1 }, updated_at: now },
        });
      }
    }

    return updated;
  }, ORDER_SETTLEMENT_TX_OPTIONS);

  emitOrderStatusRealtime(updatedOrder);

  return { ok: true, order: updatedOrder };
}
