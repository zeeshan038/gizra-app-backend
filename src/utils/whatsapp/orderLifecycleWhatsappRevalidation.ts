import type { orders } from '@prisma/client';
import prisma from '../../config/database';
import type { WhatsappMessageType } from './types';
import {
  isOrderOpenForIncomingOrderWhatsapp,
  isUnconfirmedDigitalMarketplaceOrder,
  shouldSendRestaurantOrderCancelledWhatsapp,
} from './orderCancellationWhatsappEligibility';

const INCOMING_ORDER_MESSAGE_TYPES = new Set<WhatsappMessageType>([
  'restaurant_new_order',
  'restaurant_new_order_v3',
  'super_admin_new_order',
]);

const CANCELLATION_MESSAGE_TYPES = new Set<WhatsappMessageType>([
  'restaurant_order_cancelled',
  'super_admin_order_cancelled',
]);

const POS_UNACKED_ESCALATION_MESSAGE_TYPES = new Set<WhatsappMessageType>([
  'restaurant_pos_unacked_escalation',
]);

const TERMINAL_FOR_INCOMING_WHATSAPP = new Set([
  'delivered',
  'refunded',
  'refund_requested',
  'refund_request_canceled',
]);

export function isIncomingOrderWhatsappMessageType(type: string): boolean {
  return INCOMING_ORDER_MESSAGE_TYPES.has(type as WhatsappMessageType);
}

export function isCancellationWhatsappMessageType(type: string): boolean {
  return CANCELLATION_MESSAGE_TYPES.has(type as WhatsappMessageType);
}

export function isPosUnackedEscalationWhatsappMessageType(type: string): boolean {
  return POS_UNACKED_ESCALATION_MESSAGE_TYPES.has(type as WhatsappMessageType);
}

export function requiresOrderLifecycleRevalidation(type: string): boolean {
  return (
    isIncomingOrderWhatsappMessageType(type) ||
    isCancellationWhatsappMessageType(type) ||
    isPosUnackedEscalationWhatsappMessageType(type)
  );
}

export type OrderLifecycleRevalidationResult =
  | { ok: true }
  | { ok: false; reason: string };

export function revalidateIncomingOrderWhatsappOrder(order: {
  order_status: string;
  order_type: string;
  payment_method: string | null;
  payment_status: string | null;
}): OrderLifecycleRevalidationResult {
  const status = order.order_status.trim().toLowerCase();

  if (!isOrderOpenForIncomingOrderWhatsapp(order.order_status)) {
    return { ok: false, reason: 'order_not_open_for_incoming_whatsapp' };
  }
  if (TERMINAL_FOR_INCOMING_WHATSAPP.has(status)) {
    return { ok: false, reason: 'order_terminal_for_incoming_whatsapp' };
  }
  if (order.order_type === 'pos') {
    return { ok: false, reason: 'pos_order' };
  }
  if (isUnconfirmedDigitalMarketplaceOrder(order)) {
    return { ok: false, reason: 'unconfirmed_digital_order' };
  }
  return { ok: true };
}

export function revalidateCancellationWhatsappOrder(
  messageType: WhatsappMessageType,
  order: {
    order_status: string;
    payment_method: string | null;
    payment_status: string | null;
  }
): OrderLifecycleRevalidationResult {
  if (order.order_status !== 'canceled') {
    return { ok: false, reason: 'order_not_canceled' };
  }
  if (
    messageType === 'restaurant_order_cancelled' &&
    !shouldSendRestaurantOrderCancelledWhatsapp(order)
  ) {
    return { ok: false, reason: 'restaurant_cancel_ineligible_order' };
  }
  return { ok: true };
}

export async function revalidateOrderLifecycleWhatsappForOrder(
  messageType: WhatsappMessageType,
  orderId: bigint
): Promise<OrderLifecycleRevalidationResult> {
  const order = await prisma.orders.findUnique({ where: { id: orderId } });
  if (!order) {
    return { ok: false, reason: 'order_not_found' };
  }

  if (isIncomingOrderWhatsappMessageType(messageType)) {
    return revalidateIncomingOrderWhatsappOrder(order);
  }
  if (isCancellationWhatsappMessageType(messageType)) {
    return revalidateCancellationWhatsappOrder(messageType, order);
  }
  if (isPosUnackedEscalationWhatsappMessageType(messageType)) {
    const { revalidateOrderForEscalationSend } = await import('../pos/escalation/revalidate');
    const result = await revalidateOrderForEscalationSend(orderId.toString(), String(order.restaurant_id));
    if (!result.ok) return { ok: false, reason: result.reason };
    return { ok: true };
  }
  return { ok: true };
}

/** Terminal skip — worker will not pick `skipped` status. */
export async function markWhatsappMessageObsolete(
  messageId: bigint,
  reason: string
): Promise<void> {
  const now = new Date();
  await prisma.whatsapp_messages.update({
    where: { id: messageId },
    data: {
      status: 'skipped',
      error_message: reason.slice(0, 500),
      next_attempt_at: null,
      updated_at: now,
    },
  });
}

/**
 * Send-time / retry gate for order-tied restaurant + super-admin templates.
 * Returns true when send may proceed (or message type not subject to revalidation).
 */
export async function revalidateQueuedOrderLifecycleWhatsappRow(row: {
  id: bigint;
  message_type: string;
  order_id: number | null;
  twilio_sid: string | null;
}): Promise<boolean> {
  if (row.twilio_sid) return true;
  if (!requiresOrderLifecycleRevalidation(row.message_type)) return true;
  if (row.order_id == null) return true;

  const result = await revalidateOrderLifecycleWhatsappForOrder(
    row.message_type as WhatsappMessageType,
    BigInt(row.order_id)
  );
  if (result.ok) return true;

  await markWhatsappMessageObsolete(row.id, result.reason);
  return false;
}