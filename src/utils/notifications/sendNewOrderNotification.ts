export type NewOrderPushPayload = {
  order_id: string;
  restaurant_id: number;
  vendor_id: number;
  order_type: string;
  payment_method: string | null;
  order_amount: number;
  scheduled?: boolean;
  schedule_at?: string | null;
  /** Schedule prep reminder (worker), not initial place. */
  reminder?: boolean;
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
  console.log(
    `[notify] new_order push order=${payload.order_id} restaurant=${payload.restaurant_id} vendor=${payload.vendor_id} payment=${payload.payment_method ?? '-'}`
  );
  const { dispatchIncompleteFulfillmentChannels } = await import('../payment/fulfillmentChannelDispatch');
  const empty = {
    notify_socket_at: options?.skipVendorSocket ? new Date() : null,
    notify_fcm_at: null,
    notify_customer_order_at: null,
    notify_whatsapp_at: null,
    notify_whatsapp_restaurant_at: null,
    notify_whatsapp_admin_at: null,
    pos_enqueued_at: null,
  };
  await dispatchIncompleteFulfillmentChannels(payload.order_id, payload, empty);
}
