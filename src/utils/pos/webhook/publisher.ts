import crypto from 'crypto';
import { orders, Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { connectionSupportsEvent, findActivePosConnection } from '../connections/repository';
import { buildPosOrderWebhookPayload, PosWebhookEvent } from './payload';
import { stablePosEventId } from '../../payment/orderFulfillmentOutbox';

const MAX_ATTEMPTS = 8;

export async function enqueuePosOrderWebhook(input: {
  restaurantId: number;
  orderId: bigint | number | string;
  event: PosWebhookEvent;
}): Promise<{ enqueued: boolean; deliveryId?: string; reason?: string }> {
  const connection = await findActivePosConnection(input.restaurantId);
  if (!connection) {
    return { enqueued: false, reason: 'no_active_pos_connection' };
  }
  if (!connectionSupportsEvent(connection.events, input.event)) {
    return { enqueued: false, reason: 'event_not_subscribed' };
  }

  const orderIdStr = String(input.orderId);
  const eventId =
    input.event === 'order.created'
      ? `evt_${stablePosEventId(orderIdStr, orderIdStr)}`
      : `evt_${crypto.randomBytes(16).toString('hex')}`;
  const deliveryId = crypto.randomUUID();
  const now = new Date();

  const existing = await prisma.partner_webhook_deliveries.findFirst({
    where: {
      order_id: new Prisma.Decimal(orderIdStr),
      event: input.event,
    },
    select: { id: true, delivery_id: true },
  });
  if (existing) {
    return {
      enqueued: true,
      deliveryId: existing.delivery_id ?? String(existing.id),
      reason: 'already_enqueued',
    };
  }

  try {
    await prisma.partner_webhook_deliveries.create({
      data: {
        partner_webhook_id: new Prisma.Decimal(connection.id.toString()),
        delivery_id: deliveryId,
        event: input.event,
        order_id: new Prisma.Decimal(orderIdStr),
        event_id: eventId,
        attempts: 0,
        next_attempt_at: now,
        created_at: now,
        updated_at: now,
      },
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes('unique') || msg.includes('duplicate')) {
      return { enqueued: true, deliveryId, reason: 'already_enqueued' };
    }
    console.error('[pos-webhook] enqueue failed', msg);
    return { enqueued: false, reason: 'enqueue_failed' };
  }

  // Worker polls due rows; kick an immediate pass without circular import.
  void import('../queue/worker')
    .then(({ processDuePosWebhookDeliveries }) => processDuePosWebhookDeliveries(5))
    .catch((err) => console.error('[pos-webhook] immediate process failed', err));

  return { enqueued: true, deliveryId };
}

export async function enqueuePosOrderCreatedFromNotify(payload: {
  order_id: string;
  restaurant_id: number;
}): Promise<void> {
  try {
    await enqueuePosOrderWebhook({
      restaurantId: payload.restaurant_id,
      orderId: payload.order_id,
      event: 'order.created',
    });
  } catch (e) {
    console.error('[pos-webhook] order.created enqueue error', e);
  }
}

/**
 * After a status change: fire `order.cancelled` or `order.updated` when the
 * restaurant has an active POS connection subscribed to that event.
 * No-op when status did not change.
 */
export async function notifyPosOfOrderChange(
  order: Pick<orders, 'id' | 'restaurant_id' | 'order_status'>,
  previousStatus?: string | null
): Promise<void> {
  const next = String(order.order_status ?? '');
  const prev = previousStatus != null ? String(previousStatus) : null;
  if (prev != null && prev === next) return;

  const restaurantId = Number(order.restaurant_id);
  if (!Number.isFinite(restaurantId) || restaurantId <= 0) return;

  const event: PosWebhookEvent = next === 'canceled' ? 'order.cancelled' : 'order.updated';

  try {
    await enqueuePosOrderWebhook({
      restaurantId,
      orderId: order.id,
      event,
    });
  } catch (e) {
    console.error(`[pos-webhook] ${event} enqueue error`, e);
  }
}

export function maxPosWebhookAttempts(): number {
  return MAX_ATTEMPTS;
}

export { buildPosOrderWebhookPayload };
