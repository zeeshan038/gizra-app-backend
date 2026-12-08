import prisma from '../../config/database';
import { publishOrderNew } from '../../sockets/publish';
import { persistAndPushVendorNewOrder } from './sendOrderNotification';
import { posVendorIncomingOrderEventId } from './posVendorFcm';

const REMINDER_LEAD_MINUTES = 45;
const REMINDER_WINDOW_MINUTES = 6;
export async function tickScheduledOrderVendorReminders(): Promise<void> {
  const now = Date.now();
  const windowStart = new Date(now + (REMINDER_LEAD_MINUTES - REMINDER_WINDOW_MINUTES / 2) * 60_000);
  const windowEnd = new Date(now + (REMINDER_LEAD_MINUTES + REMINDER_WINDOW_MINUTES / 2) * 60_000);
  const due = await prisma.orders.findMany({
    where: {
      scheduled: true,
      vendor_schedule_alert_at: null,
      schedule_at: { gte: windowStart, lte: windowEnd },
      order_status: { in: ['pending', 'confirmed', 'processing', 'accepted'] },
    },
    take: 25,
    orderBy: { schedule_at: 'asc' },
    select: {
      id: true,
      restaurant_id: true,
      order_amount: true,
      order_type: true,
      payment_method: true,
      schedule_at: true,
    },
  });

  for (const order of due) {
    const restaurantId = Number(order.restaurant_id);
    if (!Number.isFinite(restaurantId)) continue;

    const restaurant = await prisma.restaurants.findUnique({
      where: { id: BigInt(restaurantId) },
      select: { vendor_id: true },
    });
    const vendorId = restaurant?.vendor_id != null ? Number(restaurant.vendor_id) : null;
    if (!vendorId) continue;

    const orderId = order.id.toString();
    const scheduleLabel = order.schedule_at?.toISOString() ?? '';
    const amount = Number(order.order_amount) || 0;

    publishOrderNew(
      {
        order_id: orderId,
        restaurant_id: restaurantId,
        order_amount: amount,
        order_type: order.order_type,
        payment_method: order.payment_method,
        scheduled: true,
        schedule_at: scheduleLabel,
        reminder: true,
        event_id: posVendorIncomingOrderEventId({
          restaurant_id: restaurantId,
          order_id: orderId,
          fcm_type: 'scheduled_order',
          reminder: true,
        }),
      },
      vendorId
    );

    try {
      await persistAndPushVendorNewOrder({
        order_id: orderId,
        vendor_id: vendorId,
        restaurant_id: restaurantId,
        order_type: order.order_type,
        scheduled: true,
        schedule_at: scheduleLabel,
        reminder_description: `Scheduled order starts soon — Order #${orderId} at ${scheduleLabel}`,
      });
    } catch (e) {
      console.error('[schedule-reminder] vendor notify failed', orderId, e);
      continue;
    }

    await prisma.orders.update({
      where: { id: order.id },
      data: { vendor_schedule_alert_at: new Date(), updated_at: new Date() },
    });
  }
}