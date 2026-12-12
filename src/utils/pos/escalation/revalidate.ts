import prisma from '../../../config/database';
import { isGizraPosRestaurant, isOrderAwaitingRestaurantPosEscalation } from './eligibility';

export async function revalidateOrderForEscalationSend(
  orderId: string,
  restaurantId: string
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const order = await prisma.orders.findFirst({
    where: {
      id: BigInt(orderId),
      restaurant_id: Number(restaurantId),
    },
  });
  if (!order) return { ok: false, reason: 'order_not_found' };

  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(restaurantId) },
    select: { pos_system: true },
  });
  if (!restaurant || !isGizraPosRestaurant(restaurant)) {
    return { ok: false, reason: 'not_gizra_pos_restaurant' };
  }

  const outboxRows = await prisma.$queryRaw<
    Array<{
      pos_delivery_eligible_at: Date | null;
      pos_acknowledged_at: Date | null;
      payment_request_id: string;
    }>
  >`
    SELECT pos_delivery_eligible_at, pos_acknowledged_at, payment_request_id::text AS payment_request_id
    FROM order_fulfillment_outbox
    WHERE order_id = CAST(${orderId} AS numeric)
    LIMIT 1
  `;
  const outbox = outboxRows[0];
  if (!outbox) return { ok: false, reason: 'no_outbox' };
  if (outbox.pos_acknowledged_at) return { ok: false, reason: 'pos_acknowledged' };

  if (
    !isOrderAwaitingRestaurantPosEscalation(order, outbox, outbox.payment_request_id)
  ) {
    return { ok: false, reason: 'order_ineligible' };
  }

  return { ok: true };
}