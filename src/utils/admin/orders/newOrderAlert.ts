import prisma from '../../../config/database';
import { getBusinessSettingFlag } from '../../consumer/businessSettings';
import { getDefaultRestaurantTimeZone } from '../../consumer/restaurantAvailability';
import { mapOrderScheduleContract } from '../../order/scheduleContract';
import {
  adminIncomingOrderEventId,
  adminUncheckedAlertWhere,
} from './adminIncomingOrderEligibility';

export async function getAdminNewOrderAlert() {
  const enabled = await getBusinessSettingFlag('admin_order_notification');
  if (!enabled) {
    return { enabled: false, new_order: 0, play_sound: false };
  }

  const where = adminUncheckedAlertWhere();
  const tz = await getDefaultRestaurantTimeZone();

  const [new_order, latestOrder, pendingRows] = await Promise.all([
    prisma.orders.count({ where }),
    prisma.orders.findFirst({
      where,
      orderBy: { id: 'desc' },
      select: {
        id: true,
        scheduled: true,
        schedule_at: true,
        created_at: true,
        restaurant_id: true,
        order_amount: true,
        order_type: true,
        payment_method: true,
        order_status: true,
      },
    }),
    prisma.orders.findMany({
      where,
      orderBy: { id: 'desc' },
      take: 25,
      select: {
        id: true,
        scheduled: true,
        schedule_at: true,
        created_at: true,
        restaurant_id: true,
        order_amount: true,
        order_type: true,
        payment_method: true,
        order_status: true,
      },
    }),
  ]);

  let latest_schedule = null as ReturnType<typeof mapOrderScheduleContract> | null;
  if (latestOrder) {
    latest_schedule = mapOrderScheduleContract(latestOrder, tz);
  }

  const restaurantIds = [
    ...new Set(pendingRows.map((r) => Number(r.restaurant_id)).filter(Number.isFinite)),
  ];
  const restaurants =
    restaurantIds.length > 0
      ? await prisma.restaurants.findMany({
          where: { id: { in: restaurantIds.map((id) => BigInt(id)) } },
          select: { id: true, name: true },
        })
      : [];
  const restaurantNameById = new Map(restaurants.map((r) => [Number(r.id), r.name]));

  const pending_alerts = pendingRows.map((row) => ({
    event_id: adminIncomingOrderEventId(row.id),
    order_id: Number(row.id),
    restaurant_id: Number(row.restaurant_id),
    restaurant_name: restaurantNameById.get(Number(row.restaurant_id)) ?? '—',
    order_amount: Number(row.order_amount) || 0,
    order_type: row.order_type,
    payment_method: row.payment_method,
    order_status: row.order_status,
    ...mapOrderScheduleContract(row, tz),
  }));

  return {
    enabled: true,
    new_order,
    latest_order_id: latestOrder ? Number(latestOrder.id) : null,
    latest_schedule,
    pending_alerts,
    play_sound: new_order > 0,
    type: 'restaurant_order',
  };
}