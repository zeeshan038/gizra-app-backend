import prisma from '../../config/database';
import { emitDriverOrderRequestIfEligible } from '../../sockets/orderRealtime';
import {
  buildDriverOrderRequestFcm,
  persistOrderRequestForZoneDrivers,
} from '../notifications/sendOrderNotification';
import { isMarketplaceDeliveryPreorder } from '../order/marketplacePreorder';
import {
  DRIVER_SCHEDULE_POOL_WINDOW_MINUTES,
  passesDriverPoolSchedulePolicy,
  passesScheduleWindow,
} from './orderHelpers';
import {
  evaluateDriverOrderRequestDispatch,
  logDriverPoolDispatchRejection,
} from './driverPoolDispatch';

/** Poll scheduled deliveries entering the driver pool window (no status change at T-45). */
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
      if (!isMarketplaceDeliveryPreorder(order)) continue;
      if (!passesDriverPoolSchedulePolicy(order)) continue;
      if (!passesScheduleWindow(order, DRIVER_SCHEDULE_POOL_WINDOW_MINUTES)) continue;
      const evaluation = await evaluateDriverOrderRequestDispatch(order);
      if (!evaluation.ok) {
        logDriverPoolDispatchRejection(order, evaluation.reason, evaluation.detail);
        continue;
      }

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