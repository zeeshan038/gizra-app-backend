import prisma from '../../config/database';
import { emitNewOrderRealtime } from '../../sockets/orderRealtime';
import { persistAndPushVendorNewOrder } from '../notifications/sendOrderNotification';
import { sendFulfillmentIncomingOrderCustomerNotification } from '../notifications/sendOrderNotification';
import type { NewOrderPushPayload } from '../notifications/sendNewOrderNotification';

export type FulfillmentChannelTimestamps = {
  notify_socket_at: Date | null;
  /** Vendor operational new-order FCM (topic and/or device). */
  notify_fcm_at: Date | null;
  /** Incoming-order customer push (fulfillment leg) — once per outbox row. */
  notify_customer_order_at: Date | null;
  notify_whatsapp_at: Date | null;
  notify_whatsapp_restaurant_at: Date | null;
  notify_whatsapp_admin_at: Date | null;
  pos_enqueued_at: Date | null;
};

export type FulfillmentChannelError = { channel: string; error: string };

export function areFulfillmentChannelsComplete(channels: FulfillmentChannelTimestamps): boolean {
  const whatsappRestaurant =
    channels.notify_whatsapp_restaurant_at ?? channels.notify_whatsapp_at;
  const whatsappAdmin = channels.notify_whatsapp_admin_at ?? channels.notify_whatsapp_at;
  return Boolean(
    channels.notify_socket_at &&
      channels.notify_fcm_at &&
      whatsappRestaurant &&
      whatsappAdmin &&
      channels.pos_enqueued_at
  );
}

export function summarizeFulfillmentChannelErrors(errors: FulfillmentChannelError[]): string {
  return errors.map((e) => `${e.channel}:${e.error}`).join('; ').slice(0, 2000);
}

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
    reminder: payload.reminder,
  });
  const { emitAdminIncomingOrderById } = await import('../admin/orders/adminIncomingOrderEmit');
  await emitAdminIncomingOrderById(payload.order_id);
}

async function runCustomerOrderNotificationLeg(orderId: string): Promise<void> {
  try {
    await sendFulfillmentIncomingOrderCustomerNotification(BigInt(orderId));
  } catch (e) {
    console.error('[notify] fulfillment incoming customer leg failed (non-blocking)', e);
  }
}

async function runVendorNewOrderFcmLeg(payload: NewOrderPushPayload): Promise<void> {
  const vendor = await prisma.vendors.findUnique({
    where: { id: BigInt(payload.vendor_id) },
    select: { firebase_token: true, fcm_token_web: true, is_notification_on: true },
  });
  const fcmOutcome = await persistAndPushVendorNewOrder({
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

  const diag = fcmOutcome.diagnostics;
  if (diag) {
    console.log(
      `[notify] vendor new_order FCM diagnostics order=${payload.order_id} delivery_via=${diag.deliveryVia} topic_accepted=${diag.topicAccepted} devices_accepted=${diag.deviceAcceptedCount}/${diag.deviceAttemptedCount}`
    );
  }

  if (!fcmOutcome.stampChannel) {
    throw new Error(fcmOutcome.reason ?? 'fcm_not_accepted');
  }
}

export type IncomingOrderWhatsappLegResult = {
  restaurant: { stampChannel: boolean; reason?: string };
  admin: { stampChannel: boolean; reason?: string };
};

export async function runIncomingOrderWhatsappLegs(
  payload: NewOrderPushPayload
): Promise<IncomingOrderWhatsappLegResult> {
  const { dispatchIncomingOrderWhatsappFulfillment } = await import(
    '../whatsapp/incomingOrderWhatsapp'
  );
  return dispatchIncomingOrderWhatsappFulfillment({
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
/** Marks when restaurant POS notification dispatch is eligible (escalation anchor; independent of FCM). */
export async function ensurePosDeliveryEligibleAt(orderId: string, at: Date = new Date()): Promise<void> {
  await prisma.$executeRaw`
    UPDATE order_fulfillment_outbox
    SET pos_delivery_eligible_at = COALESCE(pos_delivery_eligible_at, ${at}),
        updated_at = ${at}
    WHERE order_id = CAST(${orderId} AS numeric)
  `;
}

export async function dispatchIncompleteFulfillmentChannels(
  orderId: string,
  payload: NewOrderPushPayload,
  channels: FulfillmentChannelTimestamps
): Promise<{ errors: FulfillmentChannelError[]; allComplete: boolean }> {
  const now = new Date();
  const errors: FulfillmentChannelError[] = [];

  try {
    await ensurePosDeliveryEligibleAt(orderId, now);
  } catch (e) {
    errors.push({
      channel: 'pos_delivery_eligible',
      error: e instanceof Error ? e.message : String(e),
    });
  }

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

  if (!channels.notify_customer_order_at) {
    try {
      await runCustomerOrderNotificationLeg(orderId);
      await prisma.$executeRaw`
        UPDATE order_fulfillment_outbox
        SET notify_customer_order_at = ${now}, updated_at = ${now}
        WHERE order_id = CAST(${orderId} AS numeric)
      `;
      channels.notify_customer_order_at = now;
    } catch (e) {
      errors.push({
        channel: 'customer_order',
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  if (!channels.notify_fcm_at) {
    try {
      await runVendorNewOrderFcmLeg(payload);
      await prisma.$executeRaw`
        UPDATE order_fulfillment_outbox SET notify_fcm_at = ${now}, updated_at = ${now}
        WHERE order_id = CAST(${orderId} AS numeric)
      `;
      channels.notify_fcm_at = now;
    } catch (e) {
      errors.push({ channel: 'fcm', error: e instanceof Error ? e.message : String(e) });
    }
  }

  if (!channels.notify_whatsapp_restaurant_at || !channels.notify_whatsapp_admin_at) {
    try {
      const full = await runIncomingOrderWhatsappLegs(payload);

      if (!channels.notify_whatsapp_restaurant_at) {
        if (full.restaurant.stampChannel) {
          await prisma.$executeRaw`
            UPDATE order_fulfillment_outbox
            SET notify_whatsapp_restaurant_at = ${now}, updated_at = ${now}
            WHERE order_id = CAST(${orderId} AS numeric)
          `;
          channels.notify_whatsapp_restaurant_at = now;
        } else {
          errors.push({
            channel: 'whatsapp_restaurant',
            error: full.restaurant.reason ?? 'whatsapp_not_accepted',
          });
        }
      }

      if (!channels.notify_whatsapp_admin_at) {
        if (full.admin.stampChannel) {
          await prisma.$executeRaw`
            UPDATE order_fulfillment_outbox
            SET notify_whatsapp_admin_at = ${now}, updated_at = ${now}
            WHERE order_id = CAST(${orderId} AS numeric)
          `;
          channels.notify_whatsapp_admin_at = now;
        } else {
          errors.push({
            channel: 'whatsapp_admin',
            error: full.admin.reason ?? 'whatsapp_not_accepted',
          });
        }
      }

      if (channels.notify_whatsapp_restaurant_at && channels.notify_whatsapp_admin_at) {
        await prisma.$executeRaw`
          UPDATE order_fulfillment_outbox
          SET notify_whatsapp_at = ${now}, updated_at = ${now}
          WHERE order_id = CAST(${orderId} AS numeric)
        `;
        channels.notify_whatsapp_at = now;
      }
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

  return { errors, allComplete: areFulfillmentChannelsComplete(channels) };
}