import type { orders } from '@prisma/client';
import prisma from '../../../config/database';
import { publishAdminIncomingOrder } from '../../../sockets/publish';
import type { AdminIncomingOrderPayload } from '../../../types/sockets/realtime';
import { mapOrderScheduleContractWithBusinessTz } from '../../order/scheduleContract';
import {
  adminIncomingOrderEventId,
  isAdminOrderNotificationGloballyEnabled,
  isOrderEligibleForAdminIncomingNotification,
} from './adminIncomingOrderEligibility';

export async function buildAdminIncomingOrderPayload(
  order: orders,
  restaurantName?: string | null
): Promise<AdminIncomingOrderPayload> {
  const schedule = await mapOrderScheduleContractWithBusinessTz(order);
  let name = restaurantName;
  if (name == null) {
    const restaurant = await prisma.restaurants.findUnique({
      where: { id: BigInt(Number(order.restaurant_id)) },
      select: { name: true },
    });
    name = restaurant?.name ?? '—';
  }

  return {
    event_id: adminIncomingOrderEventId(order.id),
    order_id: order.id.toString(),
    restaurant_id: Number(order.restaurant_id),
    restaurant_name: name,
    order_amount: Number(order.order_amount) || 0,
    order_type: order.order_type,
    payment_method: order.payment_method,
    order_status: order.order_status,
    ...schedule,
  };
}

/** Realtime super-admin popup — does not mutate `checked`. */
export async function emitAdminIncomingOrderIfEligible(order: orders): Promise<boolean> {
  if (!(await isAdminOrderNotificationGloballyEnabled())) return false;
  if (!isOrderEligibleForAdminIncomingNotification(order)) return false;

  const payload = await buildAdminIncomingOrderPayload(order);
  publishAdminIncomingOrder(payload);
  return true;
}

export async function emitAdminIncomingOrderById(orderId: bigint | string): Promise<boolean> {
  const order = await prisma.orders.findUnique({ where: { id: BigInt(orderId) } });
  if (!order) return false;
  return emitAdminIncomingOrderIfEligible(order);
}