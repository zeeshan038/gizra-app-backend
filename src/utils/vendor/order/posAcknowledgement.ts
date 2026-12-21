import prisma from '../../../config/database';
import { recordPosTerminalAckTouch } from '../../pos/terminal/heartbeat';
import { isValidPosAckEventIdForOrder, type PosAckSource } from './posPollRecovery';

export type RecordPosAckResult =
  | { ok: true; acknowledged_at: Date; first_ack: boolean }
  | { ok: false; code: 'order_not_found' | 'no_outbox' | 'not_eligible' | 'invalid_event_id' | 'terminal_order' };

const TERMINAL_FOR_ACK = new Set([
  'canceled',
  'cancelled',
  'failed',
  'delivered',
  'refunded',
  'refund_requested',
  'pending_payment',
]);

/**
 * Persist first POS receipt on the fulfillment outbox row (never mutates order accept/confirm).
 */
export async function recordPosOrderAcknowledgement(input: {
  restaurantId: number;
  vendorId?: number;
  orderId: bigint;
  event_id: string;
  source: PosAckSource;
  terminal_id: string;
}): Promise<RecordPosAckResult> {
  const order = await prisma.orders.findFirst({
    where: {
      id: input.orderId,
      restaurant_id: input.restaurantId,
      order_type: { not: 'pos' },
    },
    select: {
      id: true,
      order_status: true,
      scheduled: true,
    },
  });

  if (!order) {
    return { ok: false, code: 'order_not_found' };
  }

  const outboxRows = await prisma.$queryRaw<
    Array<{
      pos_delivery_eligible_at: Date | null;
      pos_acknowledged_at: Date | null;
    }>
  >`
    SELECT pos_delivery_eligible_at, pos_acknowledged_at
    FROM order_fulfillment_outbox
    WHERE order_id = CAST(${order.id.toString()} AS numeric)
    LIMIT 1
  `;
  const outbox = outboxRows[0];
  if (!outbox) {
    return { ok: false, code: 'no_outbox' };
  }

  const touchTerminalAck = async (): Promise<void> => {
    if (input.vendorId) {
      await recordPosTerminalAckTouch({
        restaurantId: input.restaurantId,
        vendorId: input.vendorId,
        terminalId: input.terminal_id,
      });
    }
  };

  /** Idempotent retries succeed even if order_status moved after the first ack. */
  if (outbox.pos_acknowledged_at) {
    await touchTerminalAck();
    return { ok: true, acknowledged_at: outbox.pos_acknowledged_at, first_ack: false };
  }

  const status = String(order.order_status ?? '');
  if (TERMINAL_FOR_ACK.has(status)) {
    return { ok: false, code: 'terminal_order' };
  }

  if (!outbox.pos_delivery_eligible_at) {
    return { ok: false, code: 'not_eligible' };
  }

  if (
    !isValidPosAckEventIdForOrder({
      restaurantId: input.restaurantId,
      orderId: order.id.toString(),
      scheduled: Boolean(order.scheduled),
      event_id: input.event_id,
    })
  ) {
    return { ok: false, code: 'invalid_event_id' };
  }

  const terminalId = input.terminal_id.trim().slice(0, 64);
  const now = new Date();

  const updated = await prisma.$queryRaw<
    Array<{ pos_acknowledged_at: Date }>
  >`
    UPDATE order_fulfillment_outbox
    SET pos_acknowledged_at = ${now},
        pos_acknowledged_source = ${input.source},
        pos_ack_terminal_id = ${terminalId},
        updated_at = ${now}
    WHERE order_id = CAST(${order.id.toString()} AS numeric)
      AND pos_acknowledged_at IS NULL
      AND pos_delivery_eligible_at IS NOT NULL
    RETURNING pos_acknowledged_at
  `;

  if (updated.length > 0) {
    await touchTerminalAck();
    return { ok: true, acknowledged_at: updated[0].pos_acknowledged_at, first_ack: true };
  }

  const afterRace = await prisma.$queryRaw<Array<{ pos_acknowledged_at: Date }>>`
    SELECT pos_acknowledged_at FROM order_fulfillment_outbox
    WHERE order_id = CAST(${order.id.toString()} AS numeric)
    LIMIT 1
  `;
  const ackAt = afterRace[0]?.pos_acknowledged_at;
  if (ackAt) {
    await touchTerminalAck();
    return { ok: true, acknowledged_at: ackAt, first_ack: false };
  }

  return { ok: false, code: 'not_eligible' };
}