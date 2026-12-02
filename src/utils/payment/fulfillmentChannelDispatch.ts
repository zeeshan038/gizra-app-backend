import prisma from '../../config/database';
import { emitNewOrderRealtime } from '../../sockets/orderRealtime';
import { persistAndPushVendorNewOrder } from '../notifications/sendOrderNotification';
import { sendOrderNotification } from '../notifications/sendOrderNotification';
import type { NewOrderPushPayload } from '../notifications/sendNewOrderNotification';

export type FulfillmentChannelTimestamps = {
  notify_socket_at: Date | null;
  notify_fcm_at: Date | null;
  notify_whatsapp_at: Date | null;
  pos_enqueued_at: Date | null;
};

type ChannelError = { channel: string; error: string };

async function runSocketChannel(payload: NewOrderPushPayload): Promise<void> {
  emitNewOrderRealtime({
    order_id: payload.order_id,
    restaurant_id: payload.restaurant_id,
    order_amount: payload.order_amount,
    order_type: payload.order_type,
    payment_method: payload.payment_method,
    vendor_id: payload.vendor_id,
    scheduled: payload.scheduled,
    schedule_at: payload.schedule_at,
  });
}

async function runFcmChannel(payload: NewOrderPushPayload): Promise<void> {
  const vendor = await prisma.vendors.findUnique({
    where: { id: BigInt(payload.vendor_id) },
    select: { firebase_token: true, fcm_token_web: true, is_notification_on: true },
  });
  await persistAndPushVendorNewOrder({
    order_id: payload.order_id,
    vendor_id: payload.vendor_id,
    restaurant_id: payload.restaurant_id,
    order_type: payload.order_type,
    scheduled: payload.scheduled,
    schedule_at: payload.schedule_at,
    vendorTokens: {
      firebase_token: vendor?.firebase_token,
      fcm_token_web: vendor?.fcm_token_web,
    },
    recipientPushOn: vendor?.is_notification_on,
  });
}

async function runCustomerNotificationChannel(orderId: string): Promise<void> {
  await sendOrderNotification(BigInt(orderId));
}

async function runWhatsappChannel(payload: NewOrderPushPayload): Promise<void> {
  const { notifyRestaurantNewOrderWhatsapp } = await import('../whatsapp/restaurantNotify');
  await notifyRestaurantNewOrderWhatsapp({
    orderId: payload.order_id,
    restaurantId: payload.restaurant_id,
    orderAmount: payload.order_amount,
  });
}

async function runPosEnqueueChannel(payload: NewOrderPushPayload): Promise<{ skipped: boolean }> {
  const { enqueuePosOrderWebhook } = await import('../pos/webhook/publisher');
  const result = await enqueuePosOrderWebhook({
    restaurantId: payload.restaurant_id,
    orderId: payload.order_id,
    event: 'order.created',
  });
  if (!result.enqueued && result.reason === 'no_active_pos_connection') {
    return { skipped: true };
  }
  if (!result.enqueued && result.reason === 'event_not_subscribed') {
    return { skipped: true };
  }
  if (!result.enqueued) {
    throw new Error(result.reason ?? 'pos_enqueue_failed');
  }
  return { skipped: false };
}

/**
 * Dispatches only channels not yet marked successful in the outbox row.
 * Returns errors for channels that failed; does not throw (caller decides retry).
 */
export async function dispatchIncompleteFulfillmentChannels(
  orderId: string,
  payload: NewOrderPushPayload,
  channels: FulfillmentChannelTimestamps
): Promise<{ errors: ChannelError[]; allComplete: boolean }> {
  const now = new Date();
  const errors: ChannelError[] = [];

  if (!channels.notify_socket_at) {
    try {
      await runSocketChannel(payload);
      await prisma.$executeRaw`
        UPDATE order_fulfillment_outbox SET notify_socket_at = ${now}, updated_at = ${now}
        WHERE order_id = CAST(${orderId} AS numeric)
      `;
      channels.notify_socket_at = now;
    } catch (e) {
      errors.push({ channel: 'socket', error: e instanceof Error ? e.message : String(e) });
    }
  }

  if (!channels.notify_fcm_at) {
    try {
      await runFcmChannel(payload);
      await runCustomerNotificationChannel(orderId);
      await prisma.$executeRaw`
        UPDATE order_fulfillment_outbox SET notify_fcm_at = ${now}, updated_at = ${now}
        WHERE order_id = CAST(${orderId} AS numeric)
      `;
      channels.notify_fcm_at = now;
    } catch (e) {
      errors.push({ channel: 'fcm', error: e instanceof Error ? e.message : String(e) });
    }
  }

  if (!channels.notify_whatsapp_at) {
    try {
      await runWhatsappChannel(payload);
      await prisma.$executeRaw`
        UPDATE order_fulfillment_outbox SET notify_whatsapp_at = ${now}, updated_at = ${now}
        WHERE order_id = CAST(${orderId} AS numeric)
      `;
      channels.notify_whatsapp_at = now;
    } catch (e) {
      errors.push({ channel: 'whatsapp', error: e instanceof Error ? e.message : String(e) });
    }
  }

  if (!channels.pos_enqueued_at) {
    try {
      const pos = await runPosEnqueueChannel(payload);
      await prisma.$executeRaw`
        UPDATE order_fulfillment_outbox
        SET pos_enqueued_at = ${now},
            notify_restaurant_at = COALESCE(notify_restaurant_at, ${now}),
            updated_at = ${now}
        WHERE order_id = CAST(${orderId} AS numeric)
      `;
      channels.pos_enqueued_at = now;
      if (pos.skipped) {
        /* No POS integration — channel considered satisfied for outbox completion (DB dedup still applies when enqueued). */
      }
    } catch (e) {
      errors.push({ channel: 'pos', error: e instanceof Error ? e.message : String(e) });
    }
  }

  const allComplete = Boolean(
    channels.notify_socket_at &&
      channels.notify_fcm_at &&
      channels.notify_whatsapp_at &&
      channels.pos_enqueued_at
  );
  return { errors, allComplete };
}