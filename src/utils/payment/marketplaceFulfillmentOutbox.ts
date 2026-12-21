import { createHash } from 'crypto';
import type { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { findPaymentRequestById } from './paymentRequestRepository';
import { triggerFulfillmentOutboxDispatchSafe } from './orderFulfillmentOutbox';
import { isOrderWithinNotificationOutboxRollout } from './notificationOutboxRollout';

const MARKETPLACE_FULFILLMENT_SALT = 'gizra:marketplace_fulfillment:v1:';

/** Must not enqueue recovery or worker dispatch (includes terminal / checkout-hold states). */
export const FULFILLMENT_DISPATCH_EXCLUDED_ORDER_STATUSES = [
  'pending_payment',
  'delivered',
  'canceled',
  'failed',
  'refunded',
  'refund_requested',
] as const;

export function isActiveFulfillmentDispatchOrderStatus(
  orderStatus: string | null | undefined
): boolean {
  const status = String(orderStatus ?? '').trim();
  if (!status) {
    return false;
  }
  return !(FULFILLMENT_DISPATCH_EXCLUDED_ORDER_STATUSES as readonly string[]).includes(status);
}

/** Deterministic synthetic payment_request_id (CHAR(36)) — not used by HYP payment_requests. */
export function marketplaceFulfillmentPaymentRequestId(orderId: bigint | string): string {
  const hex = createHash('sha256')
    .update(`${MARKETPLACE_FULFILLMENT_SALT}${typeof orderId === 'bigint' ? orderId.toString() : orderId}`)
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-b${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function isSyntheticMarketplaceFulfillmentPaymentRequestId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-b[0-9a-f]{3}-[0-9a-f]{12}$/i.test(id.trim());
}

export async function isHyperPayOrderLinkedPaymentRequest(
  paymentRequestId: string
): Promise<boolean> {
  if (isSyntheticMarketplaceFulfillmentPaymentRequestId(paymentRequestId)) {
    return false;
  }
  const pr = await findPaymentRequestById(paymentRequestId.trim());
  return Boolean(pr && pr.attribute === 'order');
}

export function isOrderEligibleForFulfillmentDispatchSync(
  order: {
    order_status: string | null;
    payment_status: string | null;
    payment_method?: string | null;
  },
  hyperPayOrderLinked: boolean
): boolean {
  if (!isActiveFulfillmentDispatchOrderStatus(order.order_status)) {
    return false;
  }
  if (order.payment_method === 'digital_payment' && order.payment_status !== 'paid') {
    return false;
  }
  if (hyperPayOrderLinked) {
    return order.payment_status === 'paid';
  }
  return true;
}

export async function isOrderEligibleForFulfillmentDispatch(
  order: {
    order_status: string | null;
    payment_status: string | null;
    payment_method?: string | null;
  },
  paymentRequestId: string
): Promise<boolean> {
  const hyper = await isHyperPayOrderLinkedPaymentRequest(paymentRequestId);
  return isOrderEligibleForFulfillmentDispatchSync(order, hyper);
}

export function shouldEnqueueMarketplaceFulfillmentOutbox(input: {
  fulfillmentHold: boolean;
  paymentMethod: string | null;
  prepaidCheckout: boolean;
  orderStatus: string;
}): boolean {
  if (input.fulfillmentHold || input.orderStatus === 'pending_payment') {
    return false;
  }
  if (input.prepaidCheckout) {
    return false;
  }
  if (input.paymentMethod === 'digital_payment') {
    return false;
  }
  return true;
}

export async function ensureMarketplaceFulfillmentOutboxInTx(
  tx: Prisma.TransactionClient,
  orderId: bigint
): Promise<string> {
  const paymentRequestId = marketplaceFulfillmentPaymentRequestId(orderId);
  const now = new Date();
  await tx.$executeRaw`
    INSERT INTO order_fulfillment_outbox (order_id, payment_request_id, status, created_at, updated_at)
    VALUES (CAST(${orderId.toString()} AS numeric), ${paymentRequestId}, 'pending', ${now}, ${now})
    ON CONFLICT (order_id) DO NOTHING
  `;
  return paymentRequestId;
}

export async function ensureMarketplaceFulfillmentOutboxRow(orderId: bigint): Promise<string> {
  const paymentRequestId = marketplaceFulfillmentPaymentRequestId(orderId);
  const now = new Date();
  await prisma.$executeRaw`
    INSERT INTO order_fulfillment_outbox (order_id, payment_request_id, status, created_at, updated_at)
    VALUES (CAST(${orderId.toString()} AS numeric), ${paymentRequestId}, 'pending', ${now}, ${now})
    ON CONFLICT (order_id) DO NOTHING
  `;
  return paymentRequestId;
}

/** Best-effort dispatch — never throws to callers (order placement must succeed). */
export function triggerMarketplaceFulfillmentDispatchSafe(orderId: bigint): void {
  void import('../pos/escalation/eligibility')
    .then((m) => m.stampPosDeliveryEligibleForOrder(orderId))
    .catch((e) => {
      console.error('[fulfillment] stamp pos_delivery_eligible failed', orderId.toString(), e);
    });
  triggerFulfillmentOutboxDispatchSafe(orderId, marketplaceFulfillmentPaymentRequestId(orderId));
}

/**
 * Manual resend / COD conversion: use existing outbox payment_request_id (HYP or synthetic),
 * never substitute a synthetic id when a HYP row already exists.
 */
export async function triggerOrderFulfillmentResendSafe(order: {
  id: bigint;
  order_status: string | null;
  payment_status: string | null;
  payment_method: string | null;
}): Promise<void> {
  if (!isActiveFulfillmentDispatchOrderStatus(order.order_status)) {
    return;
  }

  const outboxRows = await prisma.$queryRaw<Array<{ payment_request_id: string }>>`
    SELECT payment_request_id::text AS payment_request_id
    FROM order_fulfillment_outbox
    WHERE order_id = CAST(${order.id.toString()} AS numeric)
    LIMIT 1
  `;
  let paymentRequestId = outboxRows[0]?.payment_request_id?.trim();

  if (!paymentRequestId) {
    const hypRows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id::text AS id
      FROM payment_requests
      WHERE attribute = 'order'
        AND attribute_id = ${order.id.toString()}
        AND is_paid = true
      ORDER BY updated_at DESC
      LIMIT 1
    `;
    if (hypRows[0]?.id) {
      paymentRequestId = hypRows[0].id;
      const { ensureFulfillmentOutboxRow } = await import('./orderFulfillmentOutbox');
      await ensureFulfillmentOutboxRow(order.id, paymentRequestId);
    } else if (
      shouldEnqueueMarketplaceFulfillmentOutbox({
        fulfillmentHold: false,
        paymentMethod: order.payment_method,
        prepaidCheckout: false,
        orderStatus: String(order.order_status ?? ''),
      })
    ) {
      paymentRequestId = await ensureMarketplaceFulfillmentOutboxRow(order.id);
    } else {
      return;
    }
  }

  const eligible = await isOrderEligibleForFulfillmentDispatch(
    {
      order_status: order.order_status,
      payment_status: order.payment_status,
      payment_method: order.payment_method,
    },
    paymentRequestId
  );
  if (!eligible) {
    return;
  }

  const rolloutAnchor = await prisma.orders.findUnique({
    where: { id: order.id },
    select: { confirmed: true, created_at: true },
  });
  if (
    !rolloutAnchor ||
    !(await isOrderWithinNotificationOutboxRollout(rolloutAnchor))
  ) {
    return;
  }

  triggerFulfillmentOutboxDispatchSafe(order.id, paymentRequestId);
}