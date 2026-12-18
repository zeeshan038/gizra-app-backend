import type { orders } from '@prisma/client';
import { getDefaultRestaurantTimeZone } from '../consumer/restaurantAvailability';
import { isMarketplaceDeliveryPreorder } from './marketplacePreorder';

export type OrderScheduleContract = {
  scheduled: boolean;
  schedule_at: string | null;
  created_at: string | null;
  is_preorder: boolean;
  schedule_timezone: string;
  schedule_display: string | null;
};

export type OrderScheduleSource = Pick<orders, 'scheduled' | 'schedule_at' | 'created_at'>;

/** Client-required: `Sunday, 20/12/2026 at 19:30` in the business timezone (DST-safe). */
export function formatScheduleDisplay(scheduleAt: Date, timeZone: string): string {
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long' }).format(scheduleAt);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(scheduleAt);

  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';

  const day = pick('day');
  const month = pick('month');
  const year = pick('year');
  const hour = pick('hour');
  const minute = pick('minute');

  return `${weekday}, ${day}/${month}/${year} at ${hour}:${minute}`;
}

export function mapOrderScheduleContract(
  order: OrderScheduleSource,
  timeZone: string
): OrderScheduleContract {
  const scheduled = Boolean(order.scheduled);
  const schedule_at = order.schedule_at?.toISOString() ?? null;
  const created_at = order.created_at?.toISOString() ?? null;
  const is_preorder = isMarketplaceDeliveryPreorder({
    scheduled: order.scheduled,
    schedule_at: order.schedule_at,
    created_at: order.created_at,
  });
  const schedule_display =
    is_preorder && order.schedule_at ? formatScheduleDisplay(order.schedule_at, timeZone) : null;

  return {
    scheduled,
    schedule_at,
    created_at,
    is_preorder,
    schedule_timezone: timeZone,
    schedule_display,
  };
}

export async function mapOrderScheduleContractWithBusinessTz(
  order: OrderScheduleSource
): Promise<OrderScheduleContract> {
  const tz = await getDefaultRestaurantTimeZone();
  return mapOrderScheduleContract(order, tz);
}