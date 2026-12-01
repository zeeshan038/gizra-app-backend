import prisma from '../../config/database';
import { emitNewOrderRealtime } from '../../sockets/orderRealtime';
import { enqueuePosOrderCreatedFromNotify } from '../pos/webhook/publisher';
import { persistAndPushVendorNewOrder, sendOrderNotification } from './sendOrderNotification';

export type NewOrderPushPayload = {
  order_id: string;
  restaurant_id: number;
  vendor_id: number;
  order_type: string;
  payment_method: string | null;
  order_amount: number;
  scheduled?: boolean;
  schedule_at?: string | null;
};

/**
 * Mirrors legacy `Helpers::send_order_notification` for new marketplace orders (vendor leg):
 * - Vendor `new_order` socket (restaurant room and vendor room)
 * - Persists `user_notifications` for the vendor panel
 * - Sends FCM to vendor devices (drivers are notified only after restaurant accept — see `emitOrderStatusRealtime`)
 */
export async function sendNewOrderNotification(
  payload: NewOrderPushPayload,
  options?: { skipVendorSocket?: boolean }
): Promise<void> {
  if (!options?.skipVendorSocket) {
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

  try {
    console.log(
      `[notify] new_order push order=${payload.order_id} restaurant=${payload.restaurant_id} vendor=${payload.vendor_id} payment=${payload.payment_method ?? '-'}`
    );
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
  } catch (e) {
    console.error('[notify] vendor new order failed', e);
  }

  try {
    await sendOrderNotification(BigInt(payload.order_id));
  } catch (e) {
    console.error('[notify] sendOrderNotification failed', e);
  }

  try {
    const { notifyRestaurantNewOrderWhatsapp } = await import('../whatsapp/restaurantNotify');
    await notifyRestaurantNewOrderWhatsapp({
      orderId: payload.order_id,
      restaurantId: payload.restaurant_id,
      orderAmount: payload.order_amount,
    });
  } catch (e) {
    console.error('[notify] restaurant WhatsApp new order failed', e);
  }

  // Third-party POS: enqueue signed order.created webhook when restaurant has an active connection.
  void enqueuePosOrderCreatedFromNotify({
    order_id: payload.order_id,
    restaurant_id: payload.restaurant_id,
  });
}
