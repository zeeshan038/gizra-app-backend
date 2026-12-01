import prisma from '../../config/database';
import { emitDriverOrderRequestIfEligible } from '../../sockets/orderRealtime';
import {
  buildDriverOrderRequestFcm,
  persistOrderRequestForZoneDrivers,
} from '../notifications/sendOrderNotification';
import { passesScheduleWindow } from './orderHelpers';
import { shouldEmitDriverOrderRequest } from './pushTopics';

export const DRIVER_SCHEDULE_POOL_WINDOW_MINUTES = 30;

/** Poll scheduled deliveries entering the driver pool window (no status change at T-30). */
export async function tickScheduledDriverPoolBroadcasts(): Promise<void> {
  const now = Date.now();
  const windowEnd = new Date(now + DRIVER_SCHEDULE_POOL_WINDOW_MINUTES * 60_000);
  const notTooOld = new Date(now - 24 * 60 * 60_000);

  const candidates = await prisma.orders.findMany({
    where: {
      scheduled: true,
      order_type: 'delivery',
      delivery_man_id: null,
      driver_broadcast_sent_at: null,
      schedule_at: { lte: windowEnd, gte: notTooOld },
      order_status: {
        in: ['pending', 'confirmed', 'accepted', 'processing', 'handover'],
      },
    },
    take: 30,
    orderBy: { schedule_at: 'asc' },
  });

  for (const order of candidates) {
    try {
      if (!passesScheduleWindow(order, DRIVER_SCHEDULE_POOL_WINDOW_MINUTES)) continue;
      if (!(await shouldEmitDriverOrderRequest(order))) continue;

      const push = buildDriverOrderRequestFcm(order);
      if (!push) continue;

      await emitDriverOrderRequestIfEligible(order);
      await persistOrderRequestForZoneDrivers(order, push);

      await prisma.orders.update({
        where: { id: order.id },
        data: { driver_broadcast_sent_at: new Date(), updated_at: new Date() },
      });
    } catch (e) {
      console.error('[driver-pool] scheduled broadcast failed', order.id.toString(), e);
    }
  }
}