import type { orders } from '@prisma/client';
import prisma from '../../../config/database';
import { isSyntheticMarketplaceFulfillmentPaymentRequestId } from '../../payment/marketplaceFulfillmentOutbox';
import { isFarFutureScheduledPreorderAt } from '../../vendor/order/posPollRecovery';
import { isOrderEligibleForVendorRecentPoll } from '../../vendor/order/posPollRecovery';
import { isScheduledOrderEligibleForStuckAlerts } from '../../whatsapp/stuckOrderWhatsappEligibility';

const AWAITING_RESTAURANT_STATUSES = new Set(['pending', 'confirmed']);

const TERMINAL_ESCALATION_STATUSES = new Set([
  'canceled',
  'cancelled',
  'failed',
  'delivered',
  'refunded',
  'refund_requested',
  'pending_payment',
  'accepted',
  'processing',
  'handover',
  'picked_up',
]);

export type PosEscalationOrderContext = Pick<
  orders,
  | 'id'
  | 'restaurant_id'
  | 'order_status'
  | 'order_type'
  | 'payment_method'
  | 'payment_status'
  | 'scheduled'
  | 'schedule_at'
  | 'created_at'
  | 'is_manual_dispatch'
  | 'confirmed'
>;

export function isGizraPosRestaurant(row: { pos_system: boolean | null }): boolean {
  return row.pos_system === true;
}

export function hyperPayLinkedFromPaymentRequestId(paymentRequestId: string | undefined): boolean {
  if (!paymentRequestId) return false;
  return !isSyntheticMarketplaceFulfillmentPaymentRequestId(paymentRequestId);
}

export function shouldStampPosDeliveryEligibleNow(
  order: PosEscalationOrderContext,
  paymentRequestId: string | undefined,
  nowMs = Date.now()
): boolean {
  if (order.order_type === 'pos') return false;
  if (isFarFutureScheduledPreorderAt(order, nowMs)) return false;
  if (!isScheduledOrderEligibleForStuckAlerts(order)) return false;
  return isOrderEligibleForVendorRecentPoll(order, {
    hyperPayOrderLinked: hyperPayLinkedFromPaymentRequestId(paymentRequestId),
  });
}

/** Persist eligibility anchor when the order is due — even if fulfillment dispatch never runs. */
export async function stampPosDeliveryEligibleForOrder(orderId: bigint | string): Promise<boolean> {
  const id = typeof orderId === 'bigint' ? orderId : BigInt(orderId);
  const order = await prisma.orders.findUnique({ where: { id } });
  if (!order) return false;

  const rows = await prisma.$queryRaw<Array<{ payment_request_id: string; pos_delivery_eligible_at: Date | null }>>`
    SELECT payment_request_id::text AS payment_request_id, pos_delivery_eligible_at
    FROM order_fulfillment_outbox
    WHERE order_id = CAST(${id.toString()} AS numeric)
    LIMIT 1
  `;
  const outbox = rows[0];
  if (!outbox || outbox.pos_delivery_eligible_at) return Boolean(outbox?.pos_delivery_eligible_at);

  if (!shouldStampPosDeliveryEligibleNow(order, outbox.payment_request_id)) {
    return false;
  }

  const now = new Date();
  await prisma.$executeRaw`
    UPDATE order_fulfillment_outbox
    SET pos_delivery_eligible_at = ${now},
        updated_at = ${now}
    WHERE order_id = CAST(${id.toString()} AS numeric)
      AND pos_delivery_eligible_at IS NULL
  `;
  return true;
}

export function isOrderAwaitingRestaurantPosEscalation(
  order: PosEscalationOrderContext,
  outbox: { pos_delivery_eligible_at: Date | null; pos_acknowledged_at: Date | null },
  paymentRequestId: string | undefined,
  nowMs = Date.now()
): boolean {
  if (!outbox.pos_delivery_eligible_at || outbox.pos_acknowledged_at) return false;
  if (nowMs - outbox.pos_delivery_eligible_at.getTime() < 0) return false;

  const status = String(order.order_status ?? '');
  if (!AWAITING_RESTAURANT_STATUSES.has(status)) return false;
  if (TERMINAL_ESCALATION_STATUSES.has(status)) return false;
  if (order.order_type === 'pos') return false;
  if (order.is_manual_dispatch) return false;
  if (order.confirmed != null && status !== 'pending' && status !== 'confirmed') return false;

  if (isFarFutureScheduledPreorderAt(order, nowMs)) return false;
  if (!isScheduledOrderEligibleForStuckAlerts(order)) return false;

  return isOrderEligibleForVendorRecentPoll(order, {
    hyperPayOrderLinked: hyperPayLinkedFromPaymentRequestId(paymentRequestId),
  });
}

export function posEscalationIdempotencyKey(
  channel: 'voice' | 'whatsapp',
  orderId: string,
  recipientE164: string
): string {
  return `pos_escalation:${channel}:${orderId}:${recipientE164}`;
}