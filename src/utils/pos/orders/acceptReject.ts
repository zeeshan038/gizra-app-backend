import { orders, Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { emitOrderStatusRealtime } from '../../../sockets/orderRealtime';
import {
  lockOrderForStatusChange,
  OrderStatusConflictError,
  refundCanceledOrderToWallet,
} from '../../customerWallet/orderRefund';
import { ORDER_SETTLEMENT_TX_OPTIONS } from '../../order/createOrderTransaction';
import { notifyPosOfOrderChange } from '../webhook/publisher';

export class PosOrderActionError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** Applies a status change under the order lock; a cancellation also returns wallet money. */
async function updateOrderLocked(order: orders, data: Prisma.ordersUpdateInput): Promise<orders> {
  try {
    return await prisma.$transaction(async (tx) => {
      await lockOrderForStatusChange(tx, order, String(data.order_status));
      const row = await tx.orders.update({ where: { id: order.id }, data });
      if (row.order_status === 'canceled') await refundCanceledOrderToWallet(tx, row);
      return row;
    }, ORDER_SETTLEMENT_TX_OPTIONS);
  } catch (e) {
    if (e instanceof OrderStatusConflictError) throw new PosOrderActionError(e.statusCode, e.message);
    throw e;
  }
}

const ACCEPTABLE_FROM = new Set(['pending', 'confirmed', 'accepted']);
/** Food ready for pickup/delivery → Gizra `handover`. */
const READY_FROM = new Set(['confirmed', 'accepted', 'processing']);

/**
 * Restaurant accept via POS — mirrors vendor confirmed/accepted path + realtime fan-out.
 */
export async function acceptOrderViaPos(order: orders): Promise<orders> {
  if (order.order_status === 'confirmed' || order.order_status === 'accepted') {
    // Idempotent: already accepted.
    return order;
  }
  if (order.order_status === 'canceled') {
    throw new PosOrderActionError(409, 'Order is already canceled');
  }
  if (!ACCEPTABLE_FROM.has(String(order.order_status))) {
    throw new PosOrderActionError(
      409,
      `Cannot accept order in status "${order.order_status}"`
    );
  }

  const previousStatus = String(order.order_status);
  const now = new Date();
  const updateData: Record<string, unknown> = {
    order_status: 'confirmed',
    confirmed: order.confirmed ?? now,
    updated_at: now,
  };

  const restaurantZone = await prisma.restaurants.findUnique({
    where: { id: BigInt(Number(order.restaurant_id)) },
    select: { zone_id: true },
  });
  if (restaurantZone?.zone_id != null) {
    updateData.zone_id = Number(restaurantZone.zone_id);
  }

  const updated = await updateOrderLocked(order, updateData);

  emitOrderStatusRealtime(updated);
  void notifyPosOfOrderChange(updated, previousStatus);
  return updated;
}

/**
 * Restaurant reject via POS — mirrors vendor canceled path.
 */
export async function rejectOrderViaPos(
  order: orders,
  cancellationReason?: string
): Promise<orders> {
  if (order.order_status === 'canceled') {
    return order;
  }
  if (['delivered', 'picked_up', 'handover'].includes(String(order.order_status))) {
    throw new PosOrderActionError(
      409,
      `Cannot reject order in status "${order.order_status}"`
    );
  }

  const previousStatus = String(order.order_status);
  const now = new Date();
  const updated = await updateOrderLocked(order, {
    order_status: 'canceled',
    canceled: now,
    canceled_by: 'restaurant',
    cancellation_reason: cancellationReason?.trim() || 'Rejected via POS',
    updated_at: now,
  });

  emitOrderStatusRealtime(updated);
  void notifyPosOfOrderChange(updated, previousStatus);
  const { triggerOrderCancellationWhatsappSafe } = await import('../../whatsapp/cancelledOrderWhatsapp');
  triggerOrderCancellationWhatsappSafe(updated);
  return updated;
}

/**
 * Mark food ready via POS — maps to Gizra `handover` (ready for pickup / driver).
 */
export async function markOrderReadyViaPos(order: orders): Promise<orders> {
  if (order.order_status === 'handover') {
    return order;
  }
  if (order.order_status === 'canceled') {
    throw new PosOrderActionError(409, 'Order is already canceled');
  }
  if (['picked_up', 'delivered'].includes(String(order.order_status))) {
    throw new PosOrderActionError(
      409,
      `Cannot mark ready in status "${order.order_status}"`
    );
  }
  if (!READY_FROM.has(String(order.order_status))) {
    throw new PosOrderActionError(
      409,
      `Cannot mark ready in status "${order.order_status}" (accept the order first)`
    );
  }

  const previousStatus = String(order.order_status);
  const now = new Date();
  const updateData: Record<string, unknown> = {
    order_status: 'handover',
    handover: order.handover ?? now,
    updated_at: now,
  };
  if (order.confirmed == null) updateData.confirmed = now;

  const restaurantZone = await prisma.restaurants.findUnique({
    where: { id: BigInt(Number(order.restaurant_id)) },
    select: { zone_id: true },
  });
  if (restaurantZone?.zone_id != null) {
    updateData.zone_id = Number(restaurantZone.zone_id);
  }

  const updated = await updateOrderLocked(order, updateData);

  emitOrderStatusRealtime(updated);
  void notifyPosOfOrderChange(updated, previousStatus);
  return updated;
}
