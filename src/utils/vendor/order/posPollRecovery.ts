import { orders } from '@prisma/client';
import { isOrderEligibleForFulfillmentDispatchSync } from '../../payment/marketplaceFulfillmentOutbox';
import { posVendorIncomingOrderEventId } from '../../notifications/posVendorFcm';

export const POS_ACK_SOURCES = ['fcm', 'socket', 'poll'] as const;
export type PosAckSource = (typeof POS_ACK_SOURCES)[number];

export function isPosAckSource(value: string): value is PosAckSource {
  return (POS_ACK_SOURCES as readonly string[]).includes(value);
}

/** Statuses included in legacy GET /vendor/orders/recent incremental poll. */
export const VENDOR_RECENT_POLL_STATUSES = ['pending', 'confirmed'] as const;

const TERMINAL_ORDER_STATUSES = new Set([
  'canceled',
  'cancelled',
  'failed',
  'delivered',
  'refunded',
  'refund_requested',
  'pending_payment',
]);

/** Future pre-order not yet in kitchen prep window — exclude from unacked recovery only. */
export function isFarFutureScheduledPreorderAt(
  order: Pick<orders, 'scheduled' | 'schedule_at' | 'created_at'>,
  nowMs: number,
  leadMinutes = 45
): boolean {
  if (!order.scheduled || !order.schedule_at || !order.created_at) return false;
  const kitchenActiveAt = nowMs + leadMinutes * 60_000;
  return (
    order.schedule_at.getTime() > order.created_at.getTime() + 60_000 &&
    order.schedule_at.getTime() > kitchenActiveAt
  );
}

export type PosPollPaymentContext = {
  hyperPayOrderLinked: boolean;
};

/**
 * Payment + status gates for vendor recent poll (incremental and recovery).
 * Does not require outbox columns.
 */
export function isOrderEligibleForVendorRecentPoll(
  order: Pick<orders, 'order_status' | 'payment_status' | 'payment_method' | 'order_type'>,
  paymentCtx: PosPollPaymentContext
): boolean {
  if (order.order_type === 'pos') return false;
  const status = String(order.order_status ?? '').trim();
  if (!status || TERMINAL_ORDER_STATUSES.has(status)) return false;
  if (!(VENDOR_RECENT_POLL_STATUSES as readonly string[]).includes(status)) return false;

  return isOrderEligibleForFulfillmentDispatchSync(
    {
      order_status: order.order_status,
      payment_status: order.payment_status,
      payment_method: order.payment_method,
    },
    paymentCtx.hyperPayOrderLinked
  );
}

/**
 * Unacked recovery: same as recent poll plus operational scheduled window and pending POS ack on outbox.
 */
export function isOrderEligibleForPosPollUnackedRecovery(
  order: Pick<
    orders,
    | 'order_status'
    | 'payment_status'
    | 'payment_method'
    | 'order_type'
    | 'scheduled'
    | 'schedule_at'
    | 'created_at'
  >,
  paymentCtx: PosPollPaymentContext,
  outbox: { pos_delivery_eligible_at: Date | null; pos_acknowledged_at: Date | null },
  nowMs = Date.now()
): boolean {
  if (!outbox.pos_delivery_eligible_at || outbox.pos_acknowledged_at) return false;
  if (!isOrderEligibleForVendorRecentPoll(order, paymentCtx)) return false;
  if (isFarFutureScheduledPreorderAt(order, nowMs)) return false;
  return true;
}

export function resolvePollEventType(
  order: Pick<orders, 'scheduled'>
): 'new_order' | 'scheduled_order' {
  return order.scheduled ? 'scheduled_order' : 'new_order';
}

export function buildPollOrderEventId(
  restaurantId: number,
  orderId: string,
  order: Pick<orders, 'scheduled'>,
  reminder = false
): string {
  return posVendorIncomingOrderEventId({
    restaurant_id: restaurantId,
    order_id: orderId,
    fcm_type: resolvePollEventType(order),
    reminder,
  });
}

/** Accept any valid wire event_id for this order (initial + scheduled + T-45 reminder). */
export function isValidPosAckEventIdForOrder(input: {
  restaurantId: number;
  orderId: string;
  scheduled: boolean;
  event_id: string;
}): boolean {
  const trimmed = input.event_id.trim();
  if (!trimmed) return false;
  const fcmTypes: Array<'new_order' | 'scheduled_order'> = input.scheduled
    ? ['scheduled_order', 'new_order']
    : ['new_order', 'scheduled_order'];
  for (const fcm_type of fcmTypes) {
    if (
      posVendorIncomingOrderEventId({
        restaurant_id: input.restaurantId,
        order_id: input.orderId,
        fcm_type,
        reminder: false,
      }) === trimmed
    ) {
      return true;
    }
    if (
      posVendorIncomingOrderEventId({
        restaurant_id: input.restaurantId,
        order_id: input.orderId,
        fcm_type: 'scheduled_order',
        reminder: true,
      }) === trimmed
    ) {
      return true;
    }
  }
  return false;
}